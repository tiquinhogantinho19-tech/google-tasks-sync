import { Parser } from 'htmlparser2';
import { resolveSchoolLink, type School, type SchoolLinks, type SchoolService } from './schoolDirectory.ts';
import { isNavigationPage, readSchoolPage, type ReadSchoolPage } from './schoolPage.ts';

interface NavigationLink {
  href: string;
  label: string;
}

interface Candidate {
  key: SchoolService;
  url: string;
  score: number;
}

export interface DiscoveryResult {
  links: SchoolLinks;
  incomplete: boolean;
}

const ignored = /通知|公告|指南|说明|手册|教程|下载|常见问题|问答|维护|关于|新闻|政策|培训|使用方法|操作流程|故障|帮助|招标|采购|介绍|须知|密码|注销|退出|纪检|纪委|监察|提示|客户端|help|guide|manual|download/i;
const attachment = /\.(?:pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|mp4|zip|rar|exe|apk)$/i;
const cmsArticlePath = /\/(?:info\/\d+\/\d+|c\d+a\d+\/page\.htm|[0-9a-f]{2}\/[0-9a-f]{2}\/c\d+a\d+|list\d*\.htm|content\.jsp|article\/|detail\/|notice\/|gonggao\/|zhinan\/|shuoming\/)/i;
const nonPortalHost = /^(?:deny|nic|xxzx|wlc|nc|net|netcenter|itc|itcenter|inc|xxc|metc|etc|mets|iais|wxzx|info|news|jjw|jiwei|tsg|lib|library|help|guide|download|vpn-client|ssl-test)\./i;
const officeNewsHost = /^(?:jwc\d*|jiaowuchu|bks|bksy)\./i;
const explicitPortalPath = /\/(?:authserver|cas|sso|webvpn|jwglxt|jwxt|jsxsd|eams|login)(?:[./]|$)/i;
const academicLabel = /教务(?:综合)?(?:管理|信息|服务|在线|网络|一体化)*(?:系统|平台|服务网)|教学(?:综合)?(?:管理|信息|服务|运行|一体化)+(?:系统|平台)|本科(?:生)?教务(?!处|部)|选课系统|网上选课|智慧教务|教务在线|综合教务|教務(?:管理)?系統|academic(?:affairs|management)system/i;
const identityLabel = /统一(?:身份|用户|账户|账号)?(?:认证|登录|登陆)|身份认证(?:平台|系统|中心)|单点登录|統一(?:身分|身份)?(?:認證|登入)|singlesignon|^sso$/i;
const vpnLabel = /webvpn|^vpn(?:服务|系统|登录|入口|平台|访问)*$|(?:校园|学校|远程|校外|网络|ssl|零信任)vpn|零信任|校外(?:网络|资源|校园网|用户)?(?:访问|接入)|远程访问系统|校外訪問/i;
const serviceHost = /^(?:jwgl(?:xt)?|jwxt|jwcxt|zhjw|jw|jwxk|xk|jxfw|jwis|jwcgl|jws|authserver|cas|sso|ids|webvpn|vpn|wvpn|sslvpn|atrust\d*|jvpn)\./i;
const teachingOffice = /教务处|教务部|本科生院|本科教学|教學事務處|教務處/;
const networkCenter = /网信中心|网络(?:与信息|信息|技术)?中心|信息(?:化|网络|技术|与网络)(?:管理|服务|建设)?中心|信息化(?:办公室|建设处|管理处)|网络与信息化/;
const services = /服务导航|站点导航|快速链接|常用(?:链接|系统|服务)|校园导航|网站导航|校内导航|办事大厅|服务大厅|数字校园|信息门户|学生服务|在校学生|在校生/;

function literalTarget(handler: string | undefined) {
  // Accept literal destinations only, never expressions or computed URLs.
  return handler?.match(/^\s*(?:javascript:\s*)?(?:return\s+)?(?:window\.)?(?:open\s*\(|location(?:\.href)?\s*=)\s*(['"])([^'"]+)\1\s*(?=[,);]|$)/i)?.[2];
}

// Parse markup as text. No site scripts, images, frames or forms run in the app.
function navigation(html: string) {
  const links: NavigationLink[] = [];
  let base = '';
  let refresh = '';
  let item: NavigationLink | undefined;
  let tag = '';
  let skip = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (['script', 'style', 'template', 'iframe', 'textarea'].includes(name)) skip++;
      if (skip || links.length >= 1800) return;
      if (name === 'base' && !base && attrs.href) base = attrs.href;
      if (name === 'meta' && attrs['http-equiv']?.toLowerCase() === 'refresh') {
        refresh = attrs.content?.match(/^\s*[01]\s*;\s*url\s*=\s*['"]?([^'"]+)/i)?.[1]?.trim() ?? '';
      }
      if (item && name === 'img' && item.label.length < 220) item.label += attrs.alt || attrs.title || '';
      if (!['a', 'area', 'option', 'button'].includes(name)) return;
      let href: string | undefined = (name === 'option' ? attrs.value : attrs.href)?.trim();
      if (!href || href === '#' || /^javascript:/i.test(href)) {
        href = attrs['data-href'] || attrs['data-url'] || literalTarget(attrs.onclick) || literalTarget(href);
      }
      if (!href || (name === 'option' && !/[:/.]/.test(href))) return;
      item = { href, label: attrs['aria-label'] || attrs.title || attrs.alt || '' };
      tag = name;
    },
    ontext(data) {
      if (!skip && item && item.label.length < 220) item.label += data;
    },
    onclosetag(name) {
      if (['script', 'style', 'template', 'iframe', 'textarea'].includes(name)) skip = Math.max(0, skip - 1);
      if (!item || name !== tag) return;
      item.label = item.label.normalize('NFKC').replace(/[\s·|>»→]+/g, '');
      // The visible label is often repeated in the title or an icon's alt text.
      const half = item.label.length / 2;
      if (Number.isInteger(half) && item.label.slice(0, half) === item.label.slice(half)) item.label = item.label.slice(half);
      links.push(item);
      item = undefined;
    },
  });
  parser.end(html);
  return { base, refresh, links };
}

// Host and path hints are considered only for URLs actually published by the school.
function classify(url: URL, label: string): Candidate | undefined {
  const host = url.hostname.split('.')[0];
  const path = url.pathname;
  // Never treat CMS guide/notice articles or info-center/deny hosts as direct login portals.
  if (cmsArticlePath.test(path)) return;
  if (nonPortalHost.test(url.hostname) && !explicitPortalPath.test(path)) return;
  let key: SchoolService;
  let score = 3;
  if (vpnLabel.test(label)) key = 'vpn';
  else if (academicLabel.test(label) && !/教务[处部]$/.test(label)) key = 'academic';
  else if (identityLabel.test(label)) key = 'identity';
  else {
    score = 2;
    if (/^(?:webvpn|wvpn|sslvpn|vpn|atrust\d*|jvpn)$/.test(host) || /\/webvpn(?:[./]|$)/i.test(path)) key = 'vpn';
    else if (/^(?:jwgl(?:xt)?|jwxt|zhjw|jwxk|jwis|jwcxt|jwcgl)$/.test(host) ||
        /\/(?:jwglxt|jwxt|jsxsd|jwgl)(?:[./]|$)/i.test(path) ||
        (/^(?:jw|jxfw|xk|jws)$/.test(host) && /教务|选课|教学服务/.test(label) && !/教务处|教务部/.test(label))) key = 'academic';
    else if (/^(?:authserver|cas|sso|ids)$/.test(host) || /\/(?:authserver|cas|sso)\/login/i.test(path)) key = 'identity';
    else return;
  }
  if (key === 'academic' && officeNewsHost.test(url.hostname) && !explicitPortalPath.test(path)) return;
  if (serviceHost.test(url.hostname)) score++;
  if (/本科/.test(label)) score++;
  if (/研究生|教师|教工|校友|继续教育|旧版|老版|测试/.test(label)) score -= 2;
  return { key, url: url.href, score };
}

function inspectSchoolPage(school: School, html: string, page: string, destination?: string) {
  const nav = navigation(html);
  let base = page;
  // Keep an external <base> external so its relative links are rejected, not
  // silently turned into paths on the school's own server.
  if (nav.base) {
    try { base = new URL(nav.base, page).href; } catch { /* Invalid base, use the document URL. */ }
  }
  const candidates: Candidate[] = [];
  const hubs = new Map<string, string>();
  const landing = destination || nav.refresh;
  if (landing) nav.links.unshift({ href: landing, label: '' });
  for (const { href, label } of nav.links) {
    if (label.length > 72 || ignored.test(label)) continue;
    const url = resolveSchoolLink(school, href, base);
    if (!url || url.href === page || attachment.test(url.pathname) ||
        /(?:logout|signout|delete|remove)|\/(?:help|download|guide|manual|news)(?:[./_-]|$)/i.test(url.pathname)) continue;
    const candidate = classify(url, label);
    if (candidate) {
      candidates.push(candidate);
      continue;
    }
    if (!isNavigationPage(url)) continue;
    if (href === landing) {
      hubs.set('index', url.href);
      continue;
    }
    const kind = (teachingOffice.test(label) || officeNewsHost.test(url.hostname)) ? 'teaching'
      : networkCenter.test(label) ? 'network'
      : services.test(label) ? 'services'
      : null;
    if (kind && !hubs.has(kind)) hubs.set(kind, url.href);
  }
  return { candidates, hubs };
}

function bestLinks(candidates: Candidate[]) {
  const links: SchoolLinks = {};
  for (const { key, url, score } of candidates.sort((a, b) => b.score - a.score)) {
    if (score > 0 && !links[key]) links[key] = url;
  }
  return links;
}

export function linksFromSavedHomepage(school: School, html: string) {
  return bestLinks(inspectSchoolPage(school, html, 'https://' + school.host + '/').candidates);
}

export async function discoverSchoolLinks(
  school: School, signal: AbortSignal, read: ReadSchoolPage = readSchoolPage,
  onProgress?: (links: SchoolLinks) => void,
): Promise<DiscoveryResult> {
  const visited = new Set<string>();
  const home = 'https://' + school.host + '/';
  let incomplete = false;
  async function inspect(url: string) {
    if (signal.aborted || visited.has(url)) return;
    visited.add(url);
    try {
      const page = await read(school, url, signal);
      if (signal.aborted) return;
      visited.add(page.url);
      return inspectSchoolPage(school, page.html, page.url, page.destination);
    } catch (err) {
      if (signal.aborted) throw err;
      incomplete = true;
    }
  }
  let main = await inspect(home);
  const refresh = main?.hubs.get('index');
  if (refresh && !main?.candidates.length) main = await inspect(refresh) ?? main;
  if (!main) return { links: {}, incomplete: true };
  const first = bestLinks(main.candidates);
  onProgress?.(first);
  // At most one linked page per subject. No subdomain guessing or automatic login.
  const next = [
    !first.academic && main.hubs.get('teaching'),
    (!first.vpn || !first.identity) && main.hubs.get('network'),
    Object.keys(first).length < 3 && main.hubs.get('services'),
  ].filter((url): url is string => !!url);
  // Show available entrances immediately. Keep ties deterministic regardless
  // of which school department responds first.
  const groups = [main.candidates];
  let links = first;
  await Promise.all(next.map(async (url, index) => {
    const page = await inspect(url);
    if (!page?.candidates.length || signal.aborted) return;
    groups[index + 1] = page.candidates;
    links = bestLinks(groups.flat());
    onProgress?.(links);
  }));
  return { links, incomplete };
}
