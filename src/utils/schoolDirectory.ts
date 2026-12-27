/** Directory searches run on the device. Only an explicit action opens a website or Bing. */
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

function bingSearch(terms: string) {
  return 'https://cn.bing.com/search?q=' + encodeURIComponent(terms);
}

// Do not offer to send arbitrary pasted text, credentials or URLs to a search engine.
export function schoolWebsiteSearch(value: string) {
  const key = normalize(value);
  return /^[\p{Script=Han}·()\-]{2,48}$/u.test(key) &&
    /(大学|学院|学校|中学|小学|校区|职高|技校|大學|學院|學校|中學|小學)/.test(key)
    ? bingSearch(key + ' 官网')
    : null;
}

export function schoolDestination(school: School, entrance: SchoolEntrance) {
  const host = entrance === 'home' ? school.host : school.shortcuts?.[entrance];
  if (host && isHost(host) && (host === school.domain || host.endsWith('.' + school.domain))) {
    return { url: 'https://' + host + '/', host, search: false };
  }
  // Never generate login domains from a prefix. Unlisted services need explicit discovery.
  const term = entrance === 'academic' ? '教务系统' : schoolEntrances[entrance];
  return {
    url: bingSearch(`site:${school.domain} ${school.name} ${term}`),
    host: school.domain,
    search: true,
  };
}
