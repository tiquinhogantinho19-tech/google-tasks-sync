import { useEffect, useState } from 'react';
import type { School, SchoolLinks } from '../utils/schoolDirectory';
import { decodeSchoolHtml, schoolPageLimit } from '../utils/schoolPage';

type Lookup = {
  school: School;
  links: SchoolLinks;
  status: 'loading' | 'done' | 'incomplete' | 'file';
  message?: string;
};

// Short-lived public links only. Do not persist queries, documents or school selections.
const recent = new Map<string, { links: SchoolLinks; expires: number }>();

function keepOnlyMissing(school: School, links: SchoolLinks): SchoolLinks {
  const presets = school.shortcuts;
  if (!presets) return links;
  const filtered: SchoolLinks = {};
  if (links.academic && !presets.academic) filtered.academic = links.academic;
  if (links.identity && !presets.identity) filtered.identity = links.identity;
  if (links.vpn && !presets.vpn) filtered.vpn = links.vpn;
  return filtered;
}

export function useSchoolLinks(school: School | null) {
  const [lookup, setLookup] = useState<Lookup>();
  const [retry, setRetry] = useState(0);
  const current = lookup?.school === school ? lookup : undefined;
  useEffect(() => {
    if (!school) {
      setLookup(undefined);
      return;
    }
    // Skip runtime homepage scraping when all three portals are already verified built-in presets.
    if (school.shortcuts?.academic && school.shortcuts?.identity && school.shortcuts?.vpn) {
      setLookup({ school, links: {}, status: 'done' });
      return;
    }
    const cached = recent.get(school.host);
    if (cached && cached.expires > Date.now()) {
      setLookup({ school, links: keepOnlyMissing(school, cached.links), status: 'done' });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const update = (links: SchoolLinks, status: Lookup['status']) => {
      if (!signal.aborted) setLookup({ school, links: keepOnlyMissing(school, links), status });
    };
    update({}, 'loading');
    const timer = window.setTimeout(async () => {
      try {
        const { discoverSchoolLinks } = await import('../utils/schoolDiscovery');
        if (signal.aborted) return;
        const { links, incomplete } = await discoverSchoolLinks(school, signal, undefined,
          partial => update(partial, 'loading'));
        if (signal.aborted) return;
        if (!incomplete && Object.keys(links).length) {
          if (recent.size >= 16) recent.delete(recent.keys().next().value!);
          recent.set(school.host, { links, expires: Date.now() + 10 * 60_000 });
        }
        update(links, incomplete ? 'incomplete' : 'done');
      } catch {
        update({}, 'incomplete');
      }
    }, 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [school, retry]);

  function refresh() {
    if (!school) return;
    recent.delete(school.host);
    setRetry(n => n + 1);
  }

  async function readSaved(file: File) {
    if (!school || !current || current.status === 'loading') return;
    let next: Lookup;
    try {
      if (!/\.html?$/i.test(file.name) || file.size > schoolPageLimit) throw new Error();
      const { linksFromSavedHomepage } = await import('../utils/schoolDiscovery');
      const html = decodeSchoolHtml(new Uint8Array(await file.arrayBuffer()));
      const links = keepOnlyMissing(school, linksFromSavedHomepage(school, html));
      next = Object.keys(links).length
        ? { school, links: { ...links, ...current.links }, status: 'file' }
        : { ...current, message: '该网页没有可补充的入口。' };
    } catch {
      next = { ...current, message: '请选择不超过 1 MB 的官网 HTML 网页。' };
    }
    setLookup(prev => prev === current ? next : prev);
  }

  return { links: current?.links ?? {}, status: current?.status ?? 'loading', message: current?.message, refresh, readSaved };
}
