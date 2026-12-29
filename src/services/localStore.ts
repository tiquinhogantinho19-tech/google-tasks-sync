import type { AppDataSnapshot } from '../types';
import { addDaysYMD, getTodayYMD, getTomorrowYMD } from '../utils/date.ts';
import { generateId, nowIso } from '../utils/id.ts';
import { createDefaultTimetableSettings, createStarterCourses } from '../utils/timetable.ts';

const LOCAL_DATA_KEY = 'gts_local_data_v1';
const CLOUD_CACHE_PREFIX = 'gts_cloud_cache_v1_';
const THEME_KEY = 'gts_theme_v1';
const CHANNEL_NAME = 'gts_local_broadcast_v1';

let sharedBroadcastChannel: BroadcastChannel | null = null;

function getSharedBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedBroadcastChannel;
}

export function createStarterSnapshot(): AppDataSnapshot {
  const now = nowIso();
  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();
  const inThreeDays = addDaysYMD(today, 3);

  const inboxId = generateId();
  const studyId = generateId();
  const lifeId = generateId();

  const task1Id = generateId();
  const task2Id = generateId();
  const task3Id = generateId();
  const task4Id = generateId();

  return {
    lists: [
      {
        id: inboxId,
        name: '我的任务',
        color: '#1A73E8',
        sortOrder: 0,
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: studyId,
        name: '学习与项目',
        color: '#188038',
        sortOrder: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: lifeId,
        name: '生活日常',
        color: '#E37400',
        sortOrder: 2,
        createdAt: now,
        updatedAt: now,
      },
    ],
    tasks: [
      {
        id: task1Id,
        listId: inboxId,
        title: '导入本学期课表',
        notes: '在「课表」右上角打开导入菜单。',
        dueDate: today,
        dueTime: '20:00',
        repeatRule: 'none',
        isStarred: true,
        isCompleted: false,
        completedAt: null,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: task2Id,
        listId: studyId,
        title: '整理本周课程笔记',
        notes: '',
        dueDate: today,
        dueTime: null,
        repeatRule: 'weekly',
        isStarred: false,
        isCompleted: false,
        completedAt: null,
        sortOrder: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: task3Id,
        listId: lifeId,
        title: '操场跑步 30 分钟',
        notes: '',
        dueDate: tomorrow,
        dueTime: '19:30',
        repeatRule: 'daily',
        isStarred: false,
        isCompleted: false,
        completedAt: null,
        sortOrder: 2,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: task4Id,
        listId: studyId,
        title: '规划下周日程',
        notes: '',
        dueDate: inThreeDays,
        dueTime: null,
        repeatRule: 'none',
        isStarred: false,
        isCompleted: false,
        completedAt: null,
        sortOrder: 3,
        createdAt: now,
        updatedAt: now,
      },
    ],
    subtasks: [
      {
        id: generateId(),
        taskId: task2Id,
        title: '回顾核心接口设计与数据库表结构',
        isCompleted: true,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: generateId(),
        taskId: task2Id,
        title: '把易错点整理到个人笔记',
        isCompleted: false,
        sortOrder: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    courses: createStarterCourses(),
    timetableSettings: createDefaultTimetableSettings(),
  };
}

// Only schedule fields belong in a backup or a task cache. Keep account settings separate.
export function scheduleSnapshot(data: AppDataSnapshot): AppDataSnapshot {
  const { lists, tasks, subtasks, courses, timetableSettings } = data;
  return { lists, tasks, subtasks, courses, timetableSettings };
}

export function normalizeSnapshot(raw: Partial<AppDataSnapshot> | null | undefined): AppDataSnapshot {
  const now = nowIso();
  const lists =
    Array.isArray(raw?.lists) && raw.lists.length > 0
      ? raw.lists
      : [
          {
            id: generateId(),
            name: '我的任务',
            color: '#1A73E8',
            sortOrder: 0,
            isDefault: true,
            createdAt: now,
            updatedAt: now,
          },
        ];

  const hasCoursesField = Array.isArray(raw?.courses);
  const courses = hasCoursesField ? raw!.courses! : createStarterCourses();
  const timetableSettings =
    raw?.timetableSettings &&
    typeof raw.timetableSettings.semesterStartDate === 'string' &&
    Array.isArray(raw.timetableSettings.periods)
      ? raw.timetableSettings
      : createDefaultTimetableSettings();

  return {
    lists,
    tasks: Array.isArray(raw?.tasks) ? raw!.tasks! : [],
    subtasks: Array.isArray(raw?.subtasks) ? raw!.subtasks! : [],
    courses,
    timetableSettings,
  };
}

export function loadLocalData(): AppDataSnapshot {
  try {
    const raw = localStorage.getItem(LOCAL_DATA_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppDataSnapshot>;
      if (Array.isArray(parsed.lists) && Array.isArray(parsed.tasks)) {
        const normalized = normalizeSnapshot(parsed);
        if (!Array.isArray(parsed.courses) || !parsed.timetableSettings || 'aiConfig' in parsed) {
          saveLocalData(normalized, false);
        }
        return normalized;
      }
    }
  } catch {
    // Fallback to starter data
  }
  const starter = createStarterSnapshot();
  saveLocalData(starter, false);
  return starter;
}

export function saveLocalData(data: AppDataSnapshot, broadcast = true): void {
  try {
    localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(scheduleSnapshot(data)));
    if (broadcast) {
      getSharedBroadcastChannel()?.postMessage({ type: 'local_updated', timestamp: Date.now() });
    }
  } catch {
    // Ignore quota errors
  }
}

export function subscribeLocalBroadcast(onUpdate: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const ch = new BroadcastChannel(CHANNEL_NAME);
  ch.onmessage = (event) => {
    if (event.data?.type === 'local_updated') {
      onUpdate();
    }
  };
  return () => ch.close();
}

export function loadCloudCache(userId: string): AppDataSnapshot | null {
  try {
    const raw = localStorage.getItem(CLOUD_CACHE_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AppDataSnapshot>;
    if (Array.isArray(parsed.lists) && Array.isArray(parsed.tasks)) {
      const snapshot = normalizeSnapshot(parsed);
      if ('aiConfig' in parsed) saveCloudCache(userId, snapshot);
      return snapshot;
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveCloudCache(userId: string, data: AppDataSnapshot): void {
  try {
    localStorage.setItem(CLOUD_CACHE_PREFIX + userId, JSON.stringify(scheduleSnapshot(data)));
  } catch {
    // ignore
  }
}

export function loadTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function saveTheme(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore storage errors
  }
}
