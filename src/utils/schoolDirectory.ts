/** Names are matched locally. Only a resolved directory entry can start discovery. */
export const schoolEntrances = {
  home: '学校官网',
  academic: '教务管理系统',
  identity: '统一身份认证',
  vpn: 'WebVPN',
} as const;

export type SchoolEntrance = keyof typeof schoolEntrances;

interface Shortcuts {
  aliases?: string[];
  academic?: string;
  identity?: string;
  vpn?: string;
}

export interface School {
  name: string;
  region: string;
  host: string;
  domain: string;
  key: string;
  aliases: string[];
  shortcuts?: Shortcuts;
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function isHost(host: string) {
  return host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);
}

export function buildSchoolIndex(rows: string[][], shortcuts: Record<string, Shortcuts>): School[] {
  const schools: School[] = [];
  for (const [name, region, host, ...aliases] of rows) {
    if (!name || !region || !host || !isHost(host)) continue;
    const domain = host.replace(/^www\./, '');
    const extra = shortcuts[domain];
    const acronym = domain.split('.')[0];
    if (acronym.length >= 2 && !['en', 'english'].includes(acronym)) aliases.push(acronym);
    aliases.push(...(extra?.aliases ?? []));
    schools.push({ name, region, host, domain, key: normalize(name), aliases: aliases.map(normalize), shortcuts: extra });
  }
  return schools;
}

export function isSchoolQuery(value: string) {
  const key = normalize(value);
  return key !== 'localhost' && /^[\p{Script=Han}a-z·()\-]{1,64}$/u.test(key);
}

export function findSchools(schools: School[], value: string) {
  const key = normalize(value);
  const ranked: { school: School; score: number }[] = [];
  if (key.length >= 2 && isSchoolQuery(key)) {
    for (const school of schools) {
      let score: number;
      if (school.key === key) score = 0;
      else if (school.aliases.includes(key)) score = 1;
      else if (school.key.startsWith(key)) score = 2;
      else if (school.key.includes(key)) score = 3;
      else if (school.aliases.some(alias => alias.startsWith(key))) score = 4;
      else if (school.aliases.some(alias => alias.includes(key))) score = 5;
      else continue;
      ranked.push({ school, score });
    }
    ranked.sort((a, b) => a.score - b.score || a.school.name.length - b.school.name.length);
  }
  const best = ranked[0];
  // An ambiguous abbreviation must never silently choose the first campus.
  const match = best && best.score <= 1 && best.score !== ranked[1]?.score ? best.school : null;
  return { match, count: ranked.length, results: ranked.slice(0, 6).map(item => item.school) };
}

export type SchoolService = Exclude<SchoolEntrance, 'home'>;
export type SchoolLinks = Partial<Record<SchoolService, string>>;

function onCampus(url: URL, school: School) {
  return url.protocol === 'https:' && !url.username && !url.password &&
    isHost(url.hostname) && (url.hostname === school.domain || url.hostname.endsWith('.' + school.domain));
}

// Only retain public, reusable navigation links. A login service may specify a
// return URL, but it must point back to the same university and contain no secrets.
export function resolveSchoolLink(school: School, raw: string, base: string): URL | null {
  if (!raw || raw.length > 1500 || /[\\\x00-\x1f\x7f]/.test(raw) || /^#(?!\/)/.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    if (url.protocol === 'http:' && !url.port) url.protocol = 'https:';
    if (!onCampus(url, school) || (url.port && url.port !== '8443')) return null;
    if (/;|%2f|%5c|%00|%3[b-f]/i.test(url.pathname) ||
        (url.hash && !/^#\/[\w/-]*$/.test(url.hash))) return null;
    for (const [name, value] of url.searchParams) {
      if (/^(?:service|redirect_uri|returnUrl|target|redirect|url)$/i.test(name)) {
        const destination = new URL(value, url);
        if (!onCampus(destination, school) || destination.search || destination.hash ||
            destination.port || /;|%|\\/.test(destination.pathname)) return null;
      } else if (!/^(?:id|appid|client_id|type|lang|language|locale|from|module|site|page|mode|sys|system)$/i.test(name)
          || !/^[\w.-]{1,64}$/.test(value)) return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function parsePresetShortcut(entry: string | undefined, domain: string): { host: string; pathname: string } | null {
  if (!entry || entry.length > 320 || entry.includes('://') || entry.includes('@') || /[?#\\;\s%]/.test(entry)) {
    return null;
  }
  const slash = entry.indexOf('/');
  const host = slash === -1 ? entry : entry.slice(0, slash);
  const pathname = slash === -1 ? '/' : entry.slice(slash);
  if (!isHost(host) || (host !== domain && !host.endsWith('.' + domain))) return null;
  if (!/^\/[a-zA-Z0-9._/~-]{0,120}$/.test(pathname) || pathname.includes('..') || pathname.includes('//')) return null;
  return { host, pathname };
}

export function schoolDestination(school: School, entrance: SchoolEntrance, links: SchoolLinks = {}) {
  const home = 'https://' + school.host + '/';
  if (entrance === 'home') return { url: home, host: school.host, source: 'home' as const };
  const found = links[entrance];
  const url = found && resolveSchoolLink(school, found, home);
  if (url) return { url: url.href, host: url.host, source: 'official' as const };
  const parsed = parsePresetShortcut(school.shortcuts?.[entrance], school.domain);
  if (!parsed) return null;
  return { url: 'https://' + parsed.host + parsed.pathname, host: parsed.host, source: 'preset' as const };
}
