export interface TagPreset {
  name: string;
  color: string;
  bg: string;
  darkColor: string;
  darkBg: string;
}

export const PRESET_TAGS: TagPreset[] = [
  {
    name: '考试',
    color: '#C5221F',
    bg: 'rgba(217, 48, 37, 0.1)',
    darkColor: '#F2B8B5',
    darkBg: 'rgba(242, 184, 181, 0.16)',
  },
  {
    name: '作业',
    color: '#0B57D0',
    bg: 'rgba(11, 87, 208, 0.1)',
    darkColor: '#A8C7FA',
    darkBg: 'rgba(168, 199, 250, 0.16)',
  },
  {
    name: '限时任务',
    color: '#137333',
    bg: 'rgba(24, 128, 56, 0.11)',
    darkColor: '#81C995',
    darkBg: 'rgba(129, 201, 149, 0.16)',
  },
  {
    name: '课程',
    color: '#7627BB',
    bg: 'rgba(132, 48, 206, 0.1)',
    darkColor: '#D7AEFB',
    darkBg: 'rgba(215, 174, 251, 0.16)',
  },
];

const CUSTOM_PALETTE: Array<{ color: string; bg: string }> = [
  { color: '#007B83', bg: 'rgba(0, 123, 131, 0.11)' },
  { color: '#B06000', bg: 'rgba(227, 116, 0, 0.12)' },
  { color: '#3F51B5', bg: 'rgba(63, 81, 181, 0.11)' },
  { color: '#B80672', bg: 'rgba(184, 6, 114, 0.1)' },
  { color: '#444746', bg: 'rgba(68, 71, 70, 0.1)' },
];

const CUSTOM_TAGS_STORAGE_KEY = 'gts_custom_tags_v1';

export function normalizeTagName(raw: string): string {
  return raw.replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 16);
}

export function normalizeTagsList(tags?: string[] | null): string[] {
  if (!Array.isArray(tags)) return [];
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const clean = normalizeTagName(t);
    if (clean) return [clean];
  }
  return [];
}

export function loadSavedCustomTags(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_TAGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return normalizeTagsList(parsed);
  } catch {
    return [];
  }
}

export function saveCustomTag(tagName: string): string[] {
  const clean = normalizeTagName(tagName);
  const existing = loadSavedCustomTags();
  if (!clean || PRESET_TAGS.some((p) => p.name === clean)) return existing;
  if (existing.includes(clean)) return existing;
  const next = [...existing, clean];
  try {
    localStorage.setItem(CUSTOM_TAGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function removeSavedCustomTag(tagName: string): string[] {
  const next = loadSavedCustomTags().filter((t) => t !== tagName);
  try {
    localStorage.setItem(CUSTOM_TAGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

/**
 * 合并「内置预设标签 + 已保存自定义标签 + 所有现有任务里用过的标签」
 */
export function collectAvailableTags(
  tasks: Array<{ tags?: string[] }>,
  extraSaved: string[] = [],
): string[] {
  const presetNames = PRESET_TAGS.map((p) => p.name);
  const set = new Set<string>(presetNames);
  for (const t of extraSaved) {
    const clean = normalizeTagName(t);
    if (clean) set.add(clean);
  }
  for (const task of tasks) {
    for (const t of task.tags || []) {
      const clean = normalizeTagName(t);
      if (clean) set.add(clean);
    }
  }
  return Array.from(set);
}

export function getTagColorStyle(tagName: string): { color: string; background: string } {
  const preset = PRESET_TAGS.find((p) => p.name === tagName);
  if (preset) {
    return { color: preset.color, background: preset.bg };
  }
  let hash = 0;
  for (let i = 0; i < tagName.length; i++) {
    hash = (hash * 31 + tagName.charCodeAt(i)) >>> 0;
  }
  const picked = CUSTOM_PALETTE[hash % CUSTOM_PALETTE.length];
  return { color: picked.color, background: picked.bg };
}
