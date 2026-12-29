/**
 * Full-directory live verification & repair engine for all universities in src/data/schools.json.
 *
 * Key guarantees:
 *  1. Uses a 4-server China public DNS pool + Semaphore + custom `lookup` on every HTTP/HTTPS
 *     socket so home/router DNS is never throttled or stalled.
 *  2. Verifies EVERY candidate with browser-grade strict TLS (`rejectUnauthorized: true`) and
 *     follows redirects (up to 4 hops + meta-refresh) so every kept HTTPS portal actually opens
 *     cleanly in Android WebView, Electron, and standard browsers.
 *  3. Detects & eliminates:
 *     - Guide / instruction / notice / deny / info-center pages (e.g. nic.ecut.edu.cn/.../page.htm,
 *       deny.jxust.edu.cn/info/..., "VPN使用说明", "校外访问提示")
 *     - 纪委 / 纪检监察网 false positives on `jw.<domain>` (e.g. jw.ecut.edu.cn, jw.cdqg.edu.cn)
 *     - 教务处 CMS news websites where the user still has to hunt for the login system
 *     - Expired / self-signed / mismatched SSL certificates and dead/timeout/4xx/5xx VPNs
 *  4. Automatically rescues & replaces broken/guide portals by:
 *     - Mining guide/deny pages and 教务处 pages for real portal URLs written inside them
 *     - Capturing aTrust / WebVPN / CAS targets from redirect chains (e.g. jw -> jvpn)
 *     - Probing standard login subpaths when root `/` returns 403/404 (e.g. /jwglxt/, /cas/login, /authserver/login)
 *     - Probing expanded live HTTPS subdomain tiers (webvpn, atrust, atrust1, jvpn, wvpn, sslvpn, jwglxt, jwxt, ...)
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
    const idx = a.indexOf('=');
    if (idx === -1) return [a.replace(/^--/, ''), 'true'];
    return [a.slice(0, idx).replace(/^--/, ''), a.slice(idx + 1)];
  }),
);

const CONCURRENCY = Math.max(8, Math.min(140, Number(args.concurrency) || 48));
const MAX_INFLIGHT_DNS = Math.max(16, Math.min(200, Number(args.dnsConcurrency) || 96));
const CHECKPOINT_PATH = args.checkpoint || path.join(ROOT, '.portal-verify-checkpoint.json');
const REPORT_PATH = args.report || path.join(ROOT, '.portal-verify-report.json');
const ONLY_DOMAINS = args.domains ? new Set(args.domains.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) : null;
const LIMIT = args.limit ? Number(args.limit) : Infinity;

// ---------------------------------------------------------------------------
// 1. Multi-server China Public DNS Pool + Global Semaphore + Custom Lookup
// ---------------------------------------------------------------------------
const DNS_SERVERS = ['119.29.29.29', '223.5.5.5', '223.6.6.6', '114.114.114.114'];
const dnsPool = DNS_SERVERS.map((ip) => {
  const r = new dns.promises.Resolver({ timeout: 2400, tries: 2 });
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
  const h = host.toLowerCase();
  if (dnsCache.has(h)) return dnsCache.get(h);
  await dnsSem.acquire();
  try {
    if (dnsCache.has(h)) return dnsCache.get(h);
    const primary = dnsPool[dnsRr++ % dnsPool.length];
    let ip = null;
    try {
      const ips = await primary.resolve4(h);
      if (ips && ips.length > 0) ip = ips[0];
    } catch (err) {
      if (err && err.code !== 'ENOTFOUND' && err.code !== 'ENODATA') {
        const backup = dnsPool[dnsRr++ % dnsPool.length];
        try {
          const ips2 = await backup.resolve4(h);
          if (ips2 && ips2.length > 0) ip = ips2[0];
        } catch {}
      }
    }
    dnsCache.set(h, ip);
    return ip;
  } finally {
    dnsSem.release();
  }
}

function customLookup(hostname, options, cb) {
  if (typeof options === 'function') {
    cb = options;
    options = {};
  }
  resolve4Safe(hostname).then((ip) => {
    if (!ip) {
      const err = new Error(`ENOTFOUND ${hostname}`);
      err.code = 'ENOTFOUND';
      return cb(err);
    }
    if (options && options.all) return cb(null, [{ address: ip, family: 4 }]);
    cb(null, ip, 4);
  });
}

const STRICT_HTTPS_AGENT = new https.Agent({ keepAlive: false, maxSockets: CONCURRENCY * 3, rejectUnauthorized: true });
const LOOSE_HTTPS_AGENT = new https.Agent({ keepAlive: false, maxSockets: CONCURRENCY * 2, rejectUnauthorized: false });
const HTTP_AGENT = new http.Agent({ keepAlive: false, maxSockets: CONCURRENCY * 2 });

// ---------------------------------------------------------------------------
// 2. HTTP/HTTPS Fetcher with Redirect Tracking & Meta-Refresh Support
// ---------------------------------------------------------------------------
function isValidHost(h) {
  return Boolean(h) && h.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h);
}

function isPrivateIp(ip) {
  return /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|169\.254\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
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

function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

function extractMetaRefresh(html) {
  const m = html.match(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["']?\s*[0-2]\s*;\s*url\s*=\s*([^"'>\s]+)/i)
    || html.match(/<meta\b[^>]*content\s*=\s*["']?\s*[0-2]\s*;\s*url\s*=\s*([^"'>\s]+)[^>]*http-equiv\s*=\s*["']?refresh["']?/i);
  return m ? m[1].replace(/^['"]|['"]$/g, '').trim() : '';
}

function extractJsTopRedirect(html) {
  if (html.length > 10000) return '';
  const cleaned = html
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n\r]*/g, '$1');
  const m = cleaned.match(/(?:window\.|top\.|self\.)?location(?:\.href)?\s*=\s*["']([^"']{2,300})["']/i)
    || cleaned.match(/(?:window\.|top\.)?location\.replace\(\s*["']([^"']{2,300})["']\s*\)/i);
  if (!m) return '';
  const target = m[1].trim();
  if (/^(?:javascript:|about:|#)/i.test(target)) return '';
  return target;
}

function fetchUrl(urlStr, { strict = true, timeoutMs = 4500, maxBytes = 120 * 1024, maxRedirects = 4, followMeta = true } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let activeReq = null;
    const hardTimer = setTimeout(() => {
      if (activeReq) {
        try { activeReq.destroy(); } catch {}
      }
      finish({ ok: false, err: 'TIMEOUT', chain });
    }, timeoutMs + 1800);

    const chain = [];
    const finish = (val) => {
      if (!settled) {
        settled = true;
        clearTimeout(hardTimer);
        resolve(val);
      }
    };

    const run = (currentUrl, redirectsLeft, metaLeft) => {
      let u;
      try {
        u = new URL(currentUrl);
      } catch {
        return finish({ ok: false, err: 'BAD_URL', chain });
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') {
        return finish({ ok: false, err: 'BAD_PROTO', chain });
      }
      const isHttps = u.protocol === 'https:';
      const mod = isHttps ? https : http;
      const agent = isHttps ? (strict ? STRICT_HTTPS_AGENT : LOOSE_HTTPS_AGENT) : HTTP_AGENT;

      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port || (isHttps ? 443 : 80),
          path: u.pathname + u.search,
          method: 'GET',
          lookup: customLookup,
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
          const loc = res.headers.location || '';
          chain.push({ url: currentUrl, status, loc });

          if ([301, 302, 303, 307, 308].includes(status) && loc && redirectsLeft > 0) {
            res.resume();
            try {
              const nextUrl = new URL(loc, currentUrl).href;
              return run(nextUrl, redirectsLeft - 1, metaLeft);
            } catch {
              return finish({ ok: false, err: 'BAD_REDIRECT', status, finalUrl: currentUrl, chain, html: '', title: '' });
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
            const html = /html|xml|text|json|javascript/i.test(contentType) || !contentType ? decodeHtml(buf, contentType) : '';
            if (status >= 200 && status < 300 && followMeta && metaLeft > 0 && html) {
              const refreshTarget = extractMetaRefresh(html) || extractJsTopRedirect(html);
              if (refreshTarget) {
                try {
                  const nextUrl = new URL(refreshTarget, currentUrl).href;
                  if (nextUrl !== currentUrl) {
                    return run(nextUrl, redirectsLeft, metaLeft - 1);
                  }
                } catch {}
              }
            }
            const title = extractTitle(html);
            finish({ ok: status >= 200 && status < 400, status, finalUrl: currentUrl, contentType, html, title, chain });
          });
          res.on('error', () => {
            const buf = Buffer.concat(chunks);
            const html = decodeHtml(buf, contentType);
            finish({ ok: status >= 200 && status < 400, status, finalUrl: currentUrl, contentType, html, title: extractTitle(html), chain });
          });
        },
      );
      activeReq = req;
      req.on('timeout', () => {
        req.destroy();
        finish({ ok: false, err: 'TIMEOUT', chain });
      });
      req.on('error', (e) => {
        finish({ ok: false, err: e.code || e.message || 'NET_ERR', chain });
      });
      req.end();
    };

    run(urlStr, maxRedirects, 2);
  });
}

// ---------------------------------------------------------------------------
// 3. Strict Page Classifiers & Blacklists
// ---------------------------------------------------------------------------
const NON_PORTAL_PREFIX = new Set([
  'www', 'deny', 'nic', 'xxzx', 'wlc', 'nc', 'net', 'netcenter', 'itc', 'itcenter',
  'inc', 'xxc', 'metc', 'etc', 'mets', 'iais', 'wxzx', 'info', 'news', 'jjw', 'jiwei',
  'tsg', 'lib', 'library', 'help', 'guide', 'download', 'vpn-client', 'ssl-test', 'test',
  'zs', 'zsb', 'rsc', 'cwc', 'kjc', 'yjs', 'grad', 'alumni', 'xyh', 'xcb', 'xgb', 'tw',
  'gh', 'hq', 'bwc', 'oa', 'mail', 'email', 'webmail', 'hr', 'job', 'career', 'en', 'english',
]);

const JWC_NEWS_PREFIX = new Set(['jwc', 'jwc1', 'jwc2', 'jwcdd', 'jiaowuchu', 'bks', 'bksy', 'jwb']);

const CMS_ARTICLE_PATH_RE = /\/(?:info\/\d+\/\d+|c\d+a\d+\/page\.htm|[0-9a-f]{2}\/[0-9a-f]{2}\/c\d+a\d+|list\d*\.htm|content\.jsp|article\/|detail\/|help\/|guide\/|notice\/|gonggao\/|zhinan\/|shuoming\/)/i;
const ERROR_TITLE_RE = /\b(?:404|403|500|502|503|504)\b|not found|forbidden|bad gateway|service unavailable|welcome to nginx|welcome to openresty|apache2? .* default|iis windows|domain parked|网站建设中|系统维护中|页面不存在|无法访问|访问被拒绝|禁止访问|非法访问|错误页面|出错了|error page|the page you are looking for|page not found|access denied|站点不存在|未找到/i;
const GUIDE_TITLE_RE = /使用说明|使用指南|操作指南|登录指南|访问指南|使用手册|使用须知|使用方法|安装说明|客户端下载|校外访问提示|校外访问指南|VPN说明|VPN指南|VPN教程|VPN登录说明|网络(?:与)?信息(?:化|技术)?(?:管理|服务|建设)?中心|现代教育技术中心|信息化办公室|通知公告|新闻网|仅限校内/i;
const JIWEI_RE = /纪委|纪检|监察|巡察|廉政|党风/;

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeShortcutEntry(urlStr, domain) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (!isServiceSubdomain(host, domain)) return null;
    if (u.port && u.port !== '443') return null;
    // Strip query/hash when creating clean static shortcut entry
    const pathname = u.pathname || '/';
    if (pathname === '/' || pathname === '') return host;
    if (!/^\/[a-zA-Z0-9._/~-]{1,80}$/.test(pathname) || pathname.includes('..')) return host;
    return `${host}${pathname}`;
  } catch {
    return null;
  }
}

function splitEntry(entry) {
  const slash = entry.indexOf('/');
  if (slash === -1) return { host: entry.toLowerCase(), pathname: '/' };
  return { host: entry.slice(0, slash).toLowerCase(), pathname: entry.slice(slash) || '/' };
}

function firstSubLabel(host, domain) {
  if (!host.endsWith('.' + domain)) return '';
  return host.slice(0, -(domain.length + 1)).split('.')[0];
}

function isLoginLikeHtml(html, finalUrl, title) {
  const hasPassword = /<input[^>]+type\s*=\s*["']?password["']?/i.test(html);
  const hasLoginUrl = /\/(?:login|signin|sign_in|authserver|cas|sso|portal|por\/login|dana-na|remote\/login|wengine-vpn|jwglxt|jsxsd|eams|xtgl|default2\.aspx|new\/index|users\/sign_in|controller\/v1\/public\/verify|portal\/shortcut|portal20\d\d)/i.test(finalUrl);
  const hasLoginBrand = /统一身份认证|统一认证|身份认证|单点登录|WebVPN|VPN系统|aTrust|零信任|深信服|Sangfor|正方|强智|树维|青果|金智|URP|教务(?:管理|综合|信息|服务|在线)?(?:系统|平台|网)|综合教务|教学(?:综合|管理)?(?:系统|平台)|办事大厅|服务大厅|融合门户|信息门户|智慧校园|数字校园|一网通办|CARSI|WrdVPN|Enlink|Hillstone|EasyConnect|FortiGate|Sign\s*in|Log\s*in|CAS|SSO/i.test(`${title} ${html.slice(0, 8000)}`);
  const isSpaApp = /<div\s+id=["'](?:app|root)["']|__webpack|wengine|browser-compatibility|CREATED_TIMESTAMP/i.test(html.slice(0, 8000));
  return { hasPassword, hasLoginUrl, hasLoginBrand, isSpaApp };
}

/**
 * Evaluate a live HTTP/HTTPS response for a given service ('vpn' | 'academic' | 'identity').
 * Returns { valid: boolean, reason: string, quality: number, isGuidePage?: boolean, isJwcNews?: boolean }
 */
function evaluateLiveResponse(res, entry, domain, serviceKey) {
  const { host, pathname } = splitEntry(entry);
  const first = firstSubLabel(host, domain);

  if (!res || res.err) {
    return { valid: false, reason: res?.err || 'NET_ERR', quality: 0 };
  }
  if (!res.ok || res.status < 200 || res.status >= 400) {
    return { valid: false, reason: `HTTP_${res.status || 0}`, quality: 0 };
  }
  if (NON_PORTAL_PREFIX.has(first)) {
    return { valid: false, reason: `NON_PORTAL_HOST_${first}`, quality: 0, isGuidePage: true };
  }

  const finalUrl = res.finalUrl || `https://${host}${pathname}`;
  const finalHost = (() => { try { return new URL(finalUrl).hostname.toLowerCase(); } catch { return host; } })();
  const finalFirst = firstSubLabel(finalHost, domain);
  const finalPath = (() => { try { return new URL(finalUrl).pathname; } catch { return pathname; } })();
  const title = res.title || '';
  const html = res.html || '';
  const textHead = stripTags(html.slice(0, 12000)).slice(0, 1500);
  const { hasPassword, hasLoginUrl, hasLoginBrand, isSpaApp } = isLoginLikeHtml(html, finalUrl, title);

  // Reject dead/error/parked pages
  if (ERROR_TITLE_RE.test(title)) {
    return { valid: false, reason: `ERR_TITLE:${title.slice(0, 40)}`, quality: 0 };
  }
  if (html.trim().length < 30 && res.status === 200) {
    return { valid: false, reason: 'EMPTY_BODY', quality: 0 };
  }
  if (!hasPassword && !hasLoginBrand && /404\s+Not\s+Found|403\s+Forbidden|Welcome to nginx|The requested URL .* was not found/i.test(textHead)) {
    return { valid: false, reason: 'ERR_BODY', quality: 0 };
  }

  // Reject redirects to CMS article/guide/deny/info-center pages
  if (NON_PORTAL_PREFIX.has(finalFirst) && !hasPassword && !/\/(?:authserver|cas|sso|login|webvpn|jwglxt|jsxsd)/i.test(finalPath)) {
    return { valid: false, reason: `REDIRECT_NON_PORTAL:${finalHost}`, quality: 0, isGuidePage: true };
  }
  if (CMS_ARTICLE_PATH_RE.test(finalPath) || CMS_ARTICLE_PATH_RE.test(pathname)) {
    return { valid: false, reason: `CMS_ARTICLE_PATH:${finalPath}`, quality: 0, isGuidePage: true };
  }

  if (serviceKey === 'vpn') {
    if (GUIDE_TITLE_RE.test(title) && !hasPassword) {
      return { valid: false, reason: `VPN_GUIDE_TITLE:${title.slice(0, 40)}`, quality: 0, isGuidePage: true };
    }
    const isRealVpnTitle = /WebVPN|VPN系统|VPN登录|VPN入口|aTrust|零信任|统一身份认证|统一认证|单点登录|SSL\s*VPN/i.test(title);
    if (!hasPassword && !hasLoginUrl && !isRealVpnTitle && /下载客户端软件|在浏览器地址栏中输入|请复制链接到浏览器|VPN使用说明|VPN使用指南|校外访问提示|点击下方链接访问/i.test(textHead)) {
      return { valid: false, reason: 'VPN_GUIDE_BODY', quality: 0, isGuidePage: true };
    }
    if (JIWEI_RE.test(title)) {
      return { valid: false, reason: 'JIWEI_PAGE', quality: 0 };
    }
    // Check if it's actually a university homepage/news site masquerading under a weird subdomain
    if (!hasPassword && !hasLoginUrl && !hasLoginBrand && /新闻动态|通知公告|学院概况|师资队伍|人才培养/.test(textHead)) {
      return { valid: false, reason: 'NEWS_PORTAL_NOT_VPN', quality: 0, isGuidePage: true };
    }
    // Positive VPN / gateway signal check
    const isStrongVpnHost = /^(?:webvpn|wvpn|vpn|sslvpn|atrust|atrust1|atrust2|jvpn|vpn1|vpn2|vpn3|webvpn1|webvpn2|newvpn|myvpn|evpn|rvpn|svpn|ztrust|ztna|wrdvpn|webvpnnew|enlink|v)$/.test(first);
    if (!isStrongVpnHost && !hasPassword && !hasLoginUrl && !hasLoginBrand) {
      return { valid: false, reason: 'NO_VPN_SIGNAL', quality: 0 };
    }

    // Quality ranking: browser WebVPN > aTrust/ZeroTrust > standard VPN > client SSLVPN
    let quality = 50;
    const isWebVpn = /^(?:webvpn|wvpn|wrdvpn|webvpnnew|webvpn1|webvpn2|newvpn|myvpn)/.test(first)
      || /webvpn|wengine-vpn|\/users\/sign_in|\/authserver\/login|\/cas\/login/i.test(finalUrl + ' ' + title);
    const isAtrust = /^atrust|^jvpn|^zt/.test(first) || /aTrust|零信任|controller\/v1\/public\/verify/i.test(title + ' ' + finalUrl + ' ' + html.slice(0, 4000));
    const isClientSsl = /^sslvpn/.test(first) || /EasyConnect|下载客户端|sslvpn/i.test(title + ' ' + textHead.slice(0, 400));

    if (isWebVpn) quality += 35;
    else if (isAtrust) quality += 25;
    else if (isClientSsl) quality += 10;
    else quality += 18;

    if (finalUrl.startsWith('https://')) quality += 8;
    if (hasPassword || hasLoginUrl || isSpaApp) quality += 10;
    if (pathname === '/') quality += 3;
    return { valid: true, reason: 'OK', quality };
  }

  if (serviceKey === 'academic') {
    // 1. ALWAYS reject 纪委 / 纪检 / 监察!
    if (JIWEI_RE.test(title) || (!hasPassword && /纪律检查委员会|纪检监察网|廉政教育|党风廉政/.test(textHead))) {
      return { valid: false, reason: `JIWEI:${title.slice(0, 40)}`, quality: 0 };
    }
    // 2. Reject 教务处 CMS news websites (no login system — user has to hunt for login link!)
    const isJwcNewsHost = JWC_NEWS_PREFIX.has(first);
    const looksLikeCmsNews = (/教务处|教务部|本科生院|教学处|教务网/.test(title) || isJwcNewsHost)
      && !hasPassword
      && !/\/(?:jwglxt|jwxt|jsxsd|eams|xtgl|login|authserver|cas|sso|portal|controller\/v1|users\/sign_in|default2\.aspx)/i.test(finalUrl)
      && !/正方|强智|树维|青果|金智|URP|aTrust|WebVPN|统一身份认证|请输入学号|请输入密码|登录教务/i.test(`${title} ${html.slice(0, 8000)}`)
      && (/通知公告|新闻动态|教学动态|机构设置|办事指南|规章制度|教务新闻|重要通知|更多\s*>>|main\.htm|index\.htm/i.test(`${finalUrl} ${textHead}`) || isJwcNewsHost);
    if (looksLikeCmsNews) {
      return { valid: false, reason: `JWC_CMS_NEWS:${title.slice(0, 40)}`, quality: 0, isJwcNews: true };
    }
    if (GUIDE_TITLE_RE.test(title) && !hasPassword) {
      return { valid: false, reason: `ACAD_GUIDE:${title.slice(0, 40)}`, quality: 0, isGuidePage: true };
    }
    // 3. Require positive academic/login signal! Reject unrelated systems (e.g. 大数据平台, 实验平台, CMS sites on jw.*)
    if (/大数据平台|新闻网|宣传|后勤|保卫|财务|资产|采购|招标|图书馆|团委|工会|组织部|人事处|校友|就业|招生|科研|研究生院/.test(title)) {
      return { valid: false, reason: `UNRELATED_TITLE:${title.slice(0, 40)}`, quality: 0 };
    }
    const isDedicatedAcadHost = /^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jwxk|urp|jsxsd|zfjw|qzjw|jxfw|jwmis|jwsys|jiaowu|newjw|jwweb|jwpt|jxgl|jxglxt|ngjw|zdbk|bkzhjx|bkjws)$/.test(first);
    const hasAcadKeyword = /教务(?:管理|综合|信息|服务|在线|一体化)?(?:系统|平台|网)|教学(?:综合|管理|信息)?(?:系统|平台)|选课(?:系统)?|本科(?:生)?(?:教务|教学管理)|正方|强智|树维|青果|金智|URP|jwgl|jwxt|jsxsd|eams/i.test(`${title} ${finalUrl} ${textHead.slice(0, 800)}`);
    const hasGatewayRedirect = /authserver|cas\/login|sso|aTrust|零信任|webvpn|controller\/v1\/public\/verify|portal\/shortcut|统一身份认证|统一认证|身份认证/i.test(`${title} ${finalUrl}`);
    if (first === 'jw' && !hasAcadKeyword && !hasGatewayRedirect) {
      return { valid: false, reason: `JW_NOT_ACADEMIC:${title.slice(0, 40)}`, quality: 0, isJwcNews: true };
    }
    const hasAcadTitleOrText = hasAcadKeyword || hasGatewayRedirect;
    if (!hasPassword && !hasLoginUrl && !hasLoginBrand && !hasAcadTitleOrText && !(isDedicatedAcadHost && isSpaApp)) {
      return { valid: false, reason: `NO_ACAD_SIGNAL:${title.slice(0, 40)}`, quality: 0, isJwcNews: first === 'jw' };
    }
    if (first === 'jw' && !hasPassword && !hasLoginUrl && !hasLoginBrand && /通知公告|新闻中心|新闻动态|部门简介|组织机构|main\.htm/i.test(`${finalUrl} ${textHead}`)) {
      return { valid: false, reason: `JW_NON_SYSTEM:${title.slice(0, 40)}`, quality: 0, isJwcNews: true };
    }

    let quality = 50;
    if (isDedicatedAcadHost) quality += 25;
    else if (first === 'jw') quality += 18;
    else if (first === 'ehall') quality += 12;
    else quality += 10;
    // Slightly penalize branch campus hosts (e.g. *.wh.sdu.edu.cn) when main campus exists
    if (host.split('.').length > domain.split('.').length + 1) quality -= 6;
    if (finalUrl.startsWith('https://')) quality += 6;
    if (hasPassword) quality += 15;
    if (hasLoginUrl) quality += 10;
    if (hasLoginBrand) quality += 8;
    if (pathname === '/') quality += 2;
    return { valid: true, reason: 'OK', quality };
  }

  if (serviceKey === 'identity') {
    if (JIWEI_RE.test(title)) return { valid: false, reason: 'JIWEI_PAGE', quality: 0 };
    if (GUIDE_TITLE_RE.test(title) && !hasPassword) {
      return { valid: false, reason: `ID_GUIDE:${title.slice(0, 40)}`, quality: 0, isGuidePage: true };
    }
    if (JWC_NEWS_PREFIX.has(first) || /图书馆|教务处|招生网|新闻网/.test(title)) {
      if (!hasPassword && !/统一身份认证|统一认证|单点登录|办事大厅|服务大厅|融合门户|信息门户/.test(title)) {
        return { valid: false, reason: `ID_WRONG_DEPT:${title.slice(0, 40)}`, quality: 0 };
      }
    }
    const isStrongIdHost = /^(?:authserver|cas|sso|ids|uis|ehall|portal|pass|passport|my|i|one|id|auth|login|tyrz|iam|ca|bsdt|ywtb|mh|hall|service)$/.test(first);
    if (!isStrongIdHost && !hasPassword && !hasLoginUrl && !hasLoginBrand) {
      return { valid: false, reason: 'NO_ID_SIGNAL', quality: 0 };
    }
    let quality = 50;
    if (/^(?:authserver|cas|sso|ids|uis|passport|pass|tyrz|iam)$/.test(first)) quality += 28;
    else if (/^(?:ehall|portal|my|i|one|id|auth|login)$/.test(first)) quality += 20;
    else quality += 10;
    if (hasPassword) quality += 12;
    if (hasLoginUrl) quality += 8;
    if (hasLoginBrand) quality += 8;
    return { valid: true, reason: 'OK', quality };
  }

  return { valid: false, reason: 'UNKNOWN_SERVICE', quality: 0 };
}

// ---------------------------------------------------------------------------
// 4. HTML Link & Text Mining (Including Guide-Page Extraction!)
// ---------------------------------------------------------------------------
const IGNORED_LABEL = /通知|公告|指南|说明|手册|教程|下载|常见问题|问答|维护|关于|新闻|政策|培训|使用方法|操作流程|故障|帮助|招标|采购|介绍|须知|密码|注销|退出|纪检|纪委|监察|help|guide|manual|download/i;
const ATTACHMENT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|mp4|zip|rar|exe|apk|css|js|ico|woff2?)$/i;
const ACADEMIC_LABEL = /教务(?:综合)?(?:管理|信息|服务|在线|网络|一体化)*(?:系统|平台|服务网)|教学(?:综合)?(?:管理|信息|服务|运行|一体化)+(?:系统|平台)|本科(?:生)?教务(?!处|部)|选课系统|网上选课|智慧教务|教务在线|综合教务|正方教务|强智教务|青果教务|教務(?:管理)?系統/i;
const IDENTITY_LABEL = /统一(?:身份|用户|账户|账号)?(?:认证|登录|登陆)|身份认证(?:平台|系统|中心)|单点登录|融合门户|信息门户|办事大厅|服务大厅|一网通办|数字校园|智慧校园|統一(?:身分|身份)?(?:認證|登入)|^sso$/i;
const VPN_LABEL = /webvpn|^vpn(?:服务|系统|登录|登陆|入口|平台|访问)*$|(?:校园|学校|远程|校外|网络|ssl|零信任)vpn|零信任|校外(?:网络|资源|校园网|用户)?(?:访问|接入)|远程访问系统/i;
const TEACHING_HUB = /教务处|教务部|本科生院|本科教学|教務處/;
const NETWORK_HUB = /网信中心|网络(?:与信息|信息|技术)?中心|信息(?:化|网络|技术|与网络)(?:管理|服务|建设)?中心|信息化(?:办公室|建设处|管理处)|网络与信息化/;
const SERVICES_HUB = /服务导航|站点导航|快速链接|常用(?:链接|系统|服务)|校园导航|网站导航|校内导航|办事大厅|服务大厅|数字校园|信息门户|学生服务|在校学生|在校生/;

function parseLinksFromHtml(html) {
  const links = [];
  let base = '';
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
  return { base, links };
}

/**
 * Extract same-domain portal candidates from ANY HTML (homepage, hub, OR guide/deny page!).
 * Also detects guide-article URLs linked under "VPN登录" / "教务系统" so we can mine inside them!
 */
function mineHtmlForDomain(html, pageUrl, domain) {
  const found = { academic: new Set(), identity: new Set(), vpn: new Set() };
  const hubs = new Set();
  const guidePages = new Set();

  const { base, links } = parseLinksFromHtml(html);
  let baseUrl = pageUrl;
  if (base) {
    try { baseUrl = new URL(base, pageUrl).href; } catch {}
  }

  for (const { href, label } of links) {
    if (label.length > 72) continue;
    let u;
    try { u = new URL(href, baseUrl); } catch { continue; }
    if (!['http:', 'https:'].includes(u.protocol)) continue;
    if (ATTACHMENT_RE.test(u.pathname)) continue;
    const host = u.hostname.toLowerCase();
    if (!belongsToDomain(host, domain)) continue;
    const first = firstSubLabel(host, domain);
    const cleanEntry = normalizeShortcutEntry(`https://${host}${u.pathname}`, domain);

    // Detect if a VPN / academic label links to a CMS guide article (like nic.ecut.edu.cn/18/5d/c4905a137309/page.htm!)
    if ((VPN_LABEL.test(label) || /vpn|校外访问|零信任/i.test(label)) && (CMS_ARTICLE_PATH_RE.test(u.pathname) || NON_PORTAL_PREFIX.has(first))) {
      guidePages.add(u.href);
      continue;
    }

    if (IGNORED_LABEL.test(label)) continue;

    // Classify real portal candidates (preserving clean subpaths when meaningful!)
    if (cleanEntry && !NON_PORTAL_PREFIX.has(first)) {
      if (VPN_LABEL.test(label) || /^(?:webvpn|wvpn|sslvpn|atrust|atrust\d|jvpn|vpn\d*|evpn|rvpn|svpn|newvpn|myvpn|wrdvpn|webvpnnew|ztrust|ztna|enlink)$/.test(first)) {
        found.vpn.add(cleanEntry);
        found.vpn.add(host);
        continue;
      }
      if ((ACADEMIC_LABEL.test(label) && !/教务[处部]$/.test(label) && !JWC_NEWS_PREFIX.has(first)) ||
          /^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jwxk|jxfw|jwmis|jwsys|jiaowu|urp|jsxsd|zfjw|qzjw|newjw|jwweb|jwpt|jxgl|jxglxt)$/.test(first) ||
          /\/(?:jwglxt|jwxt|jsxsd|eams)(?:\/|$)/i.test(u.pathname)) {
        if (!JWC_NEWS_PREFIX.has(first)) {
          found.academic.add(cleanEntry);
          found.academic.add(host);
        }
        continue;
      }
      if (IDENTITY_LABEL.test(label) || /^(?:authserver|cas|sso|ids|uis|ehall|pass|passport|tyrz|iam)$/.test(first) || /\/(?:authserver|cas|sso)\/login/i.test(u.pathname)) {
        found.identity.add(cleanEntry);
        found.identity.add(host);
        continue;
      }
    }

    // Collect teaching / network / services hubs for 1-hop discovery
    if (u.href !== pageUrl && !u.search && !u.hash && !CMS_ARTICLE_PATH_RE.test(u.pathname)) {
      if (TEACHING_HUB.test(label) || JWC_NEWS_PREFIX.has(first)) hubs.add(u.href);
      else if (NETWORK_HUB.test(label) || SERVICES_HUB.test(label)) hubs.add(u.href);
    }
  }

  // Also mine bare hostnames written in plain text/HTML (crucial for VPN guide pages like nic.ecut.edu.cn & deny.jxust.edu.cn!)
  const escaped = domain.replace(/\./g, '\\.');
  const bareRe = new RegExp(`(?:https?:\\/\\/)?([a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.${escaped})(?:(\\/[a-zA-Z0-9._/~-]{1,60}))?`, 'gi');
  let m;
  let hits = 0;
  while ((m = bareRe.exec(html)) && hits < 150) {
    hits++;
    const host = m[1].toLowerCase();
    const rawPath = m[2] || '';
    if (!isServiceSubdomain(host, domain)) continue;
    const first = firstSubLabel(host, domain);
    if (NON_PORTAL_PREFIX.has(first)) continue;
    const pathClean = rawPath && !CMS_ARTICLE_PATH_RE.test(rawPath) && !ATTACHMENT_RE.test(rawPath) && /^\/(?:jwglxt|jwxt|jsxsd|eams|authserver|cas|sso|portal|users\/sign_in|login|new\/index)/i.test(rawPath)
      ? rawPath : '';
    const entry = pathClean ? `${host}${pathClean}` : host;

    if (/^(?:webvpn|wvpn|sslvpn|atrust\d*|jvpn|vpn\d*|evpn|rvpn|svpn|newvpn|myvpn|wrdvpn|webvpnnew|ztrust|ztna|enlink|v)$/.test(first) || /vpn|atrust|trust/i.test(first)) {
      found.vpn.add(entry);
      found.vpn.add(host);
    } else if (/^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jwxk|jxfw|jwmis|jwsys|jiaowu|urp|jsxsd|zfjw|qzjw|newjw|jwweb|jwpt|jxgl|jxglxt|jw\d*)$/.test(first)) {
      found.academic.add(entry);
      found.academic.add(host);
    } else if (/^(?:authserver|cas|sso|ids|uis|ehall|portal|pass|passport|my|i|one|tyrz|iam|bsdt|ywtb)$/.test(first)) {
      found.identity.add(entry);
      found.identity.add(host);
    }
  }

  return { found, hubs: [...hubs].slice(0, 3), guidePages: [...guidePages].slice(0, 2) };
}

/** Extract any same-domain VPN/Identity targets discovered inside an HTTP redirect chain! */
function mineRedirectChain(chain, domain) {
  const discovered = { vpn: [], identity: [], academic: [] };
  for (const hop of chain || []) {
    for (const raw of [hop.url, hop.loc]) {
      if (!raw) continue;
      try {
        const u = new URL(raw, hop.url);
        const host = u.hostname.toLowerCase();
        if (!isServiceSubdomain(host, domain)) continue;
        const first = firstSubLabel(host, domain);
        if (NON_PORTAL_PREFIX.has(first)) continue;
        if (/vpn|atrust|trust/i.test(first) || /controller\/v1\/public\/verify|wengine-vpn|\/users\/sign_in/i.test(u.pathname)) {
          discovered.vpn.push(host);
        } else if (/^(?:authserver|cas|sso|ids|uis|ehall|portal|pass|passport|tyrz|iam|cas-paas)/.test(first) || /\/(?:authserver|cas|sso)\/login/i.test(u.pathname)) {
          const clean = /\/(?:authserver|cas|sso)\/login$/i.test(u.pathname) ? `${host}${u.pathname}` : host;
          discovered.identity.push(clean);
        } else if (/^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jwxk|urp|jsxsd)/.test(first)) {
          discovered.academic.push(host);
        }
      } catch {}
    }
  }
  return discovered;
}

// ---------------------------------------------------------------------------
// 5. Subpath Rescue & Live Candidate Verifier
// ---------------------------------------------------------------------------
const RESCUE_PATHS = {
  academic: ['/jwglxt/', '/jsxsd/', '/jwxt/', '/eams/login.action', '/default2.aspx', '/login'],
  identity: ['/authserver/login', '/cas/login', '/sso/login', '/ids/login', '/portal/', '/new/index.html', '/login'],
  vpn: ['/users/sign_in', '/portal/', '/login', '/por/login_psw.csp', '/wengine-vpn/login'],
};

async function verifyEntryLive(entry, domain, serviceKey, wildcardIp) {
  const { host, pathname } = splitEntry(entry);
  if (!isServiceSubdomain(host, domain)) return { valid: false, reason: 'BAD_HOST', quality: 0 };
  const first = firstSubLabel(host, domain);
  if (NON_PORTAL_PREFIX.has(first)) {
    // Still fetch once if it's an existing guide/deny page so we can mine its HTML for real portals!
    const res = await fetchUrl(`https://${host}${pathname}`, { strict: false, timeoutMs: 4000, maxBytes: 80 * 1024 });
    return { valid: false, reason: `NON_PORTAL_HOST_${first}`, quality: 0, isGuidePage: true, res };
  }

  const ip = await resolve4Safe(host);
  if (!ip) return { valid: false, reason: 'ENOTFOUND', quality: 0 };
  if (wildcardIp && ip === wildcardIp) return { valid: false, reason: 'WILDCARD_DNS', quality: 0 };
  if (isPrivateIp(ip)) return { valid: false, reason: 'PRIVATE_IP', quality: 0, ip, isPrivate: true };

  // Primary strict HTTPS check
  const res = await fetchUrl(`https://${host}${pathname}`, { strict: true, timeoutMs: 4800, maxBytes: 100 * 1024 });
  const ev = evaluateLiveResponse(res, entry, domain, serviceKey);
  if (ev.valid) {
    return { ...ev, entry, res, ip };
  }

  // Subpath rescue when root `/` returns 403 or 404 (e.g. jwxt.dlou.edu.cn/jwglxt/, authserver.njau.edu.cn/authserver/login, cas.nyist.edu.cn/cas/login)
  if (pathname === '/' && (res.status === 403 || res.status === 404 || ev.reason.startsWith('ERR_TITLE') || ev.reason === 'ERR_BODY')) {
    const paths = RESCUE_PATHS[serviceKey] || [];
    for (const p of paths) {
      const subEntry = `${host}${p}`;
      const subRes = await fetchUrl(`https://${subEntry}`, { strict: true, timeoutMs: 3600, maxBytes: 80 * 1024 });
      const subEv = evaluateLiveResponse(subRes, subEntry, domain, serviceKey);
      if (subEv.valid) {
        return { ...subEv, entry: subEntry, res: subRes, ip, rescuedPath: p };
      }
    }
  }

  return { ...ev, entry, res, ip };
}

// ---------------------------------------------------------------------------
// 6. Full Per-School Audit & Repair Flow
// ---------------------------------------------------------------------------
const VPN_TIERS = [
  ['webvpn', 'wvpn', 'vpn', 'atrust', 'atrust1', 'webvpn2', 'newvpn', 'sslvpn'],
  ['jvpn', 'vpn2', 'vpn1', 'webvpn1', 'myvpn', 'evpn', 'rvpn', 'svpn', 'atrust2', 'ztrust', 'ztna', 'wrdvpn', 'v', 'enlink', 'vpn3'],
];
const ACAD_TIERS = [
  ['jwglxt', 'jwxt', 'jwgl', 'zhjw', 'bkjw', 'jwxk', 'jw'],
  ['jiaowu', 'urp', 'jsxsd', 'zfjw', 'qzjw', 'jxfw', 'jwmis', 'jwsys', 'xk', 'jwzx', 'newjw', 'jwweb', 'jwpt', 'jxgl', 'jxglxt', 'jw1', 'jw2'],
];
const ID_TIERS = [
  ['authserver', 'cas', 'sso', 'ids', 'ehall', 'portal', 'my', 'i'],
  ['uis', 'pass', 'passport', 'one', 'id', 'auth', 'login', 'tyrz', 'iam', 'bsdt', 'ywtb', 'mh', 'hall', 'service'],
];

async function auditAndRepairSchool(row, existingEntry) {
  const [name, region, host] = row;
  const domain = host.toLowerCase().replace(/^www\./, '');
  const orig = existingEntry || {};

  const [wildcardIp, wwwIp] = await Promise.all([
    resolve4Safe(`zz-no-such-9f8e7d.${domain}`),
    resolve4Safe(`www.${domain}`),
  ]);

  const result = {
    name,
    domain,
    orig: { academic: orig.academic || null, identity: orig.identity || null, vpn: orig.vpn || null },
    next: { academic: null, identity: null, vpn: null },
    status: { academic: 'none', identity: 'none', vpn: 'none' },
    notes: [],
  };

  const extraCandidates = { academic: new Set(), identity: new Set(), vpn: new Set() };
  const verifiedGood = { academic: [], identity: [], vpn: [] };
  const tested = { academic: new Set(), identity: new Set(), vpn: new Set() };

  const tryVerify = async (serviceKey, entry) => {
    if (!entry) return null;
    const norm = entry.toLowerCase();
    if (tested[serviceKey].has(norm)) return null;
    tested[serviceKey].add(norm);

    const v = await verifyEntryLive(norm, domain, serviceKey, wildcardIp);
    // Harvest redirect-chain discoveries (e.g. jw.jxust.edu.cn -> jvpn.jxust.edu.cn!)
    if (v.res?.chain?.length) {
      const mined = mineRedirectChain(v.res.chain, domain);
      for (const k of ['vpn', 'identity', 'academic']) {
        for (const h of mined[k]) extraCandidates[k].add(h);
      }
    }
    // Harvest links from guide pages or 教务处 CMS pages!
    if ((v.isGuidePage || v.isJwcNews) && v.res?.html) {
      const mined = mineHtmlForDomain(v.res.html, v.res.finalUrl || `https://${splitEntry(norm).host}/`, domain);
      for (const k of ['vpn', 'identity', 'academic']) {
        for (const h of mined.found[k]) extraCandidates[k].add(h);
      }
    }
    if (v.valid) {
      verifiedGood[serviceKey].push(v);
    }
    return v;
  };

  // Phase A: Live-verify all 3 existing entries in parallel
  const existingChecks = {};
  await Promise.all(
    ['vpn', 'academic', 'identity'].map(async (k) => {
      if (!orig[k]) return;
      existingChecks[k] = await tryVerify(k, orig[k]);
    }),
  );

  // Check if any of the 3 services is missing or failed verification
  const needsWork = (k) => verifiedGood[k].length === 0;

  // Phase B: Test any candidates discovered via redirects / guide-page mining first!
  for (const k of ['vpn', 'identity', 'academic']) {
    if (needsWork(k) && extraCandidates[k].size > 0) {
      const cands = [...extraCandidates[k]].slice(0, 6);
      await Promise.all(cands.map((c) => tryVerify(k, c)));
    }
  }

  // Phase C: If any service still missing/failed, scrape the university's official homepage + hubs + guide articles!
  if (needsWork('vpn') || needsWork('academic') || needsWork('identity')) {
    let homeRes = await fetchUrl(`https://${host}/`, { strict: false, timeoutMs: 4200, maxBytes: 260 * 1024, maxRedirects: 3 });
    if (!homeRes.ok && !homeRes.html) {
      homeRes = await fetchUrl(`http://${host}/`, { strict: false, timeoutMs: 3200, maxBytes: 260 * 1024, maxRedirects: 3 });
    }
    if (homeRes?.html) {
      const mined = mineHtmlForDomain(homeRes.html, homeRes.finalUrl || `https://${host}/`, domain);
      for (const k of ['vpn', 'identity', 'academic']) {
        for (const h of mined.found[k]) extraCandidates[k].add(h);
      }

      // Fetch up to 2 guide articles (e.g. "VPN登录" -> nic.ecut.edu.cn/18/5d/c4905a137309/page.htm) and up to 2 hubs (jwc / nic)
      const subPages = [...mined.guidePages, ...mined.hubs].slice(0, 3);
      if (subPages.length > 0) {
        await Promise.all(
          subPages.map(async (u) => {
            const sr = await fetchUrl(u, { strict: false, timeoutMs: 3600, maxBytes: 180 * 1024, maxRedirects: 2 });
            if (sr?.html) {
              const sm = mineHtmlForDomain(sr.html, sr.finalUrl || u, domain);
              for (const k of ['vpn', 'identity', 'academic']) {
                for (const h of sm.found[k]) extraCandidates[k].add(h);
              }
            }
          }),
        );
      }

      // Verify all newly mined HTML candidates for services that still need work
      for (const k of ['vpn', 'identity', 'academic']) {
        if (!needsWork(k)) continue;
        const cands = [...extraCandidates[k]].filter((c) => !tested[k].has(c.toLowerCase())).slice(0, 8);
        if (cands.length > 0) {
          await Promise.all(cands.map((c) => tryVerify(k, c)));
        }
      }
    }
  }

  // Phase D: Expanded DNS + strict-HTTPS tiered probing for any service STILL missing/failed
  const probeMissingService = async (serviceKey, tiers) => {
    if (!needsWork(serviceKey)) return;
    for (const tierSubs of tiers) {
      const resolved = [];
      await Promise.all(
        tierSubs.map(async (sub, idx) => {
          const subHost = `${sub}.${domain}`;
          if (tested[serviceKey].has(subHost)) return;
          const ip = await resolve4Safe(subHost);
          if (!ip || (wildcardIp && ip === wildcardIp)) return;
          if (isPrivateIp(ip)) return;
          resolved.push({ sub, subHost, idx });
        }),
      );
      resolved.sort((a, b) => a.idx - b.idx);
      if (resolved.length === 0) continue;

      // Test up to 4 resolved hosts in parallel per tier
      await Promise.all(resolved.slice(0, 4).map((r) => tryVerify(serviceKey, r.subHost)));
      if (!needsWork(serviceKey)) break;
    }
  };

  await Promise.all([
    probeMissingService('vpn', VPN_TIERS),
    probeMissingService('academic', ACAD_TIERS),
    probeMissingService('identity', ID_TIERS),
  ]);

  // Also check if any redirects discovered during Phase D gave us a missing VPN or Identity!
  for (const k of ['vpn', 'identity', 'academic']) {
    if (!needsWork(k)) continue;
    const leftover = [...extraCandidates[k]].filter((c) => !tested[k].has(c.toLowerCase())).slice(0, 4);
    if (leftover.length > 0) {
      await Promise.all(leftover.map((c) => tryVerify(k, c)));
    }
  }

  // Pick the highest-quality strictly verified candidate for each service
  for (const k of ['academic', 'identity', 'vpn']) {
    if (verifiedGood[k].length > 0) {
      verifiedGood[k].sort((a, b) => b.quality - a.quality);
      const best = verifiedGood[k][0];
      result.next[k] = best.entry;
      if (!orig[k]) {
        result.status[k] = 'added';
      } else if (orig[k].toLowerCase() === best.entry.toLowerCase()) {
        result.status[k] = 'kept';
      } else {
        result.status[k] = 'replaced';
        result.notes.push(`${k}: ${orig[k]} (${existingChecks[k]?.reason || 'bad'}) -> ${best.entry}`);
      }
    } else if (orig[k]) {
      const reason = existingChecks[k]?.reason || 'FAILED';
      // Special case: campus-intranet-only academic system (unambiguous jwxt/jwglxt/jwgl/zhjw/bkjw/urp/jsxsd
      // that ONLY timed out or resolved to private campus IP — NOT 404/403/TLS/纪委/教务处新闻网!).
      // Record why it failed so we can report & decide cleanly.
      const first = firstSubLabel(splitEntry(orig[k]).host, domain);
      const isCampusIntranetAcademic =
        k === 'academic' &&
        /^(?:jwglxt|jwxt|jwgl|zhjw|bkjw|jwxk|urp|jsxsd|zfjw|qzjw|jxfw|jwmis|jwsys|jiaowu)$/.test(first) &&
        (reason === 'TIMEOUT' || reason === 'PRIVATE_IP');

      if (isCampusIntranetAcademic) {
        // Keep campus-intranet academic host ONLY if school also has a verified WebVPN OR same-subnet/private authoritative DNS
        // (Wait: mark explicitly as 'intranet_kept' so we know the exact count!)
        const ip = existingChecks[k]?.ip;
        const sameNet = wwwIp && ip && !isPrivateIp(wwwIp) && !isPrivateIp(ip) &&
          wwwIp.split('.').slice(0, 2).join('.') === ip.split('.').slice(0, 2).join('.');
        if (reason === 'PRIVATE_IP' || sameNet || verifiedGood.vpn.length > 0) {
          result.next[k] = orig[k];
          result.status[k] = 'intranet_kept';
          result.notes.push(`academic intranet (${reason}): ${orig[k]}`);
          continue;
        }
      }

      result.next[k] = null;
      result.status[k] = 'removed';
      result.notes.push(`${k} REMOVED: ${orig[k]} (${reason})`);
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// 7. Main Runner with Checkpointing & Rich Summary
// ---------------------------------------------------------------------------
async function main() {
  const schools = JSON.parse(fs.readFileSync(SCHOOLS_PATH, 'utf8'));
  const existingShortcuts = JSON.parse(fs.readFileSync(SHORTCUTS_PATH, 'utf8'));

  let targetRows = schools;
  if (ONLY_DOMAINS) {
    targetRows = schools.filter((r) => ONLY_DOMAINS.has(r[2].toLowerCase().replace(/^www\./, '')));
  } else if (Number.isFinite(LIMIT)) {
    targetRows = schools.slice(0, LIMIT);
  }

  let resultsByDomain = {};
  if (!ONLY_DOMAINS && fs.existsSync(CHECKPOINT_PATH)) {
    try {
      resultsByDomain = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
      console.log(`Resuming from checkpoint: ${Object.keys(resultsByDomain).length} schools done.`);
    } catch {
      resultsByDomain = {};
    }
  }

  const todo = targetRows.filter((r) => !resultsByDomain[r[2].toLowerCase().replace(/^www\./, '')]);
  console.log(`Target schools: ${targetRows.length}, remaining: ${todo.length}, concurrency: ${CONCURRENCY}, dnsConcurrency: ${MAX_INFLIGHT_DNS}`);

  const startedAt = Date.now();
  let cursor = 0;
  let doneNow = 0;

  const saveCheckpoint = () => {
    if (!ONLY_DOMAINS) {
      fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(resultsByDomain), 'utf8');
    }
  };

  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= todo.length) return;
      const row = todo[idx];
      const domain = row[2].toLowerCase().replace(/^www\./, '');
      try {
        resultsByDomain[domain] = await auditAndRepairSchool(row, existingShortcuts[domain]);
      } catch (err) {
        resultsByDomain[domain] = {
          name: row[0],
          domain,
          orig: existingShortcuts[domain] || {},
          next: { academic: null, identity: null, vpn: null },
          status: { academic: 'error', identity: 'error', vpn: 'error' },
          notes: [String(err?.message || err)],
        };
      }
      doneNow++;
      if (doneNow % 100 === 0 || doneNow === todo.length) {
        const all = Object.values(resultsByDomain);
        const countStatus = (k, s) => all.filter((x) => x.status[k] === s).length;
        const liveCount = (k) => all.filter((x) => Boolean(x.next[k])).length;
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        console.log(
          `[${all.length}/${targetRows.length}] (${elapsed}s) ` +
          `vpn=${liveCount('vpn')}(+${countStatus('vpn', 'added')}/~${countStatus('vpn', 'replaced')}/-${countStatus('vpn', 'removed')}) | ` +
          `acad=${liveCount('academic')}(live:${all.filter((x) => x.next.academic && x.status.academic !== 'intranet_kept').length},intra:${countStatus('academic', 'intranet_kept')},~${countStatus('academic', 'replaced')},-${countStatus('academic', 'removed')}) | ` +
          `id=${liveCount('identity')}(+${countStatus('identity', 'added')}/~${countStatus('identity', 'replaced')}/-${countStatus('identity', 'removed')})`,
        );
        saveCheckpoint();
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  saveCheckpoint();

  const all = Object.values(resultsByDomain);
  const summary = {
    totalAudited: all.length,
    elapsedSec: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
    withAny: all.filter((x) => x.next.academic || x.next.identity || x.next.vpn).length,
    vpn: {
      liveTotal: all.filter((x) => Boolean(x.next.vpn)).length,
      kept: all.filter((x) => x.status.vpn === 'kept').length,
      replaced: all.filter((x) => x.status.vpn === 'replaced').length,
      added: all.filter((x) => x.status.vpn === 'added').length,
      removed: all.filter((x) => x.status.vpn === 'removed').length,
    },
    academic: {
      total: all.filter((x) => Boolean(x.next.academic)).length,
      liveStrict: all.filter((x) => x.next.academic && x.status.academic !== 'intranet_kept').length,
      intranetKept: all.filter((x) => x.status.academic === 'intranet_kept').length,
      kept: all.filter((x) => x.status.academic === 'kept').length,
      replaced: all.filter((x) => x.status.academic === 'replaced').length,
      added: all.filter((x) => x.status.academic === 'added').length,
      removed: all.filter((x) => x.status.academic === 'removed').length,
    },
    identity: {
      liveTotal: all.filter((x) => Boolean(x.next.identity)).length,
      kept: all.filter((x) => x.status.identity === 'kept').length,
      replaced: all.filter((x) => x.status.identity === 'replaced').length,
      added: all.filter((x) => x.status.identity === 'added').length,
      removed: all.filter((x) => x.status.identity === 'removed').length,
    },
    sampleReplacements: all.filter((x) => x.notes.some((n) => n.includes('->'))).slice(0, 60).map((x) => ({ name: x.name, domain: x.domain, notes: x.notes })),
    sampleRemovals: all.filter((x) => x.notes.some((n) => n.includes('REMOVED'))).slice(0, 40).map((x) => ({ name: x.name, domain: x.domain, notes: x.notes })),
  };

  if (ONLY_DOMAINS) {
    console.log(JSON.stringify(all, null, 2));
  } else {
    fs.writeFileSync(REPORT_PATH, JSON.stringify(summary, null, 2), 'utf8');
    console.log('=== AUDIT COMPLETE ===');
    console.log(JSON.stringify(summary, null, 2));
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
