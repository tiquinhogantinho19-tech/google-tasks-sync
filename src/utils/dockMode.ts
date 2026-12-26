export type MobileDockMode = 'split' | 'google-fab' | 'unified';

export interface DockModeOption {
  id: MobileDockMode;
  label: string;
  badge?: string;
  desc: string;
}

export const MOBILE_DOCK_MODE_OPTIONS: DockModeOption[] = [
  {
    id: 'split',
    label: '分离双胶囊',
    badge: '推荐',
    desc: '左侧 3 格透镜滑条只管主页面，右侧独立玻璃 AI 球；退出 AI 滑条完全不动。',
  },
  {
    id: 'google-fab',
    label: 'Google 悬浮球',
    desc: '参考 Google 原生双球方案：底栏纯 3 格居中滑条，AI 独立悬浮在右下角。',
  },
  {
    id: 'unified',
    label: '一体四格',
    desc: '四格一体滑条，支持一指滑到底进 AI；进屏后透镜静默归位，消除退出乱跳。',
  },
];

const DOCK_MODE_STORAGE_KEY = 'gts_mobile_dock_mode_v1';

function isValidDockMode(value: unknown): value is MobileDockMode {
  return value === 'split' || value === 'google-fab' || value === 'unified';
}

export function loadMobileDockMode(): MobileDockMode {
  try {
    const raw = localStorage.getItem(DOCK_MODE_STORAGE_KEY);
    if (isValidDockMode(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return 'split';
}

export function saveMobileDockMode(mode: MobileDockMode): void {
  try {
    localStorage.setItem(DOCK_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}
