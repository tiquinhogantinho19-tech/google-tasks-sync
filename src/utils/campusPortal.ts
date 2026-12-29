/**
 * Native embedded campus portal browser bridge (Windows Electron + Android Capacitor APK).
 * Lets the user legitimately log into their own university academic portal inside an embedded
 * WebView/BrowserWindow and click "提取当前页课表" to hand rendered DOM/text/screenshot back to our parser.
 */

export interface CampusPortalExtractResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  url?: string;
  title?: string;
  html?: string;
  text?: string;
  imageDataUrl?: string;
  frameCount?: number;
  tableCount?: number;
  autoExtracted?: boolean;
  appOnlyBlocked?: boolean;
  openedPerfectCampus?: boolean;
}

export interface CampusPortalLaunchOptions {
  autoExtract?: boolean;
}

export interface NativeSharedImage {
  fileName: string;
  mimeType: string;
  dataUrl: string;
}

export type NativeSharedPayload =
  | { kind: 'images'; images: NativeSharedImage[] }
  | { kind: 'text'; text: string };

export interface SavedPortalEntry {
  url: string;
  label: string;
  lastUsedAt: string;
}

const RECENT_PORTALS_KEY = 'gts_recent_campus_portals_v1';

interface DesktopAppPortalBridge {
  isElectron?: boolean;
  openCampusPortal?: (
    url: string,
    options?: CampusPortalLaunchOptions,
  ) => Promise<CampusPortalExtractResult>;
}

interface AndroidPortalBridge {
  isCampusPortalSupported?: () => boolean;
  openCampusPortal?: (url: string) => boolean;
  openCampusPortalWithOptions?: (url: string, autoExtract: boolean) => boolean;
  isPerfectCampusInstalled?: () => boolean;
  openPerfectCampus?: (rawUrl: string) => boolean;
  consumePendingShare?: () => string;
}

function getDesktopBridge(): DesktopAppPortalBridge | undefined {
  return (window as unknown as { desktopApp?: DesktopAppPortalBridge }).desktopApp;
}

function getAndroidBridge(): AndroidPortalBridge | undefined {
  return (window as unknown as { TasksAndroidBridge?: AndroidPortalBridge }).TasksAndroidBridge;
}

export function getPortalRuntimeMode(): 'electron' | 'android' | 'web' {
  const desktop = getDesktopBridge();
  if (desktop?.isElectron && typeof desktop.openCampusPortal === 'function') {
    return 'electron';
  }
  const android = getAndroidBridge();
  try {
    if (typeof android?.openCampusPortal === 'function' &&
        (!android.isCampusPortalSupported || android.isCampusPortalSupported())) {
      return 'android';
    }
  } catch {
    // A detached or incompatible WebView bridge must not break file import.
  }
  return 'web';
}

export function normalizePortalInputUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\\\x00-\x1f\x7f]/.test(trimmed)) return null;
  const withScheme = /^https?:\/\//i.test(trimmed);
  if (!withScheme && /^[a-z][\w+.-]*:/i.test(trimmed) &&
      !/^(?:localhost|[^/:?#]+\.[^/:?#]+):\d+(?:[/?#]|$)/i.test(trimmed)) return null;
  try {
    const u = new URL(withScheme ? trimmed : `https://${trimmed}`);
    if (u.username || u.password || !u.hostname) return null;
    // URL treats bare numbers (including student IDs) as IPv4 addresses.
    // Only accept dotted IPv4 that the user actually supplied.
    if (/^\d+(?:\.\d+){3}$/.test(u.hostname) &&
        trimmed.replace(/^https?:\/\//i, '').split(/[/:?#]/, 1)[0] !== u.hostname) return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost' && !u.hostname.startsWith('[')) return null;
    return u.href;
  } catch {
    return null;
  }
}

function writeRecentPortals(entries: SavedPortalEntry[]) {
  try {
    localStorage.setItem(RECENT_PORTALS_KEY, JSON.stringify(entries));
  } catch {
    // History is optional in private browsing.
  }
  return entries;
}

// Never persist SSO paths, tickets, fragments or personalized page titles.
function portalEntry(raw: string, lastUsedAt: string): SavedPortalEntry | null {
  const normalized = normalizePortalInputUrl(raw);
  if (!normalized) return null;
  const url = new URL(normalized);
  return { url: url.origin + '/', label: url.host, lastUsedAt };
}

export function loadRecentPortalEntries(): SavedPortalEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_PORTALS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: SavedPortalEntry[] = [];
    for (const item of parsed) {
      if (typeof item?.url !== 'string') continue;
      const entry = portalEntry(item.url, typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '');
      if (entry && !entries.some((e) => e.url === entry.url)) entries.push(entry);
      if (entries.length === 6) break;
    }
    // Clean up full URLs stored by v1.1.4 on the first read.
    if (raw !== JSON.stringify(entries)) writeRecentPortals(entries);
    return entries;
  } catch {
    return [];
  }
}

export function saveRecentPortalEntry(url: string): SavedPortalEntry[] {
  const entry = portalEntry(url, new Date().toISOString());
  const prev = loadRecentPortalEntries();
  if (!entry) return prev;
  return writeRecentPortals([entry, ...prev.filter((e) => e.url !== entry.url)].slice(0, 6));
}

export function removeRecentPortalEntry(url: string): SavedPortalEntry[] {
  return writeRecentPortals(loadRecentPortalEntries().filter((e) => e.url !== url));
}

/**
 * Opens the native embedded campus portal browser (Electron window or Android Activity)
 * and resolves once the user finishes logging in and taps "提取当前页课表" (or cancels).
 */
export async function launchCampusPortalAndExtract(
  rawUrl: string,
  options?: CampusPortalLaunchOptions,
): Promise<CampusPortalExtractResult> {
  const normalized = normalizePortalInputUrl(rawUrl);
  if (!normalized) {
    return { ok: false, error: '请输入正确的学校教务系统网址（如 https://jwxt.xxx.edu.cn）' };
  }

  const autoExtract = Boolean(options?.autoExtract);
  const mode = getPortalRuntimeMode();
  if (mode === 'electron') {
    const desktop = getDesktopBridge()!;
    return autoExtract
      ? await desktop.openCampusPortal!(normalized, { autoExtract: true })
      : await desktop.openCampusPortal!(normalized);
  }

  if (mode === 'android') {
    const android = getAndroidBridge()!;
    const win = window as Window & {
      __onNativePortalResult?: (payload: CampusPortalExtractResult) => void;
    };
    if (win.__onNativePortalResult) {
      return { ok: false, error: '教务页面已打开，请先完成提取或关闭该页面。' };
    }
    return new Promise<CampusPortalExtractResult>((resolve) => {
      const finish = (payload: CampusPortalExtractResult) => {
        if (win.__onNativePortalResult !== finish) return;
        delete win.__onNativePortalResult;
        resolve(payload || { ok: false, cancelled: true });
      };
      win.__onNativePortalResult = finish;
      try {
        const launched =
          autoExtract && typeof android.openCampusPortalWithOptions === 'function'
            ? android.openCampusPortalWithOptions(normalized, true)
            : android.openCampusPortal!(normalized);
        if (launched) return;
      } catch {
        // Synchronous bridge failures need the same cleanup as a rejected launch.
      }
      finish({ ok: false, error: '无法启动内置教务页面，请检查网址后重试' });
    });
  }

  return {
    ok: false,
    error: '网页版受浏览器安全策略限制，不支持内嵌抓取其他网站，请使用 Android APK 或 Windows 客户端。',
  };
}

export function isPerfectCampusLaunchSupported(): boolean {
  const android = getAndroidBridge();
  return typeof android?.openPerfectCampus === 'function' &&
    (typeof android.isPerfectCampusInstalled !== 'function' || isPerfectCampusInstalled());
}

export function isPerfectCampusInstalled(): boolean {
  const android = getAndroidBridge();
  try {
    return Boolean(android?.isPerfectCampusInstalled?.());
  } catch {
    return false;
  }
}

// A platform name in the share caption, path or query is not proof of ownership.
export function isPerfectCampusUrl(raw: string): boolean {
  if (!/^(?:https?|wanxiao):\/\//i.test(raw) || /[\\\s\x00-\x1f\x7f]/.test(raw)) return false;
  try {
    const url = new URL(raw);
    if (!url.hostname || url.username || url.password || url.port) return false;
    if (url.protocol === 'wanxiao:') return /^[a-z0-9._-]+$/i.test(url.hostname);
    return /(?:^|\.)(?:59wanmei|17wanxiao|wanxiao)\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
}

export function isAppOnlyCampusLink(raw: string): boolean {
  if (!isPerfectCampusUrl(raw)) return false;
  const url = new URL(raw);
  return url.protocol === 'wanxiao:' || url.hostname === 'course.59wanmei.com' ||
    /shareCoursePreview/i.test(url.pathname + url.hash);
}

/**
 * Jumps directly to the installed Perfect Campus app (com.newcapec.mobile.ncp) on Android.
 */
export function openPerfectCampusApp(rawUrl?: string): { ok: boolean; error?: string } {
  const android = getAndroidBridge();
  if (typeof android?.openPerfectCampus !== 'function') {
    return { ok: false, error: '当前环境不支持直接拉起完美校园 App，请在手机上打开完美校园。' };
  }
  const target = rawUrl?.trim() || '';
  if (target && !isPerfectCampusUrl(target)) return { ok: false, error: '请使用完美校园官方分享链接。' };
  try {
    const ok = Boolean(android.openPerfectCampus(target));
    return ok
      ? { ok: true }
      : { ok: false, error: '无法打开完美校园，请改选课表截图。' };
  } catch {
    return { ok: false, error: '无法跳转完美校园 App，请手动打开完美校园。' };
  }
}

/**
 * Consumes any pending image/text payload shared into the Android app via ACTION_SEND / ACTION_SEND_MULTIPLE.
 */
export function consumeNativeSharedImport(): NativeSharedPayload | null {
  const android = getAndroidBridge();
  if (typeof android?.consumePendingShare !== 'function') return null;
  try {
    const raw = android.consumePendingShare();
    if (!raw || !raw.trim()) return null;
    const parsed = JSON.parse(raw) as Partial<NativeSharedPayload>;
    if (parsed?.kind === 'images' && Array.isArray((parsed as { images?: unknown }).images)) {
      const images = (parsed as { images: NativeSharedImage[] }).images.filter(
        (item) => item && typeof item.dataUrl === 'string' && item.dataUrl.startsWith('data:image/'),
      );
      return images.length > 0 ? { kind: 'images', images } : null;
    }
    if (parsed?.kind === 'text' && typeof (parsed as { text?: unknown }).text === 'string') {
      const text = (parsed as { text: string }).text.trim();
      return text ? { kind: 'text', text } : null;
    }
    return null;
  } catch {
    return null;
  }
}
