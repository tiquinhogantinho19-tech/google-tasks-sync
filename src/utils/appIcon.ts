export type AppIconId = 'porcelain' | 'sapphire' | 'midnight' | 'acrylic';

export interface AppIconOption {
  id: AppIconId;
  code: string;
  label: string;
  badge?: string;
  desc: string;
}

export const DEFAULT_APP_ICON: AppIconId = 'porcelain';

export const APP_ICON_OPTIONS: AppIconOption[] = [
  {
    id: 'porcelain',
    code: '02',
    label: '悬浮磨砂白瓷',
    badge: '默认',
    desc: '哑光白瓷下凹圆盘 + 釉面钴蓝对勾',
  },
  {
    id: 'sapphire',
    code: '01',
    label: '液态玻璃蓝宝石',
    desc: '通透蓝宝石玻璃 + 悬浮透镜瓷白对勾',
  },
  {
    id: 'midnight',
    code: '03',
    label: '深空磨砂钛蓝',
    desc: '暗夜玻璃叠层 + 发光铂银对勾',
  },
  {
    id: 'acrylic',
    code: '04',
    label: '立体叠层卡片',
    desc: '双层亚克力日程卡 + 独立 AI 徽章',
  },
];

const APP_ICON_STORAGE_KEY = 'gts_app_icon_v1';

export function isValidAppIcon(value: unknown): value is AppIconId {
  return (
    value === 'porcelain' ||
    value === 'sapphire' ||
    value === 'midnight' ||
    value === 'acrylic'
  );
}

export function getAppIconUrl(id: AppIconId): string {
  const safe: AppIconId = isValidAppIcon(id) ? id : DEFAULT_APP_ICON;
  return `./app-icons/${safe}.png`;
}

export function loadAppIcon(): AppIconId {
  try {
    const win = window as unknown as {
      TasksAndroidBridge?: { getAppIcon?: () => string };
    };
    const nativeId = win.TasksAndroidBridge?.getAppIcon?.();
    if (isValidAppIcon(nativeId)) return nativeId;
  } catch {
    // ignore native read errors
  }
  try {
    const raw = localStorage.getItem(APP_ICON_STORAGE_KEY);
    if (isValidAppIcon(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_APP_ICON;
}

export function saveAppIcon(id: AppIconId): void {
  try {
    localStorage.setItem(APP_ICON_STORAGE_KEY, id);
  } catch {
    // ignore
  }
}

export function applyAppIconRuntime(id: AppIconId, notifyNative = false): {
  androidSwitched: boolean;
  desktopSwitched: boolean;
} {
  const safe: AppIconId = isValidAppIcon(id) ? id : DEFAULT_APP_ICON;
  const href = getAppIconUrl(safe);

  // 1. Update browser tab favicon & apple-touch-icon
  try {
    const iconLink = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null;
    if (iconLink) {
      iconLink.type = 'image/png';
      iconLink.href = href;
    }
    const appleLink = document.querySelector('link[rel="apple-touch-icon"]') as HTMLLinkElement | null;
    if (appleLink) {
      appleLink.href = href;
    }
  } catch {
    // ignore
  }

  let desktopSwitched = false;
  let androidSwitched = false;

  // 2. Update Windows Electron window/taskbar icon live
  try {
    const win = window as unknown as {
      desktopApp?: { setAppIcon?: (iconId: string) => void };
    };
    if (typeof win.desktopApp?.setAppIcon === 'function') {
      win.desktopApp.setAppIcon(safe);
      desktopSwitched = true;
    }
  } catch {
    // ignore
  }

  // 3. Switch native Android launcher icon via activity-alias only on explicit user action
  if (notifyNative) {
    try {
      const win = window as unknown as {
        TasksAndroidBridge?: { setAppIcon?: (iconId: string) => boolean };
      };
      if (typeof win.TasksAndroidBridge?.setAppIcon === 'function') {
        androidSwitched = Boolean(win.TasksAndroidBridge.setAppIcon(safe));
      }
    } catch {
      // ignore
    }
  }

  return { androidSwitched, desktopSwitched };
}
