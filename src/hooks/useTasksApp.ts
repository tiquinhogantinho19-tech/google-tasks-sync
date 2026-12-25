import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveView,
  AiBatchCoursesAction,
  AiBatchExamsAction,
  AiConfig,
  AiCreateTaskAction,
  AiNextPlan,
  AiRescheduleCourseAction,
  AppDataSnapshot,
  AuthUserInfo,
  CourseItem,
  PeriodTime,
  RepeatRule,
  SnackbarMessage,
  SortMode,
  Subtask,
  SupabaseConfig,
  SyncState,
  TaskItem,
  TaskList,
  TimetableSettings,
} from '../types';
import {
  loadCloudCache,
  loadLocalData,
  loadTheme,
  normalizeSnapshot,
  saveCloudCache,
  saveLocalData,
  saveTheme,
  subscribeLocalBroadcast,
} from '../services/localStore';
import {
  clearLocalSupabaseConfig,
  getSupabaseClient,
  loadSupabaseConfig,
  saveLocalSupabaseConfig,
} from '../services/supabase';
import {
  deleteCloudCourse,
  deleteCloudCoursesBatch,
  deleteCloudList,
  deleteCloudSubtask,
  deleteCloudTask,
  deleteCloudTasksBatch,
  fetchAllCloudData,
  migrateSnapshotToCloud,
  replaceOrAppendCloudCourses,
  subscribeCloudRealtime,
  upsertCloudCourse,
  upsertCloudList,
  upsertCloudSubtask,
  upsertCloudSubtasksBatch,
  upsertCloudTask,
  upsertCloudTasksBatch,
  upsertCloudTimetableSettings,
  upsertCloudAiConfig,
} from '../services/syncEngine';
import {
  buildLocalNextPlan,
  clearLegacyUnscopedAiConfig,
  createDefaultAiConfig,
  generateAiNextPlan,
  hasAiApiKey,
  loadAiConfig,
  loadCachedAiPlan,
  saveAiConfig,
} from '../services/aiService';
import {
  addDaysYMD,
  formatRelativeDue,
  getNextRepeatDate,
  getTodayYMD,
  isOverdue,
  isTaskActiveOnDate,
} from '../utils/date';
import { generateId, nowIso } from '../utils/id';
import {
  findNextCourseStatus,
  formatWeeksCompact,
  getCoursesForDateSorted,
  normalizeToMondayYMD,
  pickCourseColor,
  removeWeeksFromCourse,
} from '../utils/timetable';
import { findExistingDuplicateCourse } from '../utils/courseDedupe';
import { computeRescheduleCourseMutation } from '../utils/aiActions';
import { examsToTaskInputs } from '../utils/examParser';
import { collegeEntriesToCourseItems } from '../utils/collegeScheduleParser';
import {
  collectAvailableTags,
  loadSavedCustomTags,
  normalizeTagsList,
  removeSavedCustomTag,
  saveCustomTag,
} from '../utils/tags';

export interface NewTaskInput {
  title: string;
  notes?: string;
  listId?: string;
  startDate?: string | null;
  startTime?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  tags?: string[];
  repeatRule?: RepeatRule;
  isStarred?: boolean;
}

export interface CourseInput {
  name: string;
  teacher: string;
  location: string;
  dayOfWeek: number;
  startPeriod: number;
  endPeriod: number;
  startTime?: string;
  endTime?: string;
  startWeek: number;
  endWeek: number;
  weekType: 'all' | 'odd' | 'even';
  weeks?: number[];
  color?: string;
  notes?: string;
}

const SORT_MODES_STORAGE_KEY = 'gts_sort_modes_v2';
const DEFAULT_SORT_MODE: SortMode = 'due_date';

function isValidSortMode(value: unknown): value is SortMode {
  return value === 'manual' || value === 'due_date' || value === 'starred' || value === 'created_at';
}

function loadSavedSortModes(): Record<string, SortMode> {
  try {
    const raw = localStorage.getItem(SORT_MODES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, SortMode> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (isValidSortMode(val)) {
        result[key] = val;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function saveSortModes(map: Record<string, SortMode>): void {
  try {
    localStorage.setItem(SORT_MODES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function getSortViewKey(activeView: ActiveView, searchQuery: string): string {
  if (searchQuery.trim()) return 'search';
  return activeView.kind === 'list' ? `list:${activeView.id}` : `smart:${activeView.id}`;
}

export function useTasksApp() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme());
  const [supabaseConfig, setSupabaseConfig] = useState<SupabaseConfig | null>(() => loadSupabaseConfig());
  const [user, setUser] = useState<AuthUserInfo | null>(null);
  const [data, setData] = useState<AppDataSnapshot>(() => loadLocalData());
  const [syncState, setSyncState] = useState<SyncState>(() => (loadSupabaseConfig() ? 'disconnected' : 'local'));
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>({ kind: 'smart', id: 'today' });
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortModesByView, setSortModesByView] = useState<Record<string, SortMode>>(() =>
    loadSavedSortModes(),
  );
  const currentSortViewKey = useMemo(
    () => getSortViewKey(activeView, searchQuery),
    [activeView, searchQuery],
  );
  const sortMode: SortMode = sortModesByView[currentSortViewKey] ?? DEFAULT_SORT_MODE;
  const setSortMode = useCallback(
    (next: SortMode) => {
      setSortModesByView((prev) => {
        const updated = { ...prev, [currentSortViewKey]: next };
        saveSortModes(updated);
        return updated;
      });
    },
    [currentSortViewKey],
  );
  const [customTags, setCustomTags] = useState<string[]>(() => loadSavedCustomTags());
  const [snackbar, setSnackbar] = useState<SnackbarMessage | null>(null);
  const [minuteTick, setMinuteTick] = useState(() => Math.floor(Date.now() / 60000));

  // AI Assistant state
  const [aiConfig, setAiConfig] = useState<AiConfig>(() => loadAiConfig(null));
  const aiConfigRef = useRef<AiConfig>(aiConfig);
  aiConfigRef.current = aiConfig;
  const [aiPlan, setAiPlan] = useState<AiNextPlan>(() => {
    const cached = loadCachedAiPlan();
    return cached || buildLocalNextPlan(loadLocalData());
  });
  const [aiPlanLoading, setAiPlanLoading] = useState(false);
  const [aiPlanError, setAiPlanError] = useState<string | null>(null);

  const snackbarTimerRef = useRef<number | undefined>(undefined);
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const dataRef = useRef(data);
  dataRef.current = data;

  const client = useMemo(() => getSupabaseClient(supabaseConfig), [supabaseConfig]);
  const isCloudActive = Boolean(client && user);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    saveTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const showSnackbar = useCallback(
    (text: string, actionLabel?: string, onAction?: () => void) => {
      window.clearTimeout(snackbarTimerRef.current);
      setSnackbar({ id: generateId(), text, actionLabel, onAction });
      snackbarTimerRef.current = window.setTimeout(() => {
        setSnackbar(null);
      }, 4800);
    },
    [],
  );

  const dismissSnackbar = useCallback(() => {
    window.clearTimeout(snackbarTimerRef.current);
    setSnackbar(null);
  }, []);

  // Keep time-sensitive badges (remaining today's courses, overdue status, local next-plan) live every minute
  useEffect(() => {
    const syncTick = () => setMinuteTick(Math.floor(Date.now() / 60000));
    const timer = window.setInterval(syncTick, 30 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') syncTick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Keep local next-plan fresh whenever data or clock minute changes (if current plan is local)
  useEffect(() => {
    if (aiPlan.source === 'local' || !hasAiApiKey(aiConfig)) {
      setAiPlan(buildLocalNextPlan(data));
    }
  }, [data, aiConfig, minuteTick]);

  // Optional auto-analyze on open if user configured AI key & turned on autoAnalyzeOnOpen
  const hasAutoAnalyzedRef = useRef(false);
  useEffect(() => {
    if (!hasAiApiKey(aiConfig) || !aiConfig.autoAnalyzeOnOpen || hasAutoAnalyzedRef.current) return;
    const ageMs = Date.now() - new Date(aiPlan.generatedAt).getTime();
    if (aiPlan.source === 'ai' && ageMs < 15 * 60 * 1000) return;

    hasAutoAnalyzedRef.current = true;
    setAiPlanLoading(true);
    setAiPlanError(null);
    generateAiNextPlan(aiConfig, dataRef.current)
      .then((plan) => setAiPlan(plan))
      .catch((err) => setAiPlanError(err instanceof Error ? err.message : 'AI 分析失败'))
      .finally(() => setAiPlanLoading(false));
  }, [aiConfig]);

  // Optional browser notifications for upcoming courses (15m before) & timed tasks (10m before)
  useEffect(() => {
    if (!aiConfig.browserNotifyEnabled || typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;

    const checkReminders = () => {
      const now = new Date();
      const todayYmd = getTodayYMD();
      const nowMins = now.getHours() * 60 + now.getMinutes();

      const nextCourse = findNextCourseStatus(
        dataRef.current.courses,
        dataRef.current.timetableSettings,
        now,
      );
      if (
        nextCourse.next &&
        nextCourse.daysUntilNext === 0 &&
        nextCourse.minutesUntilNext !== null &&
        nextCourse.minutesUntilNext > 0 &&
        nextCourse.minutesUntilNext <= 15
      ) {
        const key = `course:${nextCourse.next.course.id}:${todayYmd}:${nextCourse.next.startTime}`;
        if (!notifiedKeysRef.current.has(key)) {
          notifiedKeysRef.current.add(key);
          new Notification(`即将上课：${nextCourse.next.course.name}`, {
            body: `${nextCourse.next.startTime} · 教室：${nextCourse.next.course.location || '未填写'}（还有 ${nextCourse.minutesUntilNext} 分钟）`,
            icon: `${import.meta.env.BASE_URL}icon-192.png`,
          });
        }
      }

      for (const t of dataRef.current.tasks) {
        if (t.isCompleted || t.dueDate !== todayYmd || !t.dueTime) continue;
        const [h, m] = t.dueTime.split(':').map(Number);
        const diff = (h || 0) * 60 + (m || 0) - nowMins;
        if (diff > 0 && diff <= 10) {
          const key = `task:${t.id}:${todayYmd}:${t.dueTime}`;
          if (!notifiedKeysRef.current.has(key)) {
            notifiedKeysRef.current.add(key);
            new Notification(`日程提醒：${t.title}`, {
              body: `截止时间 ${t.dueTime}（还有 ${diff} 分钟）`,
              icon: `${import.meta.env.BASE_URL}icon-192.png`,
            });
          }
        }
      }
    };

    checkReminders();
    const timer = window.setInterval(checkReminders, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [aiConfig.browserNotifyEnabled]);

  const updateAiConfig = useCallback(
    (next: AiConfig) => {
      const uid = user?.id || null;
      setAiConfig(next);
      aiConfigRef.current = next;
      saveAiConfig(next, uid);
      if (client && user) {
        upsertCloudAiConfig(client, user.id, dataRef.current.timetableSettings, next)
          .then(() => {
            showSnackbar('AI 配置已保存并同步到你的云端账号');
          })
          .catch(() => {
            // Keep local per-account save working even if offline
          });
      }
    },
    [client, user, showSnackbar],
  );

  const refreshAiNextPlan = useCallback(async () => {
    setAiPlanLoading(true);
    setAiPlanError(null);
    try {
      const plan = await generateAiNextPlan(aiConfig, dataRef.current);
      setAiPlan(plan);
      if (plan.source === 'ai') {
        showSnackbar('AI 已结合最新课表与待办更新建议');
      } else {
        showSnackbar('已按当前课表与待办刷新本地建议');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 分析失败';
      setAiPlanError(msg);
      showSnackbar(msg);
    } finally {
      setAiPlanLoading(false);
    }
  }, [aiConfig, showSnackbar]);

  // Auth listener when Supabase client is configured
  useEffect(() => {
    if (!client) {
      setUser(null);
      setSyncState('local');
      setSyncError(null);
      setData(loadLocalData());
      return;
    }

    let cancelled = false;
    setSyncState('connecting');

    client.auth.getSession().then(({ data: sessionData, error }) => {
      if (cancelled) return;
      if (error) {
        setSyncState('error');
        setSyncError(error.message);
        return;
      }
      const u = sessionData.session?.user;
      if (u) {
        clearLegacyUnscopedAiConfig();
        setUser({ id: u.id, email: u.email || '已登录用户' });
        const userAi = loadAiConfig(u.id);
        setAiConfig(userAi);
        aiConfigRef.current = userAi;
      } else {
        setUser(null);
        const localAi = loadAiConfig(null);
        setAiConfig(localAi);
        aiConfigRef.current = localAi;
        setSyncState('disconnected');
      }
    });

    const { data: authSub } = client.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return;
      const u = session?.user;
      if (u) {
        clearLegacyUnscopedAiConfig();
        setUser({ id: u.id, email: u.email || '已登录用户' });
        const userAi = loadAiConfig(u.id);
        setAiConfig(userAi);
        aiConfigRef.current = userAi;
      } else {
        setUser(null);
        const localAi = loadAiConfig(null);
        setAiConfig(localAi);
        aiConfigRef.current = localAi;
        setSyncState('disconnected');
        setData(loadLocalData());
      }
    });

    return () => {
      cancelled = true;
      authSub.subscription.unsubscribe();
    };
  }, [client]);

  const refreshCloudData = useCallback(
    async (silent = false) => {
      if (!client || !user) return;
      if (!navigator.onLine) {
        setSyncState('offline');
        return;
      }
      if (!silent) setSyncState('syncing');
      try {
        const remote = await fetchAllCloudData(client, user.id);
        setData(remote);
        saveCloudCache(user.id, remote);

        // Strictly sync THIS account's own AI config from Supabase (never copy another account's local key!)
        const remoteAi = remote.aiConfig;
        const nextAi: AiConfig =
          remoteAi && typeof remoteAi === 'object'
            ? {
                ...createDefaultAiConfig(),
                ...remoteAi,
              }
            : createDefaultAiConfig();
        const curAi = aiConfigRef.current;
        const changed =
          nextAi.providerId !== curAi.providerId ||
          nextAi.baseUrl !== curAi.baseUrl ||
          nextAi.apiKey !== curAi.apiKey ||
          nextAi.model !== curAi.model ||
          nextAi.autoAnalyzeOnOpen !== curAi.autoAnalyzeOnOpen ||
          nextAi.browserNotifyEnabled !== curAi.browserNotifyEnabled;
        if (changed) {
          setAiConfig(nextAi);
          aiConfigRef.current = nextAi;
        }
        saveAiConfig(nextAi, user.id);

        setLastSyncedAt(new Date());
        setSyncState('synced');
        setSyncError(null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '云端拉取失败';
        setSyncState(navigator.onLine ? 'error' : 'offline');
        setSyncError(msg);
      }
    },
    [client, user],
  );

  useEffect(() => {
    if (!client || !user) return;

    const cached = loadCloudCache(user.id);
    if (cached) {
      setData(cached);
    }

    refreshCloudData(false);

    const unsubscribeRealtime = subscribeCloudRealtime(
      client,
      user.id,
      () => {
        refreshCloudData(true);
      },
      (status) => {
        if (status === 'SUBSCRIBED') {
          setSyncState('synced');
        }
      },
    );

    const handleOnline = () => refreshCloudData(true);
    const handleOffline = () => setSyncState('offline');
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshCloudData(true);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      unsubscribeRealtime();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [client, user, refreshCloudData]);

  useEffect(() => {
    if (isCloudActive) return;
    return subscribeLocalBroadcast(() => {
      setData(loadLocalData());
    });
  }, [isCloudActive]);

  const commitAndSync = useCallback(
    (updater: (prev: AppDataSnapshot) => AppDataSnapshot, cloudTask?: () => Promise<void>) => {
      setData((prev) => {
        const next = updater(prev);
        if (isCloudActive && user) {
          saveCloudCache(user.id, next);
        } else {
          saveLocalData(next, true);
        }
        return next;
      });

      if (isCloudActive && cloudTask) {
        setSyncState('syncing');
        cloudTask()
          .then(() => {
            setLastSyncedAt(new Date());
            setSyncState('synced');
            setSyncError(null);
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : '同步失败';
            setSyncState(navigator.onLine ? 'error' : 'offline');
            setSyncError(msg);
          });
      }
    },
    [isCloudActive, user],
  );

  const defaultListId = useMemo(() => {
    const def = data.lists.find((l) => l.isDefault) || data.lists[0];
    return def?.id || '';
  }, [data.lists]);

  // =========================================================================
  // Task CRUD
  // =========================================================================
  const addTask = useCallback(
    (input: NewTaskInput): TaskItem | null => {
      const title = input.title.trim();
      if (!title) return null;

      const targetListId =
        input.listId && dataRef.current.lists.some((l) => l.id === input.listId)
          ? input.listId
          : defaultListId;

      if (!targetListId) return null;

      const minOrder = dataRef.current.tasks.reduce((min, t) => Math.min(min, t.sortOrder), 0);
      const now = nowIso();
      const newTask: TaskItem = {
        id: generateId(),
        listId: targetListId,
        title,
        notes: (input.notes || '').trim(),
        startDate: input.startDate ?? null,
        startTime: input.startDate ? input.startTime ?? null : null,
        dueDate: input.dueDate ?? null,
        dueTime: input.dueDate ? input.dueTime ?? null : null,
        tags: normalizeTagsList(input.tags),
        repeatRule: input.repeatRule ?? 'none',
        isStarred: Boolean(input.isStarred),
        isCompleted: false,
        completedAt: null,
        sortOrder: minOrder - 1,
        createdAt: now,
        updatedAt: now,
      };

      commitAndSync(
        (prev) => ({ ...prev, tasks: [newTask, ...prev.tasks] }),
        client && user ? () => upsertCloudTask(client, user.id, newTask) : undefined,
      );

      return newTask;
    },
    [commitAndSync, client, user, defaultListId],
  );

  const importExamTasksBatch = useCallback(
    (
      inputs: NewTaskInput[],
      options: { createExamListIfMissing: boolean; targetListId: string },
    ) => {
      if (inputs.length === 0) return;
      const now = nowIso();

      let createdList: TaskList | null = null;
      let resolvedListId = options.targetListId;

      if (options.createExamListIfMissing) {
        const existing = dataRef.current.lists.find((l) => /考试/.test(l.name));
        if (existing) {
          resolvedListId = existing.id;
        } else {
          createdList = {
            id: generateId(),
            name: '考试安排',
            color: '#D93025',
            sortOrder: dataRef.current.lists.length,
            isDefault: false,
            createdAt: now,
            updatedAt: now,
          };
          resolvedListId = createdList.id;
        }
      } else if (!dataRef.current.lists.some((l) => l.id === resolvedListId)) {
        resolvedListId = defaultListId;
      }

      const minOrder = dataRef.current.tasks.reduce((min, t) => Math.min(min, t.sortOrder), 0);
      const newTasks: TaskItem[] = inputs
        .filter((i) => i.title.trim())
        .map((input, idx) => ({
          id: generateId(),
          listId: resolvedListId,
          title: input.title.trim(),
          notes: (input.notes || '').trim(),
          startDate: input.startDate ?? null,
          startTime: input.startDate ? input.startTime ?? null : null,
          dueDate: input.dueDate ?? null,
          dueTime: input.dueDate ? input.dueTime ?? null : null,
          tags: normalizeTagsList(input.tags),
          repeatRule: input.repeatRule ?? 'none',
          isStarred: Boolean(input.isStarred),
          isCompleted: false,
          completedAt: null,
          sortOrder: minOrder - inputs.length + idx,
          createdAt: now,
          updatedAt: now,
        }));

      if (newTasks.length === 0) return;

      commitAndSync(
        (prev) => ({
          ...prev,
          lists: createdList ? [...prev.lists, createdList] : prev.lists,
          tasks: [...newTasks, ...prev.tasks],
        }),
        client && user
          ? async () => {
              if (createdList) await upsertCloudList(client, user.id, createdList);
              await upsertCloudTasksBatch(client, user.id, newTasks);
            }
          : undefined,
      );

      setActiveView({ kind: 'list', id: resolvedListId });
      showSnackbar(`已一键导入 ${newTasks.length} 条考试/复习日程`);
    },
    [commitAndSync, client, user, defaultListId, showSnackbar],
  );

  const updateTask = useCallback(
    (taskId: string, patch: Partial<Omit<TaskItem, 'id' | 'createdAt'>>) => {
      const existing = dataRef.current.tasks.find((t) => t.id === taskId);
      if (!existing) return;
      const updated: TaskItem = {
        ...existing,
        ...patch,
        tags: patch.tags !== undefined ? normalizeTagsList(patch.tags) : existing.tags ?? [],
        startTime:
          patch.startDate === null
            ? null
            : patch.startTime !== undefined
              ? patch.startTime
              : existing.startTime ?? null,
        dueTime: patch.dueDate === null ? null : patch.dueTime !== undefined ? patch.dueTime : existing.dueTime,
        updatedAt: nowIso(),
      };
      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: prev.tasks.map((t) => (t.id === taskId ? updated : t)),
        }),
        client && user ? () => upsertCloudTask(client, user.id, updated) : undefined,
      );
    },
    [commitAndSync, client, user],
  );

  const toggleTaskComplete = useCallback(
    (taskId: string) => {
      const existing = dataRef.current.tasks.find((t) => t.id === taskId);
      if (!existing) return;

      const willComplete = !existing.isCompleted;
      const now = nowIso();
      const updatedTask: TaskItem = {
        ...existing,
        isCompleted: willComplete,
        completedAt: willComplete ? now : null,
        updatedAt: now,
      };

      let nextRecurringTask: TaskItem | null = null;
      if (willComplete && existing.repeatRule !== 'none') {
        const nextDate = getNextRepeatDate(existing.dueDate, existing.repeatRule);
        if (nextDate) {
          nextRecurringTask = {
            ...existing,
            id: generateId(),
            dueDate: nextDate,
            isCompleted: false,
            completedAt: null,
            createdAt: now,
            updatedAt: now,
          };
        }
      }

      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: nextRecurringTask
            ? [nextRecurringTask, ...prev.tasks.map((t) => (t.id === taskId ? updatedTask : t))]
            : prev.tasks.map((t) => (t.id === taskId ? updatedTask : t)),
        }),
        client && user
          ? async () => {
              await upsertCloudTask(client, user.id, updatedTask);
              if (nextRecurringTask) {
                await upsertCloudTask(client, user.id, nextRecurringTask);
              }
            }
          : undefined,
      );

      if (willComplete) {
        const undoPrev = existing;
        const createdNextId = nextRecurringTask?.id;
        const msg = nextRecurringTask
          ? `已完成，已自动安排下次日程（${formatRelativeDue(nextRecurringTask.dueDate, nextRecurringTask.dueTime)}）`
          : `已完成「${existing.title}」`;

        showSnackbar(msg, '撤销', () => {
          commitAndSync(
            (prev) => ({
              ...prev,
              tasks: prev.tasks
                .filter((t) => t.id !== createdNextId)
                .map((t) => (t.id === taskId ? { ...undoPrev, updatedAt: nowIso() } : t)),
            }),
            client && user
              ? async () => {
                  await upsertCloudTask(client, user.id, { ...undoPrev, updatedAt: nowIso() });
                  if (createdNextId) await deleteCloudTask(client, user.id, createdNextId);
                }
              : undefined,
          );
        });
      }
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const toggleTaskStar = useCallback(
    (taskId: string) => {
      const existing = dataRef.current.tasks.find((t) => t.id === taskId);
      if (!existing) return;
      updateTask(taskId, { isStarred: !existing.isStarred });
    },
    [updateTask],
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      const existing = dataRef.current.tasks.find((t) => t.id === taskId);
      if (!existing) return;
      const relatedSubtasks = dataRef.current.subtasks.filter((s) => s.taskId === taskId);

      if (selectedTaskId === taskId) {
        setSelectedTaskId(null);
      }

      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: prev.tasks.filter((t) => t.id !== taskId),
          subtasks: prev.subtasks.filter((s) => s.taskId !== taskId),
        }),
        client && user ? () => deleteCloudTask(client, user.id, taskId) : undefined,
      );

      showSnackbar(`已删除「${existing.title}」`, '撤销', () => {
        commitAndSync(
          (prev) => ({
            ...prev,
            tasks: [existing, ...prev.tasks],
            subtasks: [...prev.subtasks, ...relatedSubtasks],
          }),
          client && user
            ? async () => {
                await upsertCloudTask(client, user.id, existing);
                if (relatedSubtasks.length > 0) {
                  await upsertCloudSubtasksBatch(client, user.id, relatedSubtasks);
                }
              }
            : undefined,
        );
      });
    },
    [commitAndSync, client, user, selectedTaskId, showSnackbar],
  );

  const reorderTasks = useCallback(
    (draggedId: string, targetId: string) => {
      if (draggedId === targetId) return;
      const ordered = [...dataRef.current.tasks].sort((a, b) => a.sortOrder - b.sortOrder);
      const fromIndex = ordered.findIndex((t) => t.id === draggedId);
      const toIndex = ordered.findIndex((t) => t.id === targetId);
      if (fromIndex === -1 || toIndex === -1) return;

      const [moved] = ordered.splice(fromIndex, 1);
      ordered.splice(toIndex, 0, moved);

      const now = nowIso();
      const updated = ordered.map((t, idx) =>
        t.sortOrder !== idx ? { ...t, sortOrder: idx, updatedAt: now } : t,
      );
      const changed = updated.filter((t, idx) => t !== ordered[idx]);

      commitAndSync(
        (prev) => ({ ...prev, tasks: updated }),
        client && user ? () => upsertCloudTasksBatch(client, user.id, changed) : undefined,
      );
    },
    [commitAndSync, client, user],
  );

  const rescheduleOverdueToToday = useCallback(() => {
    const today = getTodayYMD();
    const now = nowIso();
    const overdue = dataRef.current.tasks.filter(
      (t) => !t.isCompleted && isOverdue(t.dueDate, t.dueTime),
    );
    if (overdue.length === 0) return;

    const updatedTasks = overdue.map((t) => ({
      ...t,
      dueDate: today,
      dueTime: t.dueDate && t.dueDate < today ? t.dueTime : null,
      updatedAt: now,
    }));
    const updatedMap = new Map(updatedTasks.map((t) => [t.id, t]));

    commitAndSync(
      (prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => updatedMap.get(t.id) || t),
      }),
      client && user ? () => upsertCloudTasksBatch(client, user.id, updatedTasks) : undefined,
    );

    showSnackbar(`已将 ${overdue.length} 项逾期日程顺延至今天`);
  }, [commitAndSync, client, user, showSnackbar]);

  const clearCompletedTasks = useCallback(
    (taskIds: string[]) => {
      if (taskIds.length === 0) return;
      const idSet = new Set(taskIds);
      if (selectedTaskId && idSet.has(selectedTaskId)) {
        setSelectedTaskId(null);
      }
      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: prev.tasks.filter((t) => !idSet.has(t.id)),
          subtasks: prev.subtasks.filter((s) => !idSet.has(s.taskId)),
        }),
        client && user ? () => deleteCloudTasksBatch(client, user.id, taskIds) : undefined,
      );
      showSnackbar(`已清理 ${taskIds.length} 项已完成任务`);
    },
    [commitAndSync, client, user, selectedTaskId, showSnackbar],
  );

  // =========================================================================
  // Subtask CRUD
  // =========================================================================
  const addSubtask = useCallback(
    (taskId: string, title: string) => {
      const cleaned = title.trim();
      if (!cleaned) return;
      const existingCount = dataRef.current.subtasks.filter((s) => s.taskId === taskId).length;
      const now = nowIso();
      const sub: Subtask = {
        id: generateId(),
        taskId,
        title: cleaned,
        isCompleted: false,
        sortOrder: existingCount,
        createdAt: now,
        updatedAt: now,
      };
      commitAndSync(
        (prev) => ({ ...prev, subtasks: [...prev.subtasks, sub] }),
        client && user ? () => upsertCloudSubtask(client, user.id, sub) : undefined,
      );
    },
    [commitAndSync, client, user],
  );

  const updateSubtask = useCallback(
    (subtaskId: string, patch: Partial<Pick<Subtask, 'title' | 'isCompleted'>>) => {
      const existing = dataRef.current.subtasks.find((s) => s.id === subtaskId);
      if (!existing) return;
      const updated: Subtask = { ...existing, ...patch, updatedAt: nowIso() };
      commitAndSync(
        (prev) => ({
          ...prev,
          subtasks: prev.subtasks.map((s) => (s.id === subtaskId ? updated : s)),
        }),
        client && user ? () => upsertCloudSubtask(client, user.id, updated) : undefined,
      );
    },
    [commitAndSync, client, user],
  );

  const deleteSubtask = useCallback(
    (subtaskId: string) => {
      commitAndSync(
        (prev) => ({
          ...prev,
          subtasks: prev.subtasks.filter((s) => s.id !== subtaskId),
        }),
        client && user ? () => deleteCloudSubtask(client, user.id, subtaskId) : undefined,
      );
    },
    [commitAndSync, client, user],
  );

  // =========================================================================
  // List CRUD
  // =========================================================================
  const addList = useCallback(
    (name: string, color: string): TaskList | null => {
      const cleaned = name.trim();
      if (!cleaned) return null;
      const now = nowIso();
      const newList: TaskList = {
        id: generateId(),
        name: cleaned,
        color,
        sortOrder: dataRef.current.lists.length,
        isDefault: false,
        createdAt: now,
        updatedAt: now,
      };
      commitAndSync(
        (prev) => ({ ...prev, lists: [...prev.lists, newList] }),
        client && user ? () => upsertCloudList(client, user.id, newList) : undefined,
      );
      setActiveView({ kind: 'list', id: newList.id });
      showSnackbar(`已创建列表「${cleaned}」`);
      return newList;
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const updateList = useCallback(
    (listId: string, patch: { name?: string; color?: string }) => {
      const existing = dataRef.current.lists.find((l) => l.id === listId);
      if (!existing) return;
      const updated: TaskList = {
        ...existing,
        name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
        color: patch.color ?? existing.color,
        updatedAt: nowIso(),
      };
      commitAndSync(
        (prev) => ({
          ...prev,
          lists: prev.lists.map((l) => (l.id === listId ? updated : l)),
        }),
        client && user ? () => upsertCloudList(client, user.id, updated) : undefined,
      );
    },
    [commitAndSync, client, user],
  );

  const deleteList = useCallback(
    (listId: string) => {
      if (dataRef.current.lists.length <= 1) {
        showSnackbar('至少需要保留一个任务列表');
        return;
      }
      const target = dataRef.current.lists.find((l) => l.id === listId);
      if (!target) return;

      const removedTaskIds = new Set(
        dataRef.current.tasks.filter((t) => t.listId === listId).map((t) => t.id),
      );
      if (selectedTaskId && removedTaskIds.has(selectedTaskId)) {
        setSelectedTaskId(null);
      }
      if (activeView.kind === 'list' && activeView.id === listId) {
        setActiveView({ kind: 'smart', id: 'today' });
      }
      setSortModesByView((prev) => {
        const key = `list:${listId}`;
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        saveSortModes(next);
        return next;
      });

      commitAndSync(
        (prev) => ({
          ...prev,
          lists: prev.lists.filter((l) => l.id !== listId),
          tasks: prev.tasks.filter((t) => t.listId !== listId),
          subtasks: prev.subtasks.filter((s) => !removedTaskIds.has(s.taskId)),
        }),
        client && user ? () => deleteCloudList(client, user.id, listId) : undefined,
      );

      showSnackbar(`已删除列表「${target.name}」`);
    },
    [commitAndSync, client, user, activeView, selectedTaskId, showSnackbar],
  );

  // =========================================================================
  // Timetable / Course CRUD
  // =========================================================================
  const addCourse = useCallback(
    (input: CourseInput): CourseItem | null => {
      const name = input.name.trim();
      if (!name) return null;
      const now = nowIso();
      const course: CourseItem = {
        id: generateId(),
        name,
        teacher: input.teacher.trim(),
        location: input.location.trim(),
        dayOfWeek: input.dayOfWeek,
        startPeriod: input.startPeriod,
        endPeriod: Math.max(input.startPeriod, input.endPeriod),
        startTime: input.startTime,
        endTime: input.endTime,
        startWeek: input.startWeek,
        endWeek: Math.max(input.startWeek, input.endWeek),
        weekType: input.weekType,
        weeks: input.weeks && input.weeks.length > 0 ? input.weeks : undefined,
        color: input.color || pickCourseColor(name),
        notes: (input.notes || '').trim(),
        createdAt: now,
        updatedAt: now,
      };

      commitAndSync(
        (prev) => ({ ...prev, courses: [...prev.courses, course] }),
        client && user ? () => upsertCloudCourse(client, user.id, course) : undefined,
      );
      showSnackbar(`已添加课程《${name}》`);
      return course;
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const updateCourse = useCallback(
    (courseId: string, patch: Partial<Omit<CourseItem, 'id' | 'createdAt'>>) => {
      const existing = dataRef.current.courses.find((c) => c.id === courseId);
      if (!existing) return;
      const updated: CourseItem = { ...existing, ...patch, updatedAt: nowIso() };
      commitAndSync(
        (prev) => ({
          ...prev,
          courses: prev.courses.map((c) => (c.id === courseId ? updated : c)),
        }),
        client && user ? () => upsertCloudCourse(client, user.id, updated) : undefined,
      );
      showSnackbar(`已更新课程《${updated.name}》`);
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const deleteCourse = useCallback(
    (courseId: string) => {
      const existing = dataRef.current.courses.find((c) => c.id === courseId);
      if (!existing) return;
      commitAndSync(
        (prev) => ({
          ...prev,
          courses: prev.courses.filter((c) => c.id !== courseId),
        }),
        client && user ? () => deleteCloudCourse(client, user.id, courseId) : undefined,
      );
      showSnackbar(`已删除课程《${existing.name}》`, '撤销', () => {
        commitAndSync(
          (prev) => ({ ...prev, courses: [...prev.courses, existing] }),
          client && user ? () => upsertCloudCourse(client, user.id, existing) : undefined,
        );
      });
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const removeCourseWeeks = useCallback(
    (courseId: string, weeksToRemove: number[]) => {
      const existing = dataRef.current.courses.find((c) => c.id === courseId);
      if (!existing || weeksToRemove.length === 0) return;

      const trimmed = removeWeeksFromCourse(existing, weeksToRemove);
      if (!trimmed) {
        deleteCourse(courseId);
        return;
      }

      const updated: CourseItem = {
        ...existing,
        ...trimmed,
        updatedAt: nowIso(),
      };

      commitAndSync(
        (prev) => ({
          ...prev,
          courses: prev.courses.map((c) => (c.id === courseId ? updated : c)),
        }),
        client && user ? () => upsertCloudCourse(client, user.id, updated) : undefined,
      );

      showSnackbar(
        `已从《${existing.name}》移除 ${formatWeeksCompact(weeksToRemove)}（其余周次保留）`,
        '撤销',
        () => {
          commitAndSync(
            (prev) => ({
              ...prev,
              courses: prev.courses.map((c) => (c.id === courseId ? existing : c)),
            }),
            client && user ? () => upsertCloudCourse(client, user.id, existing) : undefined,
          );
        },
      );
    },
    [commitAndSync, client, user, deleteCourse, showSnackbar],
  );

  const applyCourseDedupePlan = useCallback(
    (plan: { deleteIds: string[]; trimCourses: Array<{ id: string; weeksToRemove: number[] }> }) => {
      const deleteSet = new Set(plan.deleteIds);
      const trimMap = new Map<string, number[]>();
      for (const item of plan.trimCourses) {
        if (deleteSet.has(item.id) || item.weeksToRemove.length === 0) continue;
        trimMap.set(item.id, item.weeksToRemove);
      }

      const removedOriginals: CourseItem[] = [];
      const trimmedOriginals: CourseItem[] = [];
      const trimmedUpdated: CourseItem[] = [];
      const now = nowIso();

      for (const c of dataRef.current.courses) {
        if (deleteSet.has(c.id)) {
          removedOriginals.push(c);
          continue;
        }
        const weeksToRm = trimMap.get(c.id);
        if (weeksToRm) {
          const nextWeeks = removeWeeksFromCourse(c, weeksToRm);
          if (!nextWeeks) {
            deleteSet.add(c.id);
            removedOriginals.push(c);
          } else {
            trimmedOriginals.push(c);
            trimmedUpdated.push({ ...c, ...nextWeeks, updatedAt: now });
          }
        }
      }

      if (removedOriginals.length === 0 && trimmedUpdated.length === 0) return;

      const updatedById = new Map(trimmedUpdated.map((c) => [c.id, c]));
      const finalDeleteIds = removedOriginals.map((c) => c.id);

      commitAndSync(
        (prev) => ({
          ...prev,
          courses: prev.courses
            .filter((c) => !deleteSet.has(c.id))
            .map((c) => updatedById.get(c.id) || c),
        }),
        client && user
          ? async () => {
              if (finalDeleteIds.length > 0) {
                await deleteCloudCoursesBatch(client, user.id, finalDeleteIds);
              }
              if (trimmedUpdated.length > 0) {
                await replaceOrAppendCloudCourses(client, user.id, trimmedUpdated, false);
              }
            }
          : undefined,
      );

      const parts: string[] = [];
      if (removedOriginals.length > 0) parts.push(`删除 ${removedOriginals.length} 条重复课`);
      if (trimmedUpdated.length > 0) parts.push(`移出 ${trimmedUpdated.length} 门课的冲突周`);

      const origById = new Map(trimmedOriginals.map((c) => [c.id, c]));
      showSnackbar(`已完成清理：${parts.join('，')}`, '撤销', () => {
        commitAndSync(
          (prev) => ({
            ...prev,
            courses: [
              ...prev.courses.map((c) => origById.get(c.id) || c),
              ...removedOriginals,
            ],
          }),
          client && user
            ? () =>
                replaceOrAppendCloudCourses(
                  client,
                  user.id,
                  [...removedOriginals, ...trimmedOriginals],
                  false,
                )
            : undefined,
        );
      });
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const deleteCoursesBatch = useCallback(
    (courseIds: string[]) => {
      if (courseIds.length === 0) return;
      const idSet = new Set(courseIds);
      const removed = dataRef.current.courses.filter((c) => idSet.has(c.id));
      if (removed.length === 0) return;

      commitAndSync(
        (prev) => ({
          ...prev,
          courses: prev.courses.filter((c) => !idSet.has(c.id)),
        }),
        client && user
          ? () =>
              deleteCloudCoursesBatch(
                client,
                user.id,
                removed.map((c) => c.id),
              )
          : undefined,
      );

      showSnackbar(`已清理 ${removed.length} 条重复课程`, '撤销', () => {
        commitAndSync(
          (prev) => ({ ...prev, courses: [...prev.courses, ...removed] }),
          client && user
            ? () => replaceOrAppendCloudCourses(client, user.id, removed, false)
            : undefined,
        );
      });
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const importCoursesBatch = useCallback(
    (newCourses: CourseItem[], replaceAll: boolean, detectedPeriods?: PeriodTime[]) => {
      if (newCourses.length === 0) return;
      const nextSettings: TimetableSettings | null =
        detectedPeriods && detectedPeriods.length > 0
          ? { ...dataRef.current.timetableSettings, periods: detectedPeriods }
          : null;

      let coursesToWrite = newCourses;
      let skippedCount = 0;

      if (!replaceAll) {
        const pool = [...dataRef.current.courses];
        const filtered: CourseItem[] = [];
        for (const c of newCourses) {
          const dup = findExistingDuplicateCourse(c, pool);
          if (dup) {
            skippedCount += 1;
          } else {
            pool.push(c);
            filtered.push(c);
          }
        }
        coursesToWrite = filtered;
        if (coursesToWrite.length === 0 && !nextSettings) {
          showSnackbar(`所选 ${newCourses.length} 条课程均已在课表中，无需重复添加`);
          return;
        }
      }

      commitAndSync(
        (prev) => ({
          ...prev,
          courses: replaceAll ? coursesToWrite : [...prev.courses, ...coursesToWrite],
          timetableSettings: nextSettings || prev.timetableSettings,
        }),
        client && user
          ? async () => {
              if (coursesToWrite.length > 0 || replaceAll) {
                await replaceOrAppendCloudCourses(client, user.id, coursesToWrite, replaceAll);
              }
              if (nextSettings) {
                await upsertCloudTimetableSettings(client, user.id, nextSettings);
              }
            }
          : undefined,
      );

      const periodNote = nextSettings ? `，并同步调整为 ${nextSettings.periods.length} 节动态作息` : '';
      const skipNote = skippedCount > 0 ? `（自动跳过 ${skippedCount} 条已存在重复项）` : '';
      showSnackbar(
        replaceAll
          ? `已替换为导入的 ${coursesToWrite.length} 门课程${periodNote}`
          : `已追加导入 ${coursesToWrite.length} 门课程${skipNote}${periodNote}`,
      );
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const applyAiRescheduleAction = useCallback(
    (action: AiRescheduleCourseAction): boolean => {
      const prevCourses = dataRef.current.courses;
      const plan = computeRescheduleCourseMutation(
        action,
        prevCourses,
        dataRef.current.timetableSettings,
      );
      if (!plan) {
        showSnackbar('未能定位到要调整的原课程，请刷新课表后重试');
        return false;
      }

      const prevOrig = prevCourses.find((c) => c.id === action.courseId);

      commitAndSync(
        (prev) => {
          let nextCourses = prev.courses;
          if (plan.deletedCourseId) {
            nextCourses = nextCourses.filter((c) => c.id !== plan.deletedCourseId);
          } else if (plan.updatedCourse) {
            nextCourses = nextCourses.map((c) =>
              c.id === plan.updatedCourse!.id ? plan.updatedCourse! : c,
            );
          }
          if (plan.addedCourse) {
            nextCourses = [...nextCourses, plan.addedCourse];
          }
          return { ...prev, courses: nextCourses };
        },
        client && user
          ? async () => {
              if (plan.deletedCourseId) {
                await deleteCloudCourse(client, user.id, plan.deletedCourseId);
              } else if (plan.updatedCourse) {
                await upsertCloudCourse(client, user.id, plan.updatedCourse);
              }
              if (plan.addedCourse) {
                await upsertCloudCourse(client, user.id, plan.addedCourse);
              }
            }
          : undefined,
      );

      showSnackbar(plan.summary, '撤销', () => {
        commitAndSync(
          (prev) => {
            let restored = prev.courses;
            if (plan.addedCourse) {
              restored = restored.filter((c) => c.id !== plan.addedCourse!.id);
            }
            if (prevOrig) {
              if (restored.some((c) => c.id === prevOrig.id)) {
                restored = restored.map((c) => (c.id === prevOrig.id ? prevOrig : c));
              } else {
                restored = [...restored, prevOrig];
              }
            }
            return { ...prev, courses: restored };
          },
          client && user
            ? async () => {
                if (plan.addedCourse) {
                  await deleteCloudCourse(client, user.id, plan.addedCourse.id);
                }
                if (prevOrig) {
                  await upsertCloudCourse(client, user.id, prevOrig);
                }
              }
            : undefined,
        );
      });
      return true;
    },
    [commitAndSync, client, user, showSnackbar],
  );

  const applyAiCreateTaskAction = useCallback(
    (action: AiCreateTaskAction): boolean => {
      const title = action.title.trim();
      if (!title) return false;

      const noteParts: string[] = [];
      if (action.location) noteParts.push(`地点：${action.location}`);
      if (action.dueTime && action.endTime) {
        noteParts.push(`时间：${action.dueTime}-${action.endTime}`);
      }
      if (action.notes) noteParts.push(action.notes);
      const mergedNotes = noteParts.join(' · ');

      const mergedTags = normalizeTagsList([
        ...(action.isExam ? ['考试'] : []),
        ...(action.tags || []),
        ...(action.startDate && action.dueDate ? ['限时任务'] : []),
      ]);

      if (action.isExam) {
        const matchedList = action.listNameHint
          ? dataRef.current.lists.find((l) => l.name.includes(action.listNameHint!))
          : undefined;
        const examList = matchedList || dataRef.current.lists.find((l) => /考试/.test(l.name));
        const targetListId = examList ? examList.id : '__AUTO_EXAM_LIST__';

        const inputs: NewTaskInput[] = [
          {
            title,
            notes: mergedNotes,
            listId: targetListId,
            startDate: action.startDate ?? null,
            startTime: action.startDate ? action.startTime ?? null : null,
            dueDate: action.dueDate,
            dueTime: action.dueTime,
            tags: mergedTags,
            repeatRule: action.repeatRule || 'none',
            isStarred: action.isStarred,
          },
        ];

        const reviewBaseDate = action.startDate || action.dueDate;
        if (reviewBaseDate && action.addReviewDaysBefore && action.addReviewDaysBefore > 0) {
          const reviewDate = addDaysYMD(reviewBaseDate, -action.addReviewDaysBefore);
          const cleanExamName = title.replace(/^(?:期末考试|期中考试|考试)[:：]\s*/, '');
          inputs.push({
            title: `考前复习：${cleanExamName}`,
            notes: `距离考试${action.startDate ? '开放' : ''}（${reviewBaseDate}${
              action.startDate
                ? action.startTime
                  ? ' ' + action.startTime
                  : ''
                : action.dueTime
                  ? ' ' + action.dueTime
                  : ''
            }${action.location ? ' · ' + action.location : ''}）还有 ${action.addReviewDaysBefore} 天`,
            listId: targetListId,
            dueDate: reviewDate,
            dueTime: '19:00',
            repeatRule: 'none',
            isStarred: false,
          });
        }

        importExamTasksBatch(inputs, {
          createExamListIfMissing: !examList,
          targetListId,
        });
        return true;
      }

      // Normal task creation (with optional list matching & subtasks)
      const matchedList = action.listNameHint
        ? dataRef.current.lists.find(
            (l) =>
              l.name === action.listNameHint ||
              l.name.includes(action.listNameHint!) ||
              action.listNameHint!.includes(l.name),
          )
        : undefined;

      const created = addTask({
        title,
        notes: mergedNotes,
        listId: matchedList?.id || defaultListId,
        startDate: action.startDate ?? null,
        startTime: action.startDate ? action.startTime ?? null : null,
        dueDate: action.dueDate,
        dueTime: action.dueTime,
        tags: mergedTags,
        repeatRule: action.repeatRule || 'none',
        isStarred: action.isStarred,
      });

      if (created && action.subtasks && action.subtasks.length > 0) {
        const now = nowIso();
        const subs: Subtask[] = action.subtasks.map((st, idx) => ({
          id: generateId(),
          taskId: created.id,
          title: st,
          isCompleted: false,
          sortOrder: idx,
          createdAt: now,
          updatedAt: now,
        }));
        commitAndSync(
          (prev) => ({ ...prev, subtasks: [...prev.subtasks, ...subs] }),
          client && user ? () => upsertCloudSubtasksBatch(client, user.id, subs) : undefined,
        );
      }

      return Boolean(created);
    },
    [addTask, importExamTasksBatch, defaultListId, commitAndSync, client, user],
  );

  const applyAiCreateTasksBatch = useCallback(
    (actions: AiCreateTaskAction[]): boolean => {
      const validActions = actions.filter((a) => a.title.trim().length > 0);
      if (validActions.length === 0) return false;

      const now = nowIso();
      let createdExamList: TaskList | null = null;
      const existingExamList = dataRef.current.lists.find((l) => /考试/.test(l.name));

      const resolveExamListId = (hint?: string): string => {
        if (hint) {
          const matched = dataRef.current.lists.find((l) => l.name.includes(hint));
          if (matched) return matched.id;
        }
        if (existingExamList) return existingExamList.id;
        if (!createdExamList) {
          createdExamList = {
            id: generateId(),
            name: '考试安排',
            color: '#D93025',
            sortOrder: dataRef.current.lists.length,
            isDefault: false,
            createdAt: now,
            updatedAt: now,
          };
        }
        return createdExamList.id;
      };

      const minOrder = dataRef.current.tasks.reduce((min, t) => Math.min(min, t.sortOrder), 0);
      const pendingTasks: Omit<TaskItem, 'sortOrder'>[] = [];
      const newSubtasks: Subtask[] = [];

      for (const action of validActions) {
        const title = action.title.trim();
        const noteParts: string[] = [];
        if (action.location) noteParts.push(`地点：${action.location}`);
        if (action.dueTime && action.endTime) {
          noteParts.push(`时间：${action.dueTime}-${action.endTime}`);
        }
        if (action.notes) noteParts.push(action.notes);
        const mergedNotes = noteParts.join(' · ');

        const mergedTags = normalizeTagsList([
          ...(action.isExam ? ['考试'] : []),
          ...(action.tags || []),
          ...(action.startDate && action.dueDate ? ['限时任务'] : []),
        ]);

        let targetListId: string;
        if (action.isExam) {
          targetListId = resolveExamListId(action.listNameHint);
        } else {
          const matchedList = action.listNameHint
            ? dataRef.current.lists.find(
                (l) =>
                  l.name === action.listNameHint ||
                  l.name.includes(action.listNameHint!) ||
                  action.listNameHint!.includes(l.name),
              )
            : undefined;
          targetListId = matchedList?.id || defaultListId;
        }

        if (!targetListId) continue;

        const mainTaskId = generateId();
        pendingTasks.push({
          id: mainTaskId,
          listId: targetListId,
          title,
          notes: mergedNotes,
          startDate: action.startDate ?? null,
          startTime: action.startDate ? action.startTime ?? null : null,
          dueDate: action.dueDate ?? null,
          dueTime: action.dueDate ? action.dueTime ?? null : null,
          tags: mergedTags,
          repeatRule: action.repeatRule || 'none',
          isStarred: Boolean(action.isStarred),
          isCompleted: false,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        });

        if (action.subtasks && action.subtasks.length > 0) {
          action.subtasks.forEach((st, idx) => {
            const cleaned = st.trim();
            if (!cleaned) return;
            newSubtasks.push({
              id: generateId(),
              taskId: mainTaskId,
              title: cleaned,
              isCompleted: false,
              sortOrder: idx,
              createdAt: now,
              updatedAt: now,
            });
          });
        }

        if (action.isExam) {
          const reviewBaseDate = action.startDate || action.dueDate;
          if (reviewBaseDate && action.addReviewDaysBefore && action.addReviewDaysBefore > 0) {
            const reviewDate = addDaysYMD(reviewBaseDate, -action.addReviewDaysBefore);
            const cleanExamName = title.replace(/^(?:期末考试|期中考试|考试)[:：]\s*/, '');
            pendingTasks.push({
              id: generateId(),
              listId: targetListId,
              title: `考前复习：${cleanExamName}`,
              notes: `距离考试${action.startDate ? '开放' : ''}（${reviewBaseDate}${
                action.startDate
                  ? action.startTime
                    ? ' ' + action.startTime
                    : ''
                  : action.dueTime
                    ? ' ' + action.dueTime
                    : ''
              }${action.location ? ' · ' + action.location : ''}）还有 ${action.addReviewDaysBefore} 天`,
              startDate: null,
              startTime: null,
              dueDate: reviewDate,
              dueTime: '19:00',
              tags: [],
              repeatRule: 'none',
              isStarred: false,
              isCompleted: false,
              completedAt: null,
              createdAt: now,
              updatedAt: now,
            });
          }
        }
      }

      if (pendingTasks.length === 0) return false;

      const newTasks: TaskItem[] = pendingTasks.map((t, idx) => ({
        ...t,
        sortOrder: minOrder - pendingTasks.length + idx,
      }));
      const listToCreate = createdExamList;

      commitAndSync(
        (prev) => ({
          ...prev,
          lists: listToCreate ? [...prev.lists, listToCreate] : prev.lists,
          tasks: [...newTasks, ...prev.tasks],
          subtasks: newSubtasks.length > 0 ? [...prev.subtasks, ...newSubtasks] : prev.subtasks,
        }),
        client && user
          ? async () => {
              if (listToCreate) await upsertCloudList(client, user.id, listToCreate);
              await upsertCloudTasksBatch(client, user.id, newTasks);
              if (newSubtasks.length > 0) {
                await upsertCloudSubtasksBatch(client, user.id, newSubtasks);
              }
            }
          : undefined,
      );

      const addedIds = newTasks.map((t) => t.id);
      const addedIdSet = new Set(addedIds);
      const allExams = validActions.every((a) => a.isExam);
      const label = allExams
        ? `已一键导入 ${newTasks.length} 条考试/复习日程`
        : `已一键导入 ${newTasks.length} 项任务`;

      showSnackbar(label, '撤销', () => {
        commitAndSync(
          (prev) => ({
            ...prev,
            tasks: prev.tasks.filter((t) => !addedIdSet.has(t.id)),
            subtasks: prev.subtasks.filter((s) => !addedIdSet.has(s.taskId)),
          }),
          client && user ? () => deleteCloudTasksBatch(client, user.id, addedIds) : undefined,
        );
      });

      return true;
    },
    [defaultListId, commitAndSync, client, user, showSnackbar],
  );

  const applyAiBatchExamsAction = useCallback(
    (action: AiBatchExamsAction): boolean => {
      const chosen = action.exams.filter((e) => e.selected);
      if (chosen.length === 0) return false;
      const existingExamList = dataRef.current.lists.find((l) => /考试/.test(l.name));
      const resolvedListId = existingExamList?.id || '__AUTO_EXAM_LIST__';
      const taskInputs = examsToTaskInputs(chosen, {
        listId: resolvedListId,
        starExams: action.starExams,
        addReviewDaysBefore: action.addReviewDaysBefore,
      });
      importExamTasksBatch(taskInputs, {
        createExamListIfMissing: !existingExamList,
        targetListId: resolvedListId,
      });
      return true;
    },
    [importExamTasksBatch],
  );

  const applyAiBatchCoursesAction = useCallback(
    (action: AiBatchCoursesAction): boolean => {
      const chosen = action.courses.filter((c) => c.selected);
      if (chosen.length === 0) return false;
      const courseItems = collegeEntriesToCourseItems(
        chosen.map((c) => ({
          ...c,
          classes: '',
          sourceFile: 'AI 助手对话导入',
        })),
      );
      importCoursesBatch(
        courseItems,
        action.replaceAll,
        action.detectedPeriods && action.detectedPeriods.length > 0
          ? action.detectedPeriods
          : undefined,
      );
      return true;
    },
    [importCoursesBatch],
  );

  const updateTimetableSettings = useCallback(
    (next: TimetableSettings) => {
      const normalized: TimetableSettings = {
        ...next,
        semesterStartDate: normalizeToMondayYMD(next.semesterStartDate),
      };
      commitAndSync(
        (prev) => ({ ...prev, timetableSettings: normalized }),
        client && user ? () => upsertCloudTimetableSettings(client, user.id, normalized) : undefined,
      );
      showSnackbar(`已保存第 1 周（${normalized.semesterStartDate}）与作息设置`);
    },
    [commitAndSync, client, user, showSnackbar],
  );

  // =========================================================================
  // Cloud Auth & Config & Backup
  // =========================================================================
  const saveCloudConfig = useCallback(
    (url: string, anonKey: string) => {
      const cfg = saveLocalSupabaseConfig(url, anonKey);
      setSupabaseConfig(cfg);
      setSyncError(null);
      showSnackbar('云端地址已保存，请登录账号开启同步');
    },
    [showSnackbar],
  );

  const resetCloudConfig = useCallback(() => {
    clearLocalSupabaseConfig();
    const envFallback = loadSupabaseConfig();
    setSupabaseConfig(envFallback);
    setUser(null);
    setSyncError(null);
    setSyncState(envFallback ? 'disconnected' : 'local');
    setData(loadLocalData());
    showSnackbar('已切回本地模式');
  }, [showSnackbar]);

  const formatCloudAuthError = useCallback((rawMessage: string): string => {
    const msg = rawMessage.toLowerCase();
    if (msg.includes('invalid login credentials')) {
      return '邮箱或密码不正确（请检查邮箱拼写是否有误，比如是否多打了小数点）';
    }
    if (msg.includes('email not confirmed')) {
      return '该邮箱尚未完成验证，请到邮箱点确认链接后再回来登录';
    }
    if (msg.includes('user already registered')) {
      return '该邮箱已经注册过，请直接切换到「登录账号」登录';
    }
    if (msg.includes('failed to fetch') || msg.includes('network') || msg.includes('load failed')) {
      return '无法连接到云端服务器，请检查网络连接后重试';
    }
    if (msg.includes('rate limit') || msg.includes('too many requests')) {
      return '操作过于频繁，请稍等 1 分钟后再试';
    }
    return rawMessage;
  }, []);

  const signInCloud = useCallback(
    async (email: string, password: string): Promise<string | null> => {
      if (!client) return '请先填写 Supabase 项目 URL 和 Anon Key';
      const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (error) return formatCloudAuthError(error.message);
      showSnackbar('登录成功，正在同步云端数据');
      return null;
    },
    [client, showSnackbar, formatCloudAuthError],
  );

  const signUpCloud = useCallback(
    async (email: string, password: string): Promise<{ error: string | null; needsConfirm: boolean }> => {
      if (!client) return { error: '请先填写 Supabase 项目 URL 和 Anon Key', needsConfirm: false };
      const redirectTo =
        typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin) && !window.location.hostname.includes('localhost')
          ? `${window.location.origin}${window.location.pathname}`
          : 'https://tiquinhogantinho19-tech.github.io/google-tasks-sync/';
      const { data: res, error } = await client.auth.signUp({
        email: email.trim(),
        password,
        options: { emailRedirectTo: redirectTo },
      });
      if (error) return { error: formatCloudAuthError(error.message), needsConfirm: false };
      const needsConfirm = !res.session;
      if (!needsConfirm) {
        showSnackbar('注册并登录成功，已开启云端实时同步');
      }
      return { error: null, needsConfirm };
    },
    [client, showSnackbar, formatCloudAuthError],
  );

  const signOutCloud = useCallback(async () => {
    if (!client) return;
    await client.auth.signOut();
    clearLegacyUnscopedAiConfig();
    const localAi = loadAiConfig(null);
    setAiConfig(localAi);
    aiConfigRef.current = localAi;
    setUser(null);
    setSelectedTaskId(null);
    setData(loadLocalData());
    setSyncState('disconnected');
    showSnackbar('已退出云端账号');
  }, [client, showSnackbar]);

  const migrateLocalToCloud = useCallback(async (): Promise<string | null> => {
    if (!client || !user) return '请先登录云端账号';
    try {
      setSyncState('syncing');
      const localSnapshot = loadLocalData();
      await migrateSnapshotToCloud(client, user.id, localSnapshot, dataRef.current);
      await refreshCloudData(false);
      showSnackbar(
        `已将本地 ${localSnapshot.tasks.length} 条任务和 ${localSnapshot.courses.length} 门课程上传到云端`,
      );
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '迁移失败';
      setSyncState('error');
      setSyncError(msg);
      return msg;
    }
  }, [client, user, refreshCloudData, showSnackbar]);

  const exportBackupJson = useCallback(() => {
    const payload = {
      exportedAt: nowIso(),
      app: 'google-tasks-sync',
      version: 2,
      data: dataRef.current,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tasks-timetable-backup-${getTodayYMD()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showSnackbar('已导出完整备份（含任务与课表）');
  }, [showSnackbar]);

  const importBackupJson = useCallback(
    async (file: File): Promise<string | null> => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as { data?: Partial<AppDataSnapshot> } & Partial<AppDataSnapshot>;
        const rawSnapshot: Partial<AppDataSnapshot> = parsed.data ? parsed.data : parsed;
        if (!Array.isArray(rawSnapshot.lists) || !Array.isArray(rawSnapshot.tasks)) {
          return '文件格式不正确，请选择本应用导出的 JSON 备份';
        }
        const safeSnapshot = normalizeSnapshot(rawSnapshot);

        if (isCloudActive && client && user) {
          setSyncState('syncing');
          await migrateSnapshotToCloud(client, user.id, safeSnapshot, dataRef.current);
          await refreshCloudData(false);
          showSnackbar(`已导入并同步 ${safeSnapshot.tasks.length} 条任务与课表到云端`);
        } else {
          setData(safeSnapshot);
          saveLocalData(safeSnapshot, true);
          showSnackbar(`已恢复本地备份（${safeSnapshot.tasks.length} 条任务，${safeSnapshot.courses.length} 门课）`);
        }
        return null;
      } catch {
        return 'JSON 解析失败，请确认文件完整';
      }
    },
    [isCloudActive, client, user, refreshCloudData, showSnackbar],
  );

  // Today's unfinished courses (ongoing + upcoming, refreshes automatically every minute)
  const remainingTodayCourses = useMemo(() => {
    const now = new Date();
    const today = getTodayYMD();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    return getCoursesForDateSorted(today, data.courses, data.timetableSettings).filter(
      (session) => session.endMinutes > nowMinutes,
    );
  }, [data.courses, data.timetableSettings, minuteTick]);

  // Derived badge counts (refreshes automatically every minute)
  const counts = useMemo(() => {
    const today = getTodayYMD();
    const activeTasks = data.tasks.filter((t) => !t.isCompleted);
    const byList: Record<string, number> = {};
    for (const l of data.lists) byList[l.id] = 0;

    let todayCount = 0;
    let scheduledCount = 0;
    let starredCount = 0;

    for (const t of activeTasks) {
      if (byList[t.listId] !== undefined) byList[t.listId] += 1;
      if (t.dueDate) {
        scheduledCount += 1;
        if (t.dueDate <= today || isTaskActiveOnDate(t, today)) todayCount += 1;
      }
      if (t.isStarred) starredCount += 1;
    }

    return {
      today: todayCount,
      scheduled: scheduledCount,
      starred: starredCount,
      all: activeTasks.length,
      todayCourses: remainingTodayCourses.length,
      byList,
    };
  }, [data.lists, data.tasks, remainingTodayCourses.length]);

  const selectedTask = useMemo(
    () => (selectedTaskId ? data.tasks.find((t) => t.id === selectedTaskId) || null : null),
    [data.tasks, selectedTaskId],
  );

  const selectedTaskSubtasks = useMemo(
    () =>
      selectedTaskId
        ? data.subtasks
            .filter((s) => s.taskId === selectedTaskId)
            .sort((a, b) => a.sortOrder - b.sortOrder)
        : [],
    [data.subtasks, selectedTaskId],
  );

  const availableTags = useMemo(
    () => collectAvailableTags(data.tasks, customTags),
    [data.tasks, customTags],
  );

  const createCustomTag = useCallback((name: string) => {
    setCustomTags(saveCustomTag(name));
  }, []);

  const deleteCustomTag = useCallback((name: string) => {
    setCustomTags(removeSavedCustomTag(name));
  }, []);

  return {
    theme,
    toggleTheme,
    data,
    counts,
    remainingTodayCourses,
    availableTags,
    createCustomTag,
    deleteCustomTag,
    defaultListId,
    activeView,
    setActiveView,
    selectedTaskId,
    setSelectedTaskId,
    selectedTask,
    selectedTaskSubtasks,
    searchQuery,
    setSearchQuery,
    sortMode,
    setSortMode,
    snackbar,
    dismissSnackbar,
    showSnackbar,

    // AI Assistant
    aiConfig,
    updateAiConfig,
    aiPlan,
    aiPlanLoading,
    aiPlanError,
    refreshAiNextPlan,

    // Cloud & Sync state
    supabaseConfig,
    user,
    isCloudActive,
    syncState,
    syncError,
    lastSyncedAt,
    saveCloudConfig,
    resetCloudConfig,
    signInCloud,
    signUpCloud,
    signOutCloud,
    refreshCloudData,
    migrateLocalToCloud,
    exportBackupJson,
    importBackupJson,

    // Mutations
    addTask,
    importExamTasksBatch,
    updateTask,
    toggleTaskComplete,
    toggleTaskStar,
    deleteTask,
    reorderTasks,
    rescheduleOverdueToToday,
    clearCompletedTasks,
    addSubtask,
    updateSubtask,
    deleteSubtask,
    addList,
    updateList,
    deleteList,
    addCourse,
    updateCourse,
    deleteCourse,
    removeCourseWeeks,
    deleteCoursesBatch,
    applyCourseDedupePlan,
    importCoursesBatch,
    applyAiRescheduleAction,
    applyAiCreateTaskAction,
    applyAiCreateTasksBatch,
    applyAiBatchExamsAction,
    applyAiBatchCoursesAction,
    updateTimetableSettings,
  };
}
