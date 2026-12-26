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
}

export interface SavedPortalEntry {
  url: string;
  label: string;
  lastUsedAt: string;
}

const RECENT_PORTALS_KEY = 'gts_recent_campus_portals_v1';

interface DesktopAppPortalBridge {
  isElectron?: boolean;
  openCampusPortal?: (url: string) => Promise<CampusPortalExtractResult>;
}

interface AndroidPortalBridge {
  isCampusPortalSupported?: () => boolean;
  openCampusPortal?: (url: string) => boolean;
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
  if (
    android &&
    typeof android.openCampusPortal === 'function' &&
    (!android.isCampusPortalSupported || android.isCampusPortalSupported())
  ) {
    return 'android';
  }
  return 'web';
}

export function isEmbeddedCampusPortalSupported(): boolean {
  return getPortalRuntimeMode() !== 'web';
}

export function normalizePortalInputUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function loadRecentPortalEntries(): SavedPortalEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_PORTALS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && typeof x.url === 'string' && x.url.trim())
      .slice(0, 6);
  } catch {
    return [];
  }
}

export function saveRecentPortalEntry(url: string, label?: string): SavedPortalEntry[] {
  const cleanUrl = normalizePortalInputUrl(url);
  if (!cleanUrl) return loadRecentPortalEntries();
  let hostLabel = (label || '').trim();
  if (!hostLabel) {
    try {
      hostLabel = new URL(cleanUrl).hostname;
    } catch {
      hostLabel = cleanUrl;
    }
  }
  const prev = loadRecentPortalEntries().filter((e) => e.url !== cleanUrl);
  const next: SavedPortalEntry[] = [
    { url: cleanUrl, label: hostLabel.slice(0, 28), lastUsedAt: new Date().toISOString() },
    ...prev,
  ].slice(0, 6);
  try {
    localStorage.setItem(RECENT_PORTALS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function removeRecentPortalEntry(url: string): SavedPortalEntry[] {
  const next = loadRecentPortalEntries().filter((e) => e.url !== url);
  try {
    localStorage.setItem(RECENT_PORTALS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

let activeAndroidPortalResolver: ((res: CampusPortalExtractResult) => void) | null = null;

/**
 * Opens the native embedded campus portal browser (Electron window or Android Activity)
 * and resolves once the user finishes logging in and taps "提取当前页课表" (or cancels).
 */
export async function launchCampusPortalAndExtract(
  rawUrl: string,
): Promise<CampusPortalExtractResult> {
  const normalized = normalizePortalInputUrl(rawUrl);
  if (!normalized) {
    return { ok: false, error: '请输入正确的学校教务系统网址（如 https://jwxt.xxx.edu.cn）' };
  }

  const mode = getPortalRuntimeMode();
  if (mode === 'electron') {
    const desktop = getDesktopBridge()!;
    return await desktop.openCampusPortal!(normalized);
  }

  if (mode === 'android') {
    const android = getAndroidBridge()!;
    return await new Promise<CampusPortalExtractResult>((resolve) => {
      if (activeAndroidPortalResolver) {
        activeAndroidPortalResolver({ ok: false, cancelled: true });
      }
      activeAndroidPortalResolver = resolve;

      const win = window as unknown as {
        __onNativePortalResult?: (payload: CampusPortalExtractResult) => void;
      };
      win.__onNativePortalResult = (payload: CampusPortalExtractResult) => {
        const done = activeAndroidPortalResolver;
        activeAndroidPortalResolver = null;
        delete win.__onNativePortalResult;
        if (done) {
          done(payload || { ok: false, cancelled: true });
        }
      };

      const launched = android.openCampusPortal!(normalized);
      if (!launched) {
        activeAndroidPortalResolver = null;
        delete win.__onNativePortalResult;
        resolve({ ok: false, error: '无法启动内置教务页面，请检查网址后重试' });
      }
    });
  }

  return {
    ok: false,
    error: '网页版受浏览器安全策略限制，不支持内嵌抓取其他网站，请使用 Android APK 或 Windows 客户端。',
  };
}
