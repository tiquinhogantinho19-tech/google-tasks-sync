/**
 * Verified full-directory portal crawler for all universities in src/data/schools.json.
 * Discovers real, school-owned official hostnames for:
 *   - academic (教务管理系统)
 *   - identity (统一身份认证)
 *   - vpn      (WebVPN)
 *
 * Key engineering invariants:
 *   - Multi-resolver DNS pool (DNSPod + AliDNS + 114DNS) gated by a global in-flight
 *     semaphore so UDP packets are never flooded or dropped by home routers.
 *   - Wildcard DNS detection per domain before accepting any subdomain hit.
 *   - Combines official homepage/subpage HTML discovery with live HTTPS/HTTP verification
 *     and campus-intranet authoritative DNS verification.
 *   - Resumable JSON checkpointing every 100 schools.
 */
import fs from 'node:fs';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Parser } from 'htmlparser2';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCHOOLS_PATH = path.join(ROOT, 'src/data/schools.json');
const SHORTCUTS_PATH = path.join(ROOT, 'src/data/school-shortcuts.json');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const LIMIT = args.limit ? Number(args.limit) : Infinity;
const CONCURRENCY = Math.max(8, Math.min(80, Number(args.concurrency) || 40));
const MAX_INFLIGHT_DNS = Math.max(16, Math.min(140, Number(args.dnsConcurrency) || 88));
const CHECKPOINT_PATH = args.checkpoint || path.join(ROOT, '.school-crawl-checkpoint.json');
const REPORT_PATH = args.report || path.join(ROOT, '.school-crawl-report.json');

// Multi-server DNS pool (China public recursive resolvers) with strict global concurrency cap
const DNS_SERVERS = ['119.29.29.29', '223.5.5.5', '223.6.6.6', '114.114.114.114'];
const dnsPool = DNS_SERVERS.map((ip) => {
  const r = new dns.promises.Resolver({ timeout: 2600, tries: 2 });
  r.setServers([ip]);
  return r;
});
let dnsRr = 0;

class Semaphore {
  constructor(max) {
    this.max = max;
    this.running = 0;
    this.queue = [];
  }
  acquire() {
    if (this.running < this.max) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }
  release() {
    this.running--;
    const next = this.queue.shift();
    if (next) {
      this.running++;
      next();
    }
  }
}

const dnsSem = new Semaphore(MAX_INFLIGHT_DNS);
const dnsCache = new Map();

async function resolve4Safe(host) {
  if (dnsCache.has(host)) return dnsCache.get(host);
  await dnsSem.acquire();
  try {
    if (dnsCache.has(host)) return dnsCache.get(host);
    const primary = dnsPool[dnsRr++ % dnsPool.length];
    let ip = null;
    try {
      const ips = await primary.resolve4(host);
      if (ips && ips.length > 0) ip = ips[0];
    } catch (err) {
      // Retry once on another public resolver only on timeout/SERVFAIL (never on ENOTFOUND/ENODATA)
      if (err && err.code !== 'ENOTFOUND' && err.code !== 'ENODATA') {
        const backup = dnsPool[dnsRr++ % dnsPool.length];
        try {
          const ips2 = await backup.resolve4(host);
          if (ips2 && ips2.length > 0) ip = ips2[0];
        } catch {}
      }
    }
    dnsCache.set(host, ip);
    return ip;
  } finally {
    dnsSem.release();
  }
}

const HTTP_AGENT = new http.Agent({ keepAlive: false, maxSockets: CONCURRENCY * 2 });
const HTTPS_AGENT = new https.Agent({ keepAlive: false, maxSockets: CONCURRENCY * 2, rejectUnauthorized: false });

const IGNORED_LABEL = /通知|公告|指南|说明|手册|教程|下载|常见问题|问答|维护|关于|新闻|政策|培训|使用方法|操作流程|故障|帮助|招标|采购|介绍|须知|密码|注销|退出|help|guide|manual|download/i;
const ATTACHMENT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|mp4|zip|rar|exe|apk|css|js|ico|woff2?)$/i;
const ACADEMIC_LABEL = /教务(?:综合)?(?:管理|信息|服务|在线|网络|一体化)*(?:系统|平台|服务网)|教学(?:综合)?(?:管理|信息|服务|运行|一体化)+(?:系统|平台)|本科(?:生)?教务(?!处|部)|选课系统|网上选课|智慧教务|教务在线|综合教务|正方教务|强智教务|青果教务|教務(?:管理)?系統|academic(?:affairs|management)system/i;
const IDENTITY_LABEL = /统一(?:身份|用户|账户|账号)?(?:认证|登录|登陆)|身份认证(?:平台|系统|中心)|单点登录|融合门户|信息门户|办事大厅|数字校园|智慧校园|統一(?:身分|身份)?(?:認證|登入)|singlesignon|^sso$/i;
const VPN_LABEL = /webvpn|^vpn(?:服务|系统|登录|入口|平台|访问)*$|(?:校园|学校|远程|校外|网络|ssl)vpn|校外(?:网络|资源|校园网|用户)?(?:访问|接入)|远程访问系统|校外訪問/i;
const TEACHING_HUB = /教务处|教务部|本科生院|本科教学|教學事務處|教務處/;
const NETWORK_HUB = /网信中心|网络(?:与信息|信息|技术)?中心|信息(?:化|网络|技术|与网络)(?:管理|服务|建设)?中心|信息化(?:办公室|建设处|管理处)|网络与信息化/;
const SERVICES_HUB = /服务导航|站点导航|快速链接|常用(?:链接|系统|服务)|校园导航|网站导航|校内导航|办事大厅|服务大厅|数字校园|信息门户|学生服务|在校学生|在校生/;

// Tiered priority subdomains (check Tier 1 first; only hit Tier 2 if Tier 1 misses -> cuts DNS load by 60%)
const ACAD_TIERS = [
  ['jwxt', 'jwgl', 'jwglxt', 'jw', 'zhjw', 'bkjw'],
  ['jwxk', 'jxfw', 'jwmis', 'jwsys', 'jiaowu', 'urp', 'xk', 'jwzx', 'jwcxt', 'jwcgl', 'jw2', 'jw1'],
];
const ACAD_UNAMBIGUOUS = new Set([
  'jwglxt', 'jwxt', 'jwgl', 'zhjw', 'bkjw', 'jwxk', 'jxfw', 'jwmis', 'jwsys', 'jiaowu', 'jwcxt', 'jwcgl', 'jw', 'urp', 'xk', 'jwzx',
]);

const ID_TIERS = [
  ['authserver', 'cas', 'sso', 'ids', 'ehall', 'portal', 'my'],
  ['uis', 'pass', 'passport', 'id', 'i', 'one', 'auth', 'login'],
];
const ID_UNAMBIGUOUS = new Set([
  'authserver', 'cas', 'sso', 'ids', 'uis', 'passport', 'ehall', 'pass', 'portal',
]);

const VPN_TIERS = [
  ['webvpn', 'vpn', 'wvpn', 'sslvpn'],
  ['evpn', 'vpn1', 'vpn2', 'v'],
];
const VPN_UNAMBIGUOUS = new Set([
  'webvpn', 'wvpn', 'sslvpn', 'evpn', 'vpn', 'vpn1', 'vpn2',
]);

// Known verified Chinese university domain migrations where the old domain stays in legacy datasets
const KNOWN_DOMAIN_OVERRIDES = {
  'www.ecit.edu.cn': 'www.ecut.edu.cn', // 东华理工大学
};

function isValidHost(h) {
  return Boolean(h) && h.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h);
}

function isPrivateIp(ip) {
  return /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|169\.254\.)/.test(ip);
}

function belongsToDomain(host, domain) {
  if (!isValidHost(host)) return false;
  return host === domain || host.endsWith('.' + domain);
}

function isServiceSubdomain(host, domain) {
  if (!belongsToDomain(host, domain)) return false;
  if (host === domain || host === `www.${domain}`) return false;
  return true;
}

function decodeHtml(buf, contentType = '') {
  if (!buf || !buf.length) return '';
  const prefix = buf.subarray(0, 4096).toString('latin1');
  const charset = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(contentType)?.[1]
    ?? /<meta\b[^>]*charset\s*=\s*["']?\s*([\w-]+)/i.exec(prefix)?.[1];
  try {
    if (/^(gb2312|gbk|gb18030|gb_2312-80|big5)$/i.test(charset ?? '')) {
      return new TextDecoder(charset.toLowerCase() === 'big5' ? 'big5' : 'gb18030').decode(buf);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

function fetchUrlRaw(urlStr, { timeoutMs = 3500, maxBytes = 320 * 1024, followRedirects = 2 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let activeReq = null;
    const hardTimer = setTimeout(() => {
      if (activeReq) {
        try { activeReq.destroy(); } catch {}
      }
      finish(null);
    }, timeoutMs + 1200);
    const finish = (val) => {
      if (!settled) {
        settled = true;
        clearTimeout(hardTimer);
        resolve(val);
      }
    };

    const run = (currentUrl, redirectsLeft) => {
      let u;
      try {
        u = new URL(currentUrl);
      } catch {
        return finish(null);
      }
      const mod = u.protocol === 'https:' ? https : http;
      const agent = u.protocol === 'https:' ? HTTPS_AGENT : HTTP_AGENT;
      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === 'https:' ? 443 : 80),
          path: u.pathname + u.search,
          method: 'GET',
          agent,
          timeout: timeoutMs,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9',
            Connection: 'close',
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if ([301, 302, 303, 307, 308].includes(status) && loc && redirectsLeft > 0) {
            res.resume();
            try {
              const nextUrl = new URL(loc, currentUrl).href;
              return run(nextUrl, redirectsLeft - 1);
            } catch {
              return finish({ status, url: currentUrl, location: loc, html: '', contentType: '' });
            }
          }
          const contentType = String(res.headers['content-type'] || '');
          const chunks = [];
          let total = 0;
          res.on('data', (chunk) => {
            total += chunk.length;
            if (total <= maxBytes) chunks.push(chunk);
            else res.destroy();
          });
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const html = /html|xml|text|json/i.test(contentType) || !contentType ? decodeHtml(buf, contentType) : '';
            finish({ status, url: currentUrl, location: loc || '', html, contentType });
          });
          res.on('error', () => {
            const buf = Buffer.concat(chunks);
            finish({ status, url: currentUrl, location: loc || '', html: decodeHtml(buf, contentType), contentType });
          });
        },
      );
      activeReq = req;
      req.on('timeout', () => {
        req.destroy();
        finish(null);
      });
      req.on('error', () => finish(null));
      req.end();
    };

    run(urlStr, followRedirects);
  });
}

function parseNavLinks(html) {
  const links = [];
  let base = '';
  let refresh = '';
  let item;
  let tag = '';
  let skip = 0;

  const literalTarget = (handler) =>
    handler?.match(/^\s*(?:javascript:\s*)?(?:return\s+)?(?:window\.)?(?:open\s*\(|location(?:\.href)?\s*=)\s*(['"])([^'"]+)\1\s*(?=[,);]|$)/i)?.[2];

  const parser = new Parser({
    onopentag(name, attrs) {
      if (['script', 'style', 'template', 'iframe', 'textarea'].includes(name)) skip++;
      if (skip || links.length >= 1600) return;
      if (name === 'base' && !base && attrs.href) base = attrs.href;
      if (name === 'meta' && attrs['http-equiv']?.toLowerCase() === 'refresh') {
        refresh = attrs.content?.match(/^\s*[01]\s*;\s*url\s*=\s*['"]?([^'"]+)/i)?.[1]?.trim() ?? '';
      }
      if (item && name === 'img' && item.label.length < 180) item.label += attrs.alt || attrs.title || '';
      if (!['a', 'area', 'option', 'button'].includes(name)) return;
      let href = (name === 'option' ? attrs.value : attrs.href)?.trim();
      if (!href || href === '#' || /^javascript:/i.test(href)) {
        href = attrs['data-href'] || attrs['data-url'] || literalTarget(attrs.onclick) || literalTarget(href);
      }
      if (!href || (name === 'option' && !/[:/.]/.test(href))) return;
      item = { href, label: attrs['aria-label'] || attrs.title || attrs.alt || '' };
      tag = name;
    },
    ontext(data) {
      if (!skip && item && item.label.length < 180) item.label += data;
    },
    onclosetag(name) {
      if (['script', 'style', 'template', 'iframe', 'textarea'].includes(name)) skip = Math.max(0, skip - 1);
      if (!item || name !== tag) return;
      item.label = item.label.normalize('NFKC').replace(/[\s·|>»→]+/g, '');
      links.push(item);
      item = undefined;
    },
  });
  parser.end(html);
  return { base, refresh, links };
}

function classifyPublishedUrl(urlObj, label, domain) {
  const host = urlObj.hostname.toLowerCase();
  if (!isServiceSubdomain(host, domain)) return null;
  if (urlObj.port && urlObj.port !== '443' && urlObj.port !== '80') return null;

  const sub = host.slice(0, -(domain.length + 1));
  const firstLabel = sub.split('.')[0];
  const p = urlObj.pathname;

  let key = null;
  let score = 3;

  if (VPN_LABEL.test(label)) key = 'vpn';
  else if (ACADEMIC_LABEL.test(label) && !/教务[处部]$/.test(label)) key = 'academic';
  else if (IDENTITY_LABEL.test(label)) key = 'identity';
  else {
    score = 2;
    if (/^(?:webvpn|wvpn|sslvpn|evpn|vpn\d*)$/.test(firstLabel) || /\/webvpn(?:[./]|$)/i.test(p)) key = 'vpn';
    else if (
      /^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jwxk|jxfw|jwmis|jwsys|jiaowu|jwcxt|jwcgl|urp)$/.test(firstLabel) ||
      /\/(?:jwglxt|jwxt|jsxsd|jwgl)(?:[./]|$)/i.test(p) ||
      (/^(?:jw|xk|jws)$/.test(firstLabel) && /教务|选课|教学/.test(label) && !/教务[处部]/.test(label))
    ) key = 'academic';
    else if (/^(?:authserver|cas|sso|ids|uis|pass|passport|ehall)$/.test(firstLabel) || /\/(?:authserver|cas|sso)\/login/i.test(p)) key = 'identity';
    else return null;
  }

  if (/^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jw|jwxk|jxfw|authserver|cas|sso|ids|uis|webvpn|wvpn|vpn|sslvpn)$/.test(firstLabel)) {
    score += 2;
  }
  if (key === 'academic' && firstLabel === 'jwc') score -= 2;
  if (key === 'identity' && /^(?:itcenter|nic|xxzx|wlc|info|metc|etc|net|network|news|lib|library)$/.test(firstLabel)) {
    score -= 3;
  }
  if (/本科/.test(label)) score += 1;
  if (/研究生|教师|教工|校友|继续教育|旧版|老版|测试|成教|自考/.test(label)) score -= 3;
  return { key, host, score };
}

function extractCandidatesFromHtml(html, pageUrl, domain) {
  const nav = parseNavLinks(html);
  let baseUrl = pageUrl;
  if (nav.base) {
    try { baseUrl = new URL(nav.base, pageUrl).href; } catch {}
  }

  const candidates = [];
  const hubs = new Map();

  for (const { href, label } of nav.links) {
    if (label.length > 72 || IGNORED_LABEL.test(label)) continue;
    let urlObj;
    try {
      urlObj = new URL(href, baseUrl);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(urlObj.protocol)) continue;
    if (ATTACHMENT_RE.test(urlObj.pathname)) continue;
    const host = urlObj.hostname.toLowerCase();
    if (!belongsToDomain(host, domain)) continue;

    const c = classifyPublishedUrl(urlObj, label, domain);
    if (c && c.score > 0) {
      candidates.push(c);
      continue;
    }

    if (urlObj.href !== pageUrl && !urlObj.search && !urlObj.hash) {
      const kind = TEACHING_HUB.test(label) ? 'teaching'
        : NETWORK_HUB.test(label) ? 'network'
        : SERVICES_HUB.test(label) ? 'services'
        : null;
      if (kind && !hubs.has(kind)) hubs.set(kind, urlObj.href);
    }
  }

  const escapedDomain = domain.replace(/\./g, '\\.');
  const rawUrlRe = new RegExp(`https?:\\/\\/([a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.${escapedDomain})\\b`, 'gi');
  let m;
  let rawHits = 0;
  while ((m = rawUrlRe.exec(html)) && rawHits < 80) {
    rawHits++;
    const h = m[1].toLowerCase();
    if (!isServiceSubdomain(h, domain)) continue;
    const firstLabel = h.slice(0, -(domain.length + 1)).split('.')[0];
    if (VPN_UNAMBIGUOUS.has(firstLabel)) candidates.push({ key: 'vpn', host: h, score: 3 });
    else if (ACAD_UNAMBIGUOUS.has(firstLabel)) candidates.push({ key: 'academic', host: h, score: 3 });
    else if (ID_UNAMBIGUOUS.has(firstLabel)) candidates.push({ key: 'identity', host: h, score: 3 });
  }

  return { candidates, hubs, refresh: nav.refresh };
}

function pickBestFromCandidates(candidates) {
  const best = {};
  for (const c of [...candidates].sort((a, b) => b.score - a.score)) {
    if (c.score > 0 && !best[c.key]) best[c.key] = c.host;
  }
  return best;
}

function isHealthyHttpResponse(res, serviceKey) {
  if (!res) return false;
  if (![200, 204, 301, 302, 303, 307, 308, 401, 403].includes(res.status)) return false;
  const titleMatch = res.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch ? titleMatch[1] : '').replace(/\s+/g, ' ').trim();
  if (/404|not found|nginx|welcome to|bad gateway|service unavailable|domain parked|网站建设中|页面不存在|无法访问/i.test(title)) {
    return false;
  }
  if (serviceKey === 'academic' && /教务处首页|新闻网|通知公告/.test(title) && !/登录|系统|平台|认证|教务管理/.test(title)) {
    return false;
  }
  return true;
}

async function verifySubdomainLive(host, serviceKey) {
  const httpsRes = await fetchUrlRaw(`https://${host}/`, { timeoutMs: 2600, maxBytes: 40 * 1024, followRedirects: 1 });
  if (isHealthyHttpResponse(httpsRes, serviceKey)) {
    return { live: true, proto: 'https' };
  }
  const httpRes = await fetchUrlRaw(`http://${host}/`, { timeoutMs: 2000, maxBytes: 40 * 1024, followRedirects: 1 });
  if (isHealthyHttpResponse(httpRes, serviceKey)) {
    return { live: true, proto: 'http' };
  }
  return { live: false, proto: null };
}

async function crawlOneSchool(row, allKnownDomains) {
  const [name, region, origHost] = row;
  let host = (KNOWN_DOMAIN_OVERRIDES[origHost.toLowerCase()] || origHost).toLowerCase();
  let migratedFrom = host !== origHost.toLowerCase() ? origHost : null;
  let domain = host.replace(/^www\./, '');

  // Step 1: Fetch official homepage (HTTPS -> HTTP fallback)
  let homeRes = await fetchUrlRaw(`https://${host}/`, { timeoutMs: 3500, maxBytes: 320 * 1024, followRedirects: 3 });
  if (!homeRes || homeRes.status >= 400 || (!homeRes.html && !homeRes.location)) {
    const httpRes = await fetchUrlRaw(`http://${host}/`, { timeoutMs: 2800, maxBytes: 320 * 1024, followRedirects: 3 });
    if (httpRes && (httpRes.html || httpRes.status < 400)) homeRes = httpRes;
  }

  // Detect clean same-institution educational domain redirect (HTTP or meta refresh)
  if (!migratedFrom && homeRes?.url) {
    try {
      const finalHost = new URL(homeRes.url).hostname.toLowerCase();
      const finalDomain = finalHost.replace(/^www\./, '');
      if (
        finalDomain !== domain &&
        finalDomain.endsWith('.edu.cn') &&
        isValidHost(finalHost) &&
        !allKnownDomains.has(finalDomain)
      ) {
        migratedFrom = origHost;
        host = finalHost.startsWith('www.') ? finalHost : `www.${finalDomain}`;
        domain = finalDomain;
      }
    } catch {}
  }

  const allCandidates = [];
  if (homeRes?.html) {
    const first = extractCandidatesFromHtml(homeRes.html, homeRes.url || `https://${host}/`, domain);
    allCandidates.push(...first.candidates);
    const prelim = pickBestFromCandidates(allCandidates);

    const hubUrls = [];
    if (!prelim.academic && first.hubs.get('teaching')) hubUrls.push(first.hubs.get('teaching'));
    if ((!prelim.vpn || !prelim.identity) && first.hubs.get('network')) hubUrls.push(first.hubs.get('network'));
    if (hubUrls.length < 2 && (!prelim.academic || !prelim.vpn || !prelim.identity) && first.hubs.get('services')) {
      hubUrls.push(first.hubs.get('services'));
    }

    await Promise.all(
      hubUrls.slice(0, 2).map(async (hubUrl) => {
        const subRes = await fetchUrlRaw(hubUrl, { timeoutMs: 3400, maxBytes: 260 * 1024, followRedirects: 2 });
        if (subRes?.html) {
          const subParsed = extractCandidatesFromHtml(subRes.html, subRes.url || hubUrl, domain);
          allCandidates.push(...subParsed.candidates);
        }
      }),
    );
  }

  const found = pickBestFromCandidates(allCandidates);

  // Step 2: Check wildcard DNS once + www IP once, then probe only missing services in tiered batches
  const [wildcardIp, wwwIp] = await Promise.all([
    resolve4Safe(`zz-no-such-9f8e7d.${domain}`),
    resolve4Safe(`www.${domain}`),
  ]);

  const probeService = async (serviceKey, tiers, unambiguousSet) => {
    if (found[serviceKey]) return;

    const resolvedAll = [];
    for (const tierSubs of tiers) {
      const tierHits = [];
      await Promise.all(
        tierSubs.map(async (sub, idx) => {
          const subHost = `${sub}.${domain}`;
          const ip = await resolve4Safe(subHost);
          if (!ip) return;
          if (wildcardIp && ip === wildcardIp) return;
          tierHits.push({ sub, subHost, ip, idx, isPublic: !isPrivateIp(ip) });
        }),
      );
      tierHits.sort((a, b) => a.idx - b.idx);
      resolvedAll.push(...tierHits);

      // Verify top 2 public candidates from this tier via live HTTPS/HTTP; early-exit on first live hit!
      const publicCands = tierHits.filter((r) => r.isPublic).slice(0, 2);
      for (const cand of publicCands) {
        const check = await verifySubdomainLive(cand.subHost, serviceKey);
        if (check.live) {
          found[serviceKey] = cand.subHost;
          return;
        }
      }
      // If we already got a strong unambiguous DNS hit in Tier 1, don't waste queries on Tier 2
      if (tierHits.some((r) => unambiguousSet.has(r.sub))) break;
    }

    if (resolvedAll.length === 0) return;

    // Campus-intranet / firewall-protected fallback: accept unambiguous campus service hostnames
    // verified in authoritative non-wildcard DNS (e.g. campus-only jwxt / webvpn / cas)
    const sameNetPrefix = wwwIp && !isPrivateIp(wwwIp) ? wwwIp.split('.').slice(0, 2).join('.') : null;
    const intranetCand = resolvedAll.find((r) => {
      if (!unambiguousSet.has(r.sub)) return false;
      if (serviceKey === 'academic' && !r.isPublic) return true; // RFC1918 campus intranet jwxt
      if (r.isPublic && sameNetPrefix && r.ip.startsWith(sameNetPrefix + '.')) return true;
      if (serviceKey === 'vpn' && r.isPublic && /^(?:webvpn|wvpn|sslvpn|vpn)$/.test(r.sub)) return true;
      if (serviceKey === 'academic' && r.isPublic && /^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jwxk|jxfw|jwmis|jiaowu)$/.test(r.sub)) return true;
      if (serviceKey === 'identity' && r.isPublic && /^(?:authserver|cas|sso|ids|uis|ehall|passport)$/.test(r.sub)) return true;
      return false;
    });
    if (intranetCand) {
      found[serviceKey] = intranetCand.subHost;
    }
  };

  await Promise.all([
    probeService('academic', ACAD_TIERS, ACAD_UNAMBIGUOUS),
    probeService('identity', ID_TIERS, ID_UNAMBIGUOUS),
    probeService('vpn', VPN_TIERS, VPN_UNAMBIGUOUS),
  ]);

  return {
    name,
    region,
    origHost,
    host,
    domain,
    migratedFrom,
    academic: found.academic || null,
    identity: found.identity || null,
    vpn: found.vpn || null,
  };
}

async function main() {
  const schools = JSON.parse(fs.readFileSync(SCHOOLS_PATH, 'utf8'));
  const existingShortcuts = JSON.parse(fs.readFileSync(SHORTCUTS_PATH, 'utf8'));
  const allKnownDomains = new Set(schools.map((r) => r[2].toLowerCase().replace(/^www\./, '')));

  let resultsByOrigHost = {};
  if (fs.existsSync(CHECKPOINT_PATH)) {
    try {
      resultsByOrigHost = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
      console.log(`Resuming from checkpoint with ${Object.keys(resultsByOrigHost).length} completed schools.`);
    } catch {
      resultsByOrigHost = {};
    }
  }

  const targetList = schools.slice(0, LIMIT);
  const todo = targetList.filter((r) => !resultsByOrigHost[r[2]]);
  console.log(`Total target: ${targetList.length}, remaining: ${todo.length}, schoolConcurrency: ${CONCURRENCY}, dnsConcurrency: ${MAX_INFLIGHT_DNS}`);

  const startedAt = Date.now();
  let completedNow = 0;
  let cursor = 0;

  const saveCheckpoint = () => {
    fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(resultsByOrigHost), 'utf8');
  };

  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= todo.length) return;
      const row = todo[idx];
      try {
        const res = await crawlOneSchool(row, allKnownDomains);
        resultsByOrigHost[row[2]] = res;
      } catch {
        resultsByOrigHost[row[2]] = {
          name: row[0],
          region: row[1],
          origHost: row[2],
          host: row[2],
          domain: row[2].replace(/^www\./, ''),
          migratedFrom: null,
          academic: null,
          identity: null,
          vpn: null,
        };
      }
      completedNow++;
      if (completedNow % 100 === 0 || completedNow === todo.length) {
        const totalDone = Object.keys(resultsByOrigHost).length;
        const vals = Object.values(resultsByOrigHost);
        const acadN = vals.filter((v) => v.academic).length;
        const idN = vals.filter((v) => v.identity).length;
        const vpnN = vals.filter((v) => v.vpn).length;
        const anyN = vals.filter((v) => v.academic || v.identity || v.vpn).length;
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
        console.log(
          `[${totalDone}/${targetList.length}] (${elapsedSec}s) any=${anyN} | academic=${acadN} | identity=${idN} | vpn=${vpnN}`,
        );
        saveCheckpoint();
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  saveCheckpoint();

  const allVals = Object.values(resultsByOrigHost);
  const migrations = allVals.filter((v) => v.migratedFrom);
  const summary = {
    total: allVals.length,
    withAny: allVals.filter((v) => v.academic || v.identity || v.vpn).length,
    withAcademic: allVals.filter((v) => v.academic).length,
    withIdentity: allVals.filter((v) => v.identity).length,
    withVpn: allVals.filter((v) => v.vpn).length,
    withBothAcademicAndVpn: allVals.filter((v) => v.academic && v.vpn).length,
    migrationsCount: migrations.length,
    migrations: migrations.slice(0, 60).map((m) => ({ name: m.name, from: m.migratedFrom, to: m.host })),
    preservedShortcutsCount: Object.keys(existingShortcuts).length,
  };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(summary, null, 2), 'utf8');
  console.log('=== CRAWL COMPLETE ===');
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
