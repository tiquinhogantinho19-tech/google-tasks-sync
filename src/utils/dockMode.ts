export type MobileDockMode = 'split' | 'google-fab' | 'unified';

export interface DockModeOption {
  id: MobileDockMode;
  label: string;
  badge?: string;
  desc: string;
}

export const MOBILE_DOCK_MODE_OPTIONS: DockModeOption[] = [
  { id: 'split', label: '独立', desc: 'AI 在底栏右侧' },
  { id: 'google-fab', label: '悬浮', desc: 'AI 悬浮在右下角' },
  { id: 'unified', label: '一体', desc: 'AI 与其他页面并排' },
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
