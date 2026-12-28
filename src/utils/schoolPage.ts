import { resolveSchoolLink, type School } from './schoolDirectory.ts';

export const schoolPageLimit = 1024 * 1024;
interface SchoolPage {
  url: string;
  html: string;
  destination?: string;
}
export type ReadSchoolPage = (school: School, url: string, signal: AbortSignal) => Promise<SchoolPage>;

interface NativeReader {
  read(request: { id: string; host: string; url: string }): Promise<{
    data?: string;
    contentType?: string;
    redirect?: string;
  } | null>;
  cancel(request: { id: string }): void | Promise<void>;
}

function nativeReader() {
  const win = window as unknown as {
    desktopApp?: { schoolWebsite?: NativeReader };
    Capacitor?: { Plugins?: { SchoolWebsite?: NativeReader } };
  };
  return win.desktopApp?.schoolWebsite ?? win.Capacitor?.Plugins?.SchoolWebsite;
}

export function decodeSchoolHtml(data: Uint8Array, contentType = '') {
  if (!data.length || data.length > schoolPageLimit) throw new Error('Invalid school page size');
  const prefix = new TextDecoder().decode(data.subarray(0, 4096));
  const charset = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta\b[^>]*charset\s*=\s*["']?\s*([\w-]+)/i.exec(prefix)?.[1];
  if (/^(gb2312|gbk|gb18030|gb_2312-80|big5)$/i.test(charset ?? '')) {
    return new TextDecoder(charset?.toLowerCase() === 'big5' ? 'big5' : 'gb18030').decode(data);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('gb18030').decode(data);
  }
}

const isHtml = (type: string) => /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(type);

// Apply the same rules to public links and each native redirect. Login pages
// are destinations for the user, never documents to inspect automatically.
export function isNavigationPage(url: URL) {
  return !url.port && !url.search && !url.hash &&
    !/^(?:sso|cas|ids|webvpn|vpn|wvpn|sslvpn|authserver|jwgl(?:xt)?|jwxt|jwcxt|zhjw|jwxk|jwis|jwcgl)\./i.test(url.hostname) &&
    !/\/(?:login|logout|signin|signout|authserver|cas|oauth2?|sso|webvpn|register|admin|delete|remove|auth|jwglxt|jsxsd)(?:[./_-]|$)/i.test(url.pathname);
}

async function fetchPublicHtml(url: string, signal: AbortSignal) {
  // A static web client can only read pages that allow cross-origin requests.
  const response = await fetch(url, {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
    headers: { Accept: 'text/html, application/xhtml+xml' }, signal,
  });
  const type = response.headers.get('content-type') ?? '';
  if (!response.ok || !isHtml(type) || !response.body ||
      Number(response.headers.get('content-length')) > schoolPageLimit) {
    await response.body?.cancel();
    throw new Error('Unavailable school page');
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(schoolPageLimit);
  let offset = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return decodeSchoolHtml(bytes.subarray(0, offset), type);
      if (offset + part.value.length > bytes.length) throw new Error('School page too large');
      bytes.set(part.value, offset);
      offset += part.value.length;
    }
  } finally {
    await reader.cancel();
  }
}

let nextRequest = 0;

async function readNative(reader: NativeReader, host: string, url: string, signal: AbortSignal) {
  const id = `${Date.now()}-${++nextRequest}`;
  let cancel: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => {
      reject(new DOMException('Cancelled', 'AbortError'));
      void Promise.resolve(reader.cancel({ id })).catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const result = await Promise.race([reader.read({ id, host, url }), stopped]);
    if (!result) throw new Error('School page unavailable');
    if (result.redirect) return { redirect: result.redirect };
    if (!result.data || result.data.length > Math.ceil(schoolPageLimit / 3) * 4 || !isHtml(result.contentType ?? '')) {
      throw new Error('Invalid school document');
    }
    const bytes = Uint8Array.from(atob(result.data), c => c.charCodeAt(0));
    return { html: decodeSchoolHtml(bytes, result.contentType) };
  } finally {
    signal.removeEventListener('abort', cancel!);
  }
}

export const readSchoolPage: ReadSchoolPage = async (school, start, signal) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 6500);
  try {
    const reader = nativeReader();
    let next = start;
    let base = 'https://' + school.host + '/';
    for (let redirects = 0; redirects <= 2; redirects++) {
      if (signal.aborted || controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const url = resolveSchoolLink(school, next, base);
      if (!url) throw new Error('Not a school link');
      if (!isNavigationPage(url)) {
        // Some public portals point to SSO via an HTTP Location header. Let the
        // parser classify the target, without loading the authentication page.
        if (redirects > 0) return { url: base, html: '', destination: url.href };
        throw new Error('Not a public navigation page');
      }
      if (!reader) return { url: url.href, html: await fetchPublicHtml(url.href, controller.signal) };
      const result = await readNative(reader, school.host, url.href, controller.signal);
      if (result.html !== undefined) return { url: url.href, html: result.html };
      base = url.href;
      next = result.redirect!;
    }
    throw new Error('Too many redirects');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
};
