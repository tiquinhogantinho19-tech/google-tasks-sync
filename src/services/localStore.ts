import type { AppDataSnapshot } from '../types';
import { addDaysYMD, getTodayYMD, getTomorrowYMD } from '../utils/date';
import { generateId, nowIso } from '../utils/id';
import { createDefaultTimetableSettings, createStarterCourses } from '../utils/timetable';

const LOCAL_DATA_KEY = 'gts_local_data_v1';
const CLOUD_CACHE_PREFIX = 'gts_cloud_cache_v1_';
const THEME_KEY = 'gts_theme_v1';
const CHANNEL_NAME = 'gts_local_broadcast_v1';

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
        title: '导入本学期学校课表并开启云同步',
        notes: '支持教务网页 HTML、.ics、CSV、文本粘贴或 AI 识图一键导入课表，并自动融合到日历和 AI 提醒里。',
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
        title: '整理本周课程笔记与代码复盘',
        notes: '按模块拆分子任务，完成后打勾即可归档。',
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
        title: '晚上去操场跑步 30 分钟',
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
        title: '查看月历视图规划本周日程与课程',
        notes: '在「日历」页可以同时看到每天的课表和待办任务。',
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
        if (!Array.isArray(parsed.courses) || !parsed.timetableSettings) {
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
    localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(data));
    if (broadcast && typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(CHANNEL_NAME);
      ch.postMessage({ type: 'local_updated', timestamp: Date.now() });
      ch.close();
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
      return normalizeSnapshot(parsed);
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveCloudCache(userId: string, data: AppDataSnapshot): void {
  try {
    localStorage.setItem(CLOUD_CACHE_PREFIX + userId, JSON.stringify(data));
  } catch {
    // ignore
  }
}

export function loadTheme(): 'light' | 'dark' {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function saveTheme(theme: 'light' | 'dark'): void {
  localStorage.setItem(THEME_KEY, theme);
}
