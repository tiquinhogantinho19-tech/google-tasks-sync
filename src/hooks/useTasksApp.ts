import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveView,
  AiAssistantAction,
  AiBatchCoursesAction,
  AiBatchExamsAction,
  AiConfig,
  AiCreateTaskAction,
  AiDeleteCourseAction,
  AiDeleteTaskAction,
  AiManageListAction,
  AiRescheduleCourseAction,
  AiUpdateAppPreferenceAction,
  AiUpdateCourseAction,
  AiUpdateTaskAction,
  AiUpdateTimetableSettingsAction,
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
  scheduleSnapshot,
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
import { formatCloudAccountDisplay, normalizeCloudAccount } from '../utils/supabaseConfig';
import {
  executeOfflineSyncOp,
  fetchAllCloudData,
  migrateSnapshotToCloud,
  subscribeCloudRealtime,
} from '../services/syncEngine';
import {
  enqueueOfflineSyncOps,
  flushOfflineSyncQueueEntries,
  hasVolatileQueue,
  loadOfflineSyncQueue,
  type OfflineSyncOp,
} from '../services/offlineSyncQueue';
import { useCurrentDate } from './useCurrentDate';
import { buildScheduleIcs } from '../utils/icsExport';
import { saveExportFile } from '../utils/fileExport';
import {
  loadReminderEnabled,
  saveReminderEnabled,
} from '../utils/reminders';
import {
  isUiSoundEnabled,
  playSoftSwitchTick,
  setUiSoundEnabled,
} from '../utils/uiSound';
import {
  loadMobileDockMode,
  saveMobileDockMode,
  type MobileDockMode,
} from '../utils/dockMode';
import {
  applyAppIconRuntime,
  loadAppIcon,
  saveAppIcon,
  type AppIconId,
} from '../utils/appIcon';
import {
  clearLegacyUnscopedAiConfig,
  loadAiConfig,
  mergeRemoteAiConfig,
  prepareAiConfigForCloudSync,
  saveAiConfig,
} from '../services/aiConfigStore';
import {
  addDaysYMD,
  computeNextRepeatDates,
  formatRelativeDue,
  getTodayYMD,
  isOverdue,
  isTaskActiveOnDate,
} from '../utils/date';
import { generateId, nowIso } from '../utils/id';
import {
  createDefaultTimetableSettings,
  formatWeeksCompact,
  getCoursesForDateSorted,
  normalizeToMondayYMD,
  pickCourseColor,
  removeWeeksFromCourse,
} from '../utils/timetable';
import { findExistingDuplicateCourse } from '../utils/courseDedupe';
import {
  collegeEntriesToCourseItems,
  computeRescheduleCourseMutation,
  examsToTaskInputs,
} from '../utils/aiActionMutations';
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
  location?: string;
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
  const [syncState, setSyncState] = useState<SyncState>(() => (supabaseConfig ? 'disconnected' : 'local'));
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
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);

  // Upcoming class & exam reminder preference
  const [reminderEnabled, setReminderEnabledState] = useState<boolean>(() => loadReminderEnabled());
  const toggleReminderEnabled = useCallback(() => {
    setReminderEnabledState((prev) => {
      const next = !prev;
      saveReminderEnabled(next);
      return next;
    });
  }, []);

  // AI Assistant state
  const [aiConfig, setAiConfig] = useState<AiConfig>(() => loadAiConfig(null));
  const aiConfigRef = useRef<AiConfig>(aiConfig);
  aiConfigRef.current = aiConfig;

  // UI tactile sound preference (default on; quick toggle in TopBar)
  const [uiSoundEnabled, setUiSoundEnabledState] = useState<boolean>(() => isUiSoundEnabled());
  const toggleUiSound = useCallback(() => {
    setUiSoundEnabledState((prev) => {
      const next = !prev;
      setUiSoundEnabled(next);
      if (next) playSoftSwitchTick();
      return next;
    });
  }, []);

  // Selectable mobile dock layout mode (split | google-fab | unified)
  const [mobileDockMode, setMobileDockModeState] = useState<MobileDockMode>(() =>
    loadMobileDockMode(),
  );
  const setMobileDockMode = useCallback((next: MobileDockMode) => {
    setMobileDockModeState(next);
    saveMobileDockMode(next);
  }, []);

  // Selectable 3D app icon (default = 'porcelain' / 02 悬浮磨砂白瓷)
  const [appIcon, setAppIconState] = useState<AppIconId>(() => loadAppIcon());
  useEffect(() => {
    applyAppIconRuntime(appIcon, false);
  }, [appIcon]);

  const snackbarTimerRef = useRef<number | undefined>(undefined);
  const dataRef = useRef(data);
  dataRef.current = data;
  const activeUserRef = useRef<AuthUserInfo | null>(null);
  const pendingCloudWritesRef = useRef(0);
  const flushingQueueRef = useRef<Promise<{ remainingCount: number; error: Error | null }> | null>(null);
  const flushPendingCloudQueueRef = useRef<() => Promise<{ remainingCount: number; error: Error | null }>>(
    async () => ({ remainingCount: 0, error: null }),
  );
  const localMutationEpochRef = useRef(0);
  const cloudFetchSeqRef = useRef(0);
  const deferredRealtimeRefreshRef = useRef(false);
  const refreshCloudDataRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});
  const currentToday = useCurrentDate();

  useEffect(() => () => window.clearTimeout(snackbarTimerRef.current), []);

  const client = useMemo(() => getSupabaseClient(supabaseConfig), [supabaseConfig]);
  const isCloudActive = Boolean(client && user);

  useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    saveTheme(theme);

    // Keep PWA/browser chrome and Android status/navigation bars matched to in-app theme toggle
    const barColor = isDark ? '#131314' : '#F8FAFD';
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute('content', barColor);
    });
    const androidBridge = (
      window as unknown as {
        TasksAndroidBridge?: { setSystemBarTheme?: (dark: boolean) => void };
        desktopApp?: { setTheme?: (mode: 'light' | 'dark') => void };
      }
    );
    try {
      androidBridge.TasksAndroidBridge?.setSystemBarTheme?.(isDark);
    } catch {
      // ignore if native bridge unavailable
    }
    try {
      androidBridge.desktopApp?.setTheme?.(theme);
    } catch {
      // ignore if desktop bridge unavailable
    }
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

  const setAppIcon = useCallback(
    (next: AppIconId) => {
      setAppIconState(next);
      saveAppIcon(next);
      const res = applyAppIconRuntime(next, true);
      if (res.androidSwitched) {
        showSnackbar('已切换桌面图标，返回桌面稍候片刻即生效');
      } else if (res.desktopSwitched) {
        showSnackbar('已切换应用与任务栏图标');
      } else {
        showSnackbar('已切换应用图标样式');
      }
    },
    [showSnackbar],
  );

  // Each login has its own identity, even when the same account signs in again.
  const switchSession = useCallback((next: AuthUserInfo | null) => {
    if (activeUserRef.current === next) return;
    activeUserRef.current = next;
    cloudFetchSeqRef.current += 1;
    flushingQueueRef.current = null;
    pendingCloudWritesRef.current = 0;
    deferredRealtimeRefreshRef.current = false;
    setUser(next);
    setSyncError(null);
    setLastSyncedAt(null);
    setSelectedTaskId(null);
    setSearchQuery('');
    setActiveView({ kind: 'smart', id: 'today' });
    setPendingOfflineCount(next ? loadOfflineSyncQueue(next.id).length : 0);
    const accountAi = loadAiConfig(next?.id);
    aiConfigRef.current = accountAi;
    setAiConfig(accountAi);
    setData(next ? loadCloudCache(next.id) ?? {
      lists: [], tasks: [], subtasks: [], courses: [], timetableSettings: createDefaultTimetableSettings(),
    } : loadLocalData());
  }, []);

  const warnIfVolatile = useCallback((userId: string) => {
    if (!hasVolatileQueue(userId)) return;
    const message = '存储空间不足，待同步修改仅在内存中。请保持应用打开并联网同步。';
    setSyncError(message);
    showSnackbar(message);
  }, [showSnackbar]);

  const updateAiConfig = useCallback(
    async (next: AiConfig): Promise<{ synced: boolean; error?: string }> => {
      if (activeUserRef.current !== user) return { synced: false, error: '账号已切换' };
      localMutationEpochRef.current += 1;
      const uid = user?.id || null;
      setAiConfig(next);
      aiConfigRef.current = next;
      saveAiConfig(next, uid);
      if (client && user) {
        const cloudPayload = prepareAiConfigForCloudSync(next);
        const displayId = formatCloudAccountDisplay(user.email);
        const queued = enqueueOfflineSyncOps(user.id, [
          {
            type: 'upsert_ai_config',
            timetableSettings: dataRef.current.timetableSettings,
            aiConfig: cloudPayload,
          },
        ]);
        setPendingOfflineCount(queued.length);
        warnIfVolatile(user.id);

        if (!navigator.onLine) {
          setSyncState('offline');
          showSnackbar('已存本机，联网后将自动同步 AI 配置');
          return { synced: false };
        }

        const res = await flushPendingCloudQueueRef.current();
        if (activeUserRef.current !== user) return { synced: false, error: '账号已切换' };
        if (!res.error && res.remainingCount === 0) {
          setSyncState('synced');
          showSnackbar(
            next.syncKeysToCloud !== true
              ? `AI 偏好已同步至 ${displayId}（密钥仅存本机）`
              : `AI 配置已同步至 ${displayId}`,
          );
          return { synced: true };
        }
        const msg = res.error?.message || '云端写入失败';
        showSnackbar(`AI 配置已存本机并排队，联网后自动重试：${msg}`);
        return { synced: false, error: msg };
      }
      return { synced: false };
    },
    [client, user, showSnackbar, warnIfVolatile],
  );

  // Auth listener when Supabase client is configured
  useEffect(() => {
    if (!client) {
      switchSession(null);
      setSyncState('local');
      setSyncError(null);
      return;
    }

    let cancelled = false;
    let receivedAuthEvent = false;
    setSyncState('connecting');

    const applySession = (u?: { id: string; email?: string | null }) => {
      if (u) {
        clearLegacyUnscopedAiConfig();
        const email = u.email || '已登录用户';
        const prev = activeUserRef.current;
        if (prev?.id !== u.id || prev.email !== email) switchSession({ id: u.id, email });
      } else {
        switchSession(null);
        setSyncState('disconnected');
      }
    };

    client.auth.getSession().then(({ data: sessionData, error }) => {
      if (cancelled || receivedAuthEvent) return;
      if (error) {
        setSyncState('error');
        setSyncError(error.message);
        return;
      }
      applySession(sessionData.session?.user);
    });

    const { data: authSub } = client.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return;
      receivedAuthEvent = true;
      applySession(session?.user);
    });

    return () => {
      cancelled = true;
      cloudFetchSeqRef.current += 1;
      authSub.subscription.unsubscribe();
    };
  }, [client, switchSession]);

  const flushPendingCloudQueue = useCallback(async (): Promise<{
    remainingCount: number;
    error: Error | null;
  }> => {
    if (!client || !user || activeUserRef.current !== user) {
      return { remainingCount: 0, error: new Error('账号已切换') };
    }
    if (flushingQueueRef.current) return flushingQueueRef.current;

    const initial = loadOfflineSyncQueue(user.id);
    if (initial.length === 0) {
      setPendingOfflineCount(0);
      return { remainingCount: 0, error: null };
    }
    if (!navigator.onLine) {
      setPendingOfflineCount(initial.length);
      setSyncState('offline');
      return { remainingCount: initial.length, error: new Error('当前处于离线状态') };
    }

    const runner = (async () => {
      pendingCloudWritesRef.current += 1;
      setSyncState('syncing');
      try {
        const res = await flushOfflineSyncQueueEntries(user.id, (op) => {
          if (activeUserRef.current !== user) throw new Error('账号已切换');
          return executeOfflineSyncOp(client, user.id, op);
        });
        if (activeUserRef.current !== user) return res;
        setPendingOfflineCount(res.remainingCount);
        if (res.error) {
          setSyncState(navigator.onLine ? 'error' : 'offline');
          setSyncError(res.error.message);
          return { remainingCount: res.remainingCount, error: res.error };
        }
        setLastSyncedAt(new Date());
        setSyncError(null);
        return { remainingCount: 0, error: null };
      } finally {
        if (activeUserRef.current === user) {
          pendingCloudWritesRef.current = Math.max(0, pendingCloudWritesRef.current - 1);
          flushingQueueRef.current = null;
        }
      }
    })();

    flushingQueueRef.current = runner;
    return runner;
  }, [client, user]);
  flushPendingCloudQueueRef.current = flushPendingCloudQueue;

  const refreshCloudData = useCallback(
    async (silent = false) => {
      if (!client || !user || activeUserRef.current !== user) return;
      const queuedBefore = loadOfflineSyncQueue(user.id);
      setPendingOfflineCount(queuedBefore.length);
      if (!navigator.onLine) {
        setSyncState('offline');
        return;
      }

      // CRITICAL: Always replay local offline mutations to Supabase BEFORE pulling remote data
      // so offline edits are never silently overwritten upon reconnecting.
      if (queuedBefore.length > 0) {
        const flushRes = await flushPendingCloudQueue();
        if (activeUserRef.current !== user || flushRes.remainingCount > 0 || flushRes.error) {
          return;
        }
      }

      if (silent && pendingCloudWritesRef.current > 0) {
        deferredRealtimeRefreshRef.current = true;
        return;
      }

      const fetchSeq = ++cloudFetchSeqRef.current;
      const epochAtStart = localMutationEpochRef.current;
      if (!silent) setSyncState('syncing');

      try {
        const { snapshot: remote, aiConfig: remoteAi } = await fetchAllCloudData(client, user.id);
        if (activeUserRef.current !== user || fetchSeq !== cloudFetchSeqRef.current) return;
        // Manual refreshes can also race with an edit that has already left the queue.
        if (epochAtStart !== localMutationEpochRef.current) {
          if (pendingCloudWritesRef.current > 0) {
            deferredRealtimeRefreshRef.current = true;
          }
          return;
        }
        // Double-check no offline edits were queued while fetchAllCloudData was in flight
        if (loadOfflineSyncQueue(user.id).length > 0) {
          return;
        }

        setData(remote);
        saveCloudCache(user.id, remote);

        // Strictly sync THIS account's own AI config from Supabase (honoring local-only key preference)
        const curAi = aiConfigRef.current;
        const nextAi = mergeRemoteAiConfig(remoteAi, curAi);
        const changed =
          nextAi.providerId !== curAi.providerId ||
          nextAi.baseUrl !== curAi.baseUrl ||
          nextAi.apiKey !== curAi.apiKey ||
          nextAi.model !== curAi.model ||
          nextAi.autoAnalyzeOnOpen !== curAi.autoAnalyzeOnOpen ||
          nextAi.browserNotifyEnabled !== curAi.browserNotifyEnabled ||
          Boolean(nextAi.ocrEnabled) !== Boolean(curAi.ocrEnabled) ||
          (nextAi.ocrApiKey || '') !== (curAi.ocrApiKey || '') ||
          (nextAi.ocrEndpoint || '') !== (curAi.ocrEndpoint || '') ||
          nextAi.syncKeysToCloud !== curAi.syncKeysToCloud;
        if (changed) {
          setAiConfig(nextAi);
          aiConfigRef.current = nextAi;
        }
        if (remoteAi) saveAiConfig(nextAi, user.id);

        setLastSyncedAt(new Date());
        if (pendingCloudWritesRef.current === 0) {
          setSyncState('synced');
          setSyncError(null);
        }
      } catch (err) {
        if (activeUserRef.current !== user || fetchSeq !== cloudFetchSeqRef.current || epochAtStart !== localMutationEpochRef.current) return;
        const msg = err instanceof Error ? err.message : '云端拉取失败';
        setSyncState(navigator.onLine ? 'error' : 'offline');
        setSyncError(msg);
      }
    },
    [client, user, flushPendingCloudQueue],
  );
  refreshCloudDataRef.current = refreshCloudData;

  useEffect(() => {
    if (!client || !user) return;

    void refreshCloudData(false);
    const unsubscribeRealtime = subscribeCloudRealtime(client, user.id, () => {
      void refreshCloudData(true);
    });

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
    (
      updater: (prev: AppDataSnapshot) => AppDataSnapshot,
      cloudOps?: OfflineSyncOp | OfflineSyncOp[],
    ) => {
      if (activeUserRef.current !== user) return;
      localMutationEpochRef.current += 1;
      setData((prev) => {
        const next = updater(prev);
        if (isCloudActive && user) {
          saveCloudCache(user.id, next);
        } else {
          saveLocalData(next, true);
        }
        return next;
      });

      if (isCloudActive && user && cloudOps) {
        const ops = Array.isArray(cloudOps) ? cloudOps : [cloudOps];
        if (ops.length === 0) return;
        const queued = enqueueOfflineSyncOps(user.id, ops);
        setPendingOfflineCount(queued.length);
        warnIfVolatile(user.id);

        if (!navigator.onLine) {
          setSyncState('offline');
          return;
        }

        void flushPendingCloudQueue().then((res) => {
          if (activeUserRef.current !== user) return;
          if (res.remainingCount === 0 && !res.error) {
            setSyncState('synced');
            if (deferredRealtimeRefreshRef.current) {
              deferredRealtimeRefreshRef.current = false;
              void refreshCloudDataRef.current(true);
            }
          }
        });
      }
    },
    [isCloudActive, user, flushPendingCloudQueue, warnIfVolatile],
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
        location: (input.location || '').trim(),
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
        { type: 'upsert_task', task: newTask },
      );

      return newTask;
    },
    [commitAndSync, defaultListId],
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
          location: (input.location || '').trim(),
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

      const examOps: OfflineSyncOp[] = [];
      if (createdList) examOps.push({ type: 'upsert_list', list: createdList });
      examOps.push({ type: 'upsert_tasks', tasks: newTasks });

      commitAndSync(
        (prev) => ({
          ...prev,
          lists: createdList ? [...prev.lists, createdList] : prev.lists,
          tasks: [...newTasks, ...prev.tasks],
        }),
        examOps,
      );

      setActiveView({ kind: 'list', id: resolvedListId });
      showSnackbar(`已一键导入 ${newTasks.length} 条考试/复习日程`);
    },
    [commitAndSync, defaultListId, showSnackbar],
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
        { type: 'upsert_task', task: updated },
      );
    },
    [commitAndSync],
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
      let nextRecurringSubtasks: Subtask[] = [];
      if (willComplete && existing.repeatRule !== 'none') {
        const nextDates = computeNextRepeatDates(existing.startDate, existing.dueDate, existing.repeatRule);
        if (nextDates) {
          const nextTaskId = generateId();
          nextRecurringTask = {
            ...existing,
            id: nextTaskId,
            startDate: nextDates.startDate,
            dueDate: nextDates.dueDate,
            isCompleted: false,
            completedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          const sourceSubs = dataRef.current.subtasks
            .filter((s) => s.taskId === taskId)
            .sort((a, b) => a.sortOrder - b.sortOrder);
          nextRecurringSubtasks = sourceSubs.map((s, idx) => ({
            id: generateId(),
            taskId: nextTaskId,
            title: s.title,
            isCompleted: false,
            sortOrder: idx,
            createdAt: now,
            updatedAt: now,
          }));
        }
      }

      const toggleOps: OfflineSyncOp[] = [{ type: 'upsert_task', task: updatedTask }];
      if (nextRecurringTask) toggleOps.push({ type: 'upsert_task', task: nextRecurringTask });
      if (nextRecurringSubtasks.length > 0) {
        toggleOps.push({ type: 'upsert_subtasks', subtasks: nextRecurringSubtasks });
      }

      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: nextRecurringTask
            ? [nextRecurringTask, ...prev.tasks.map((t) => (t.id === taskId ? updatedTask : t))]
            : prev.tasks.map((t) => (t.id === taskId ? updatedTask : t)),
          subtasks:
            nextRecurringSubtasks.length > 0
              ? [...prev.subtasks, ...nextRecurringSubtasks]
              : prev.subtasks,
        }),
        toggleOps,
      );

      if (willComplete) {
        const undoPrev = existing;
        const createdNextId = nextRecurringTask?.id;
        const msg = nextRecurringTask
          ? `已完成，已自动安排下次日程（${formatRelativeDue(nextRecurringTask.dueDate, nextRecurringTask.dueTime)}）`
          : `已完成「${existing.title}」`;

        showSnackbar(msg, '撤销', () => {
          const restored = { ...undoPrev, updatedAt: nowIso() };
          const undoOps: OfflineSyncOp[] = [{ type: 'upsert_task', task: restored }];
          if (createdNextId) undoOps.push({ type: 'delete_task', taskId: createdNextId });
          commitAndSync(
            (prev) => ({
              ...prev,
              tasks: prev.tasks
                .filter((t) => t.id !== createdNextId)
                .map((t) => (t.id === taskId ? restored : t)),
              subtasks: createdNextId
                ? prev.subtasks.filter((s) => s.taskId !== createdNextId)
                : prev.subtasks,
            }),
            undoOps,
          );
        });
      }
    },
    [commitAndSync, showSnackbar],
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

      setSelectedTaskId((cur) => (cur === taskId ? null : cur));

      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: prev.tasks.filter((t) => t.id !== taskId),
          subtasks: prev.subtasks.filter((s) => s.taskId !== taskId),
        }),
        { type: 'delete_task', taskId },
      );

      showSnackbar(`已删除「${existing.title}」`, '撤销', () => {
        const undoDelOps: OfflineSyncOp[] = [{ type: 'upsert_task', task: existing }];
        if (relatedSubtasks.length > 0) {
          undoDelOps.push({ type: 'upsert_subtasks', subtasks: relatedSubtasks });
        }
        commitAndSync(
          (prev) => ({
            ...prev,
            tasks: [existing, ...prev.tasks],
            subtasks: [...prev.subtasks, ...relatedSubtasks],
          }),
          undoDelOps,
        );
      });
    },
    [commitAndSync, showSnackbar],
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
        changed.length > 0 ? { type: 'upsert_tasks', tasks: changed } : undefined,
      );
    },
    [commitAndSync],
  );

  const rescheduleOverdueToToday = useCallback(() => {
    const today = getTodayYMD();
    const now = nowIso();
    const overdue = dataRef.current.tasks.filter(
      (t) => !t.isCompleted && isOverdue(t.dueDate, t.dueTime),
    );
    if (overdue.length === 0) return;

    const prevOverdue = overdue.map((t) => ({ ...t }));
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
      { type: 'upsert_tasks', tasks: updatedTasks },
    );

    showSnackbar(`已将 ${overdue.length} 项逾期日程顺延至今天`, '撤销', () => {
      const restoreNow = nowIso();
      const restored = prevOverdue.map((t) => ({ ...t, updatedAt: restoreNow }));
      const restoreMap = new Map(restored.map((t) => [t.id, t]));
      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: prev.tasks.map((t) => restoreMap.get(t.id) || t),
        }),
        { type: 'upsert_tasks', tasks: restored },
      );
    });
  }, [commitAndSync, showSnackbar]);

  const clearCompletedTasks = useCallback(
    (taskIds: string[]) => {
      if (taskIds.length === 0) return;
      const idSet = new Set(taskIds);
      const removedTasks = dataRef.current.tasks.filter((t) => idSet.has(t.id));
      const removedSubtasks = dataRef.current.subtasks.filter((s) => idSet.has(s.taskId));
      setSelectedTaskId((cur) => (cur && idSet.has(cur) ? null : cur));
      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: prev.tasks.filter((t) => !idSet.has(t.id)),
          subtasks: prev.subtasks.filter((s) => !idSet.has(s.taskId)),
        }),
        { type: 'delete_tasks', taskIds },
      );
      showSnackbar(`已清理 ${taskIds.length} 项已完成任务`, '撤销', () => {
        const undoOps: OfflineSyncOp[] = [];
        if (removedTasks.length > 0) undoOps.push({ type: 'upsert_tasks', tasks: removedTasks });
        if (removedSubtasks.length > 0) undoOps.push({ type: 'upsert_subtasks', subtasks: removedSubtasks });
        commitAndSync(
          (prev) => ({
            ...prev,
            tasks: [...removedTasks, ...prev.tasks],
            subtasks: [...prev.subtasks, ...removedSubtasks],
          }),
          undoOps,
        );
      });
    },
    [commitAndSync, showSnackbar],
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
        { type: 'upsert_subtask', subtask: sub },
      );
    },
    [commitAndSync],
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
        { type: 'upsert_subtask', subtask: updated },
      );
    },
    [commitAndSync],
  );

  const deleteSubtask = useCallback(
    (subtaskId: string) => {
      commitAndSync(
        (prev) => ({
          ...prev,
          subtasks: prev.subtasks.filter((s) => s.id !== subtaskId),
        }),
        { type: 'delete_subtask', subtaskId },
      );
    },
    [commitAndSync],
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
        { type: 'upsert_list', list: newList },
      );
      setActiveView({ kind: 'list', id: newList.id });
      showSnackbar(`已创建列表「${cleaned}」`);
      return newList;
    },
    [commitAndSync, showSnackbar],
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
        { type: 'upsert_list', list: updated },
      );
    },
    [commitAndSync],
  );

  const deleteList = useCallback(
    (listId: string) => {
      if (dataRef.current.lists.length <= 1) {
        showSnackbar('至少需要保留一个任务列表');
        return;
      }
      const target = dataRef.current.lists.find((l) => l.id === listId);
      if (!target) return;

      const removedTasks = dataRef.current.tasks.filter((t) => t.listId === listId);
      const removedTaskIds = new Set(removedTasks.map((t) => t.id));
      const removedSubtasks = dataRef.current.subtasks.filter((s) => removedTaskIds.has(s.taskId));
      setSelectedTaskId((cur) => (cur && removedTaskIds.has(cur) ? null : cur));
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
        { type: 'delete_list', listId },
      );

      showSnackbar(`已删除列表「${target.name}」`, '撤销', () => {
        const undoOps: OfflineSyncOp[] = [{ type: 'upsert_list', list: target }];
        if (removedTasks.length > 0) undoOps.push({ type: 'upsert_tasks', tasks: removedTasks });
        if (removedSubtasks.length > 0) undoOps.push({ type: 'upsert_subtasks', subtasks: removedSubtasks });
        commitAndSync(
          (prev) => ({
            ...prev,
            lists: [...prev.lists, target].sort((a, b) => a.sortOrder - b.sortOrder),
            tasks: [...removedTasks, ...prev.tasks],
            subtasks: [...prev.subtasks, ...removedSubtasks],
          }),
          undoOps,
        );
      });
    },
    [commitAndSync, activeView, showSnackbar],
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
        { type: 'upsert_course', course },
      );
      showSnackbar(`已添加课程《${name}》`);
      return course;
    },
    [commitAndSync, showSnackbar],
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
        { type: 'upsert_course', course: updated },
      );
      showSnackbar(`已更新课程《${updated.name}》`);
    },
    [commitAndSync, showSnackbar],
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
        { type: 'delete_course', courseId },
      );
      showSnackbar(`已删除课程《${existing.name}》`, '撤销', () => {
        commitAndSync(
          (prev) => ({ ...prev, courses: [...prev.courses, existing] }),
          { type: 'upsert_course', course: existing },
        );
      });
    },
    [commitAndSync, showSnackbar],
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
        { type: 'upsert_course', course: updated },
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
            { type: 'upsert_course', course: existing },
          );
        },
      );
    },
    [commitAndSync, deleteCourse, showSnackbar],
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

      const dedupeOps: OfflineSyncOp[] = [];
      if (finalDeleteIds.length > 0) dedupeOps.push({ type: 'delete_courses', courseIds: finalDeleteIds });
      if (trimmedUpdated.length > 0) dedupeOps.push({ type: 'replace_courses', courses: trimmedUpdated, replaceAll: false });

      commitAndSync(
        (prev) => ({
          ...prev,
          courses: prev.courses
            .filter((c) => !deleteSet.has(c.id))
            .map((c) => updatedById.get(c.id) || c),
        }),
        dedupeOps,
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
          { type: 'replace_courses', courses: [...removedOriginals, ...trimmedOriginals], replaceAll: false },
        );
      });
    },
    [commitAndSync, showSnackbar],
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
        { type: 'delete_courses', courseIds: removed.map((c) => c.id) },
      );

      showSnackbar(`已清理 ${removed.length} 条重复课程`, '撤销', () => {
        commitAndSync(
          (prev) => ({ ...prev, courses: [...prev.courses, ...removed] }),
          { type: 'replace_courses', courses: removed, replaceAll: false },
        );
      });
    },
    [commitAndSync, showSnackbar],
  );

  const importCoursesBatch = useCallback(
    (
      newCourses: CourseItem[],
      replaceAll: boolean,
      detectedPeriods?: PeriodTime[],
      semesterPatch?: Partial<Pick<TimetableSettings, 'semesterName' | 'semesterStartDate' | 'totalWeeks'>>,
    ) => {
      if (newCourses.length === 0) return;
      const hasPeriods = Boolean(detectedPeriods && detectedPeriods.length > 0);
      const hasSemesterPatch = Boolean(
        semesterPatch &&
          (semesterPatch.semesterName ||
            semesterPatch.semesterStartDate ||
            semesterPatch.totalWeeks),
      );
      const nextSettings: TimetableSettings | null =
        hasPeriods || hasSemesterPatch
          ? {
              ...dataRef.current.timetableSettings,
              ...(semesterPatch?.semesterName ? { semesterName: semesterPatch.semesterName } : {}),
              ...(semesterPatch?.semesterStartDate
                ? { semesterStartDate: semesterPatch.semesterStartDate }
                : {}),
              ...(semesterPatch?.totalWeeks ? { totalWeeks: semesterPatch.totalWeeks } : {}),
              ...(hasPeriods ? { periods: detectedPeriods! } : {}),
            }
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

      const importOps: OfflineSyncOp[] = [];
      if (coursesToWrite.length > 0 || replaceAll) {
        importOps.push({ type: 'replace_courses', courses: coursesToWrite, replaceAll });
      }
      if (nextSettings) {
        importOps.push({ type: 'upsert_timetable_settings', settings: nextSettings });
      }

      commitAndSync(
        (prev) => ({
          ...prev,
          courses: replaceAll ? coursesToWrite : [...prev.courses, ...coursesToWrite],
          timetableSettings: nextSettings || prev.timetableSettings,
        }),
        importOps,
      );

      const periodNote = nextSettings ? `，并同步调整为 ${nextSettings.periods.length} 节动态作息` : '';
      const skipNote = skippedCount > 0 ? `（自动跳过 ${skippedCount} 条已存在重复项）` : '';
      showSnackbar(
        replaceAll
          ? `已替换为导入的 ${coursesToWrite.length} 门课程${periodNote}`
          : `已追加导入 ${coursesToWrite.length} 门课程${skipNote}${periodNote}`,
      );
    },
    [commitAndSync, showSnackbar],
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

      const reschedOps: OfflineSyncOp[] = [];
      if (plan.deletedCourseId) {
        reschedOps.push({ type: 'delete_course', courseId: plan.deletedCourseId });
      } else if (plan.updatedCourse) {
        reschedOps.push({ type: 'upsert_course', course: plan.updatedCourse });
      }
      if (plan.addedCourse) {
        reschedOps.push({ type: 'upsert_course', course: plan.addedCourse });
      }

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
        reschedOps,
      );

      showSnackbar(plan.summary, '撤销', () => {
        const undoReschedOps: OfflineSyncOp[] = [];
        if (plan.addedCourse) {
          undoReschedOps.push({ type: 'delete_course', courseId: plan.addedCourse.id });
        }
        if (prevOrig) {
          undoReschedOps.push({ type: 'upsert_course', course: prevOrig });
        }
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
          undoReschedOps,
        );
      });
      return true;
    },
    [commitAndSync, showSnackbar],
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
            location: action.location || '',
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
        location: action.location || '',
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
          { type: 'upsert_subtasks', subtasks: subs },
        );
      }

      return Boolean(created);
    },
    [addTask, importExamTasksBatch, defaultListId, commitAndSync],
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
          location: action.location || '',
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

      const batchOps: OfflineSyncOp[] = [];
      if (listToCreate) batchOps.push({ type: 'upsert_list', list: listToCreate });
      batchOps.push({ type: 'upsert_tasks', tasks: newTasks });
      if (newSubtasks.length > 0) batchOps.push({ type: 'upsert_subtasks', subtasks: newSubtasks });

      commitAndSync(
        (prev) => ({
          ...prev,
          lists: listToCreate ? [...prev.lists, listToCreate] : prev.lists,
          tasks: [...newTasks, ...prev.tasks],
          subtasks: newSubtasks.length > 0 ? [...prev.subtasks, ...newSubtasks] : prev.subtasks,
        }),
        batchOps,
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
          { type: 'delete_tasks', taskIds: addedIds },
        );
      });

      return true;
    },
    [defaultListId, commitAndSync, showSnackbar],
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
        { type: 'upsert_timetable_settings', settings: normalized },
      );
      showSnackbar(`已保存第 1 周（${normalized.semesterStartDate}）与作息设置`);
    },
    [commitAndSync, showSnackbar],
  );

  const applyAiUpdateTaskAction = useCallback(
    (action: AiUpdateTaskAction): boolean => {
      const existing = dataRef.current.tasks.find((t) => t.id === action.taskId);
      if (!existing) {
        showSnackbar('未找到对应任务，可能已被删除');
        return false;
      }

      const now = nowIso();
      const { isCompleted, listNameHint, ...restPatch } = action.patch;
      const taskPatch: Partial<Omit<TaskItem, 'id' | 'createdAt'>> = {};
      if (restPatch.title !== undefined) taskPatch.title = restPatch.title;
      if (restPatch.notes !== undefined) taskPatch.notes = restPatch.notes;
      if (restPatch.location !== undefined) taskPatch.location = restPatch.location;
      if (restPatch.startDate !== undefined) taskPatch.startDate = restPatch.startDate;
      if (restPatch.startTime !== undefined) taskPatch.startTime = restPatch.startTime;
      if (restPatch.dueDate !== undefined) taskPatch.dueDate = restPatch.dueDate;
      if (restPatch.dueTime !== undefined) taskPatch.dueTime = restPatch.dueTime;
      if (restPatch.tags !== undefined) taskPatch.tags = normalizeTagsList(restPatch.tags);
      if (restPatch.repeatRule !== undefined) taskPatch.repeatRule = restPatch.repeatRule;
      if (restPatch.isStarred !== undefined) taskPatch.isStarred = restPatch.isStarred;
      if (restPatch.listId) {
        taskPatch.listId = restPatch.listId;
      } else if (listNameHint) {
        const matchedList = dataRef.current.lists.find(
          (l) => l.name === listNameHint || l.name.includes(listNameHint),
        );
        if (matchedList) taskPatch.listId = matchedList.id;
      }

      const completionChanged =
        typeof isCompleted === 'boolean' && isCompleted !== existing.isCompleted;
      const willComplete = completionChanged ? Boolean(isCompleted) : existing.isCompleted;

      // Apply field patches and completion state atomically in one snapshot to prevent stale-ref overwrites
      const updatedTask: TaskItem = {
        ...existing,
        ...taskPatch,
        tags: taskPatch.tags !== undefined ? taskPatch.tags : existing.tags ?? [],
        startTime:
          taskPatch.startDate === null
            ? null
            : taskPatch.startTime !== undefined
              ? taskPatch.startTime
              : existing.startTime ?? null,
        dueTime:
          taskPatch.dueDate === null
            ? null
            : taskPatch.dueTime !== undefined
              ? taskPatch.dueTime
              : existing.dueTime,
        isCompleted: willComplete,
        completedAt: completionChanged ? (willComplete ? now : null) : existing.completedAt,
        updatedAt: now,
      };

      let nextRecurringTask: TaskItem | null = null;
      if (completionChanged && willComplete && updatedTask.repeatRule !== 'none') {
        const nextDates = computeNextRepeatDates(updatedTask.startDate, updatedTask.dueDate, updatedTask.repeatRule);
        if (nextDates) {
          nextRecurringTask = {
            ...updatedTask,
            id: generateId(),
            startDate: nextDates.startDate,
            dueDate: nextDates.dueDate,
            isCompleted: false,
            completedAt: null,
            createdAt: now,
            updatedAt: now,
          };
        }
      }

      const deleteSubIdSet = new Set(action.deleteSubtaskIds || []);
      const toggleSubMap = new Map(
        (action.toggleSubtasks || []).map((ts) => [ts.subtaskId, ts.isCompleted]),
      );

      const existingSubtasks = dataRef.current.subtasks;
      const toggledSubtasks: Subtask[] = [];
      let nextSortOrder = existingSubtasks.filter(
        (s) => s.taskId === existing.id && !deleteSubIdSet.has(s.id),
      ).length;

      const addedSubtasks: Subtask[] = [];
      for (const rawTitle of action.addSubtasks || []) {
        const cleaned = rawTitle.trim();
        if (!cleaned) continue;
        addedSubtasks.push({
          id: generateId(),
          taskId: existing.id,
          title: cleaned,
          isCompleted: false,
          sortOrder: nextSortOrder++,
          createdAt: now,
          updatedAt: now,
        });
      }

      const deletedSubIds: string[] = [];
      for (const s of existingSubtasks) {
        if (deleteSubIdSet.has(s.id)) {
          deletedSubIds.push(s.id);
        } else if (toggleSubMap.has(s.id)) {
          toggledSubtasks.push({ ...s, isCompleted: toggleSubMap.get(s.id)!, updatedAt: now });
        }
      }

      const toggledMap = new Map(toggledSubtasks.map((s) => [s.id, s]));
      const tasksToUpsert = nextRecurringTask ? [updatedTask, nextRecurringTask] : [updatedTask];
      const subtasksToUpsert = [...toggledSubtasks, ...addedSubtasks];

      const updateOps: OfflineSyncOp[] = [{ type: 'upsert_tasks', tasks: tasksToUpsert }];
      if (subtasksToUpsert.length > 0) {
        updateOps.push({ type: 'upsert_subtasks', subtasks: subtasksToUpsert });
      }
      if (deletedSubIds.length > 0) {
        updateOps.push({ type: 'delete_subtasks', subtaskIds: deletedSubIds });
      }

      commitAndSync(
        (prev) => ({
          ...prev,
          tasks: nextRecurringTask
            ? [nextRecurringTask, ...prev.tasks.map((t) => (t.id === existing.id ? updatedTask : t))]
            : prev.tasks.map((t) => (t.id === existing.id ? updatedTask : t)),
          subtasks: [
            ...prev.subtasks
              .filter((s) => !deleteSubIdSet.has(s.id))
              .map((s) => toggledMap.get(s.id) || s),
            ...addedSubtasks,
          ],
        }),
        updateOps,
      );

      if (completionChanged && willComplete) {
        const msg = nextRecurringTask
          ? `已完成「${updatedTask.title}」，已安排下次日程（${formatRelativeDue(nextRecurringTask.dueDate, nextRecurringTask.dueTime)}）`
          : `已完成「${updatedTask.title}」`;
        showSnackbar(msg);
      } else {
        showSnackbar(`已更新「${updatedTask.title}」`);
      }
      return true;
    },
    [commitAndSync, showSnackbar],
  );

  const applyAiDeleteTaskAction = useCallback(
    (action: AiDeleteTaskAction): boolean => {
      const existing = dataRef.current.tasks.find((t) => t.id === action.taskId);
      if (!existing) {
        showSnackbar('该任务已不存在');
        return false;
      }
      deleteTask(existing.id);
      return true;
    },
    [deleteTask, showSnackbar],
  );

  const applyAiUpdateCourseAction = useCallback(
    (action: AiUpdateCourseAction): boolean => {
      const existing = dataRef.current.courses.find((c) => c.id === action.courseId);
      if (!existing) {
        showSnackbar('未找到对应课程，可能已被删除');
        return false;
      }
      const patch: Partial<Omit<CourseItem, 'id' | 'createdAt'>> = { ...action.patch };
      if (patch.startTime === '') patch.startTime = undefined;
      if (patch.endTime === '') patch.endTime = undefined;
      updateCourse(existing.id, patch);
      showSnackbar(`已更新课程《${patch.name || existing.name}》`);
      return true;
    },
    [updateCourse, showSnackbar],
  );

  const applyAiDeleteCourseAction = useCallback(
    (action: AiDeleteCourseAction): boolean => {
      const existing = dataRef.current.courses.find((c) => c.id === action.courseId);
      if (!existing) {
        showSnackbar('该课程已不存在');
        return false;
      }
      if (action.mode === 'remove_weeks' && action.removeWeeks && action.removeWeeks.length > 0) {
        removeCourseWeeks(existing.id, action.removeWeeks);
      } else {
        deleteCourse(existing.id);
      }
      return true;
    },
    [removeCourseWeeks, deleteCourse, showSnackbar],
  );

  const applyAiManageListAction = useCallback(
    (action: AiManageListAction): boolean => {
      if (action.operation === 'create' && action.name) {
        addList(action.name, action.color || '#1A73E8');
        showSnackbar(`已新建列表「${action.name}」`);
        return true;
      }
      if (action.operation === 'update' && action.listId) {
        const patch: Partial<Pick<TaskList, 'name' | 'color'>> = {};
        if (action.name) patch.name = action.name;
        if (action.color) patch.color = action.color;
        updateList(action.listId, patch);
        showSnackbar(`已更新列表「${action.name || action.originalName || ''}」`);
        return true;
      }
      if (action.operation === 'delete' && action.listId) {
        if (dataRef.current.lists.length <= 1) {
          showSnackbar('至少需要保留一个任务列表');
          return false;
        }
        deleteList(action.listId);
        return true;
      }
      return false;
    },
    [addList, updateList, deleteList, showSnackbar],
  );

  const applyAiUpdateTimetableSettingsAction = useCallback(
    (action: AiUpdateTimetableSettingsAction): boolean => {
      const cur = dataRef.current.timetableSettings;
      const next: TimetableSettings = {
        ...cur,
        semesterName: action.semesterName ?? cur.semesterName,
        semesterStartDate: action.semesterStartDate ?? cur.semesterStartDate,
        totalWeeks: action.totalWeeks ?? cur.totalWeeks,
        periods: action.periods && action.periods.length > 0 ? action.periods : cur.periods,
      };
      updateTimetableSettings(next);
      return true;
    },
    [updateTimetableSettings],
  );

  const applyAiUpdateAppPreferenceAction = useCallback(
    (action: AiUpdateAppPreferenceAction): boolean => {
      if (action.theme) setTheme(action.theme);
      if (action.mobileDockMode) setMobileDockMode(action.mobileDockMode);
      if (action.appIcon) setAppIcon(action.appIcon);
      if (typeof action.uiSoundEnabled === 'boolean') {
        setUiSoundEnabledState(action.uiSoundEnabled);
        setUiSoundEnabled(action.uiSoundEnabled);
      }
      showSnackbar('已应用新的外观与偏好设置');
      return true;
    },
    [setMobileDockMode, setAppIcon, showSnackbar],
  );

  const executeAiAction = useCallback(
    (action: AiAssistantAction): boolean => {
      switch (action.kind) {
        case 'reschedule_course':
          return applyAiRescheduleAction(action);
        case 'create_task':
          return applyAiCreateTaskAction(action);
        case 'update_task':
          return applyAiUpdateTaskAction(action);
        case 'delete_task':
          return applyAiDeleteTaskAction(action);
        case 'update_course':
          return applyAiUpdateCourseAction(action);
        case 'delete_course':
          return applyAiDeleteCourseAction(action);
        case 'manage_list':
          return applyAiManageListAction(action);
        case 'update_timetable_settings':
          return applyAiUpdateTimetableSettingsAction(action);
        case 'update_app_preference':
          return applyAiUpdateAppPreferenceAction(action);
        case 'batch_import_exams':
          return applyAiBatchExamsAction(action);
        case 'batch_import_courses':
          return applyAiBatchCoursesAction(action);
        default:
          return false;
      }
    },
    [
      applyAiRescheduleAction,
      applyAiCreateTaskAction,
      applyAiUpdateTaskAction,
      applyAiDeleteTaskAction,
      applyAiUpdateCourseAction,
      applyAiDeleteCourseAction,
      applyAiManageListAction,
      applyAiUpdateTimetableSettingsAction,
      applyAiUpdateAppPreferenceAction,
      applyAiBatchExamsAction,
      applyAiBatchCoursesAction,
    ],
  );

  // =========================================================================
  // Cloud Auth & Config & Backup
  // =========================================================================
  const saveCloudConfig = useCallback(
    (url: string, anonKey: string) => {
      const cfg = saveLocalSupabaseConfig(url, anonKey);
      switchSession(null);
      setSupabaseConfig(cfg);
      setSyncError(null);
      showSnackbar('云端地址已保存，请登录账号开启同步');
    },
    [showSnackbar, switchSession],
  );

  const resetCloudConfig = useCallback(() => {
    clearLocalSupabaseConfig();
    const envFallback = loadSupabaseConfig();
    setSupabaseConfig(envFallback);
    switchSession(null);
    setSyncError(null);
    setSyncState(envFallback ? 'disconnected' : 'local');
    showSnackbar('已切回本地模式');
  }, [showSnackbar, switchSession]);

  const formatCloudAuthError = useCallback((rawMessage: string): string => {
    const msg = rawMessage.toLowerCase();
    if (msg.includes('invalid login credentials')) {
      return '账号 ID 或密码不正确';
    }
    if (msg.includes('email not confirmed')) {
      return '账号未激活，请查收验证邮件';
    }
    if (msg.includes('user already registered')) {
      return '该账号 ID 已注册，请直接登录';
    }
    if (msg.includes('failed to fetch') || msg.includes('network') || msg.includes('load failed')) {
      return '无法连接云端，请检查网络';
    }
    if (msg.includes('rate limit') || msg.includes('too many requests')) {
      return '操作频繁，请稍后再试';
    }
    return rawMessage;
  }, []);

  const signInCloud = useCallback(
    async (account: string, password: string): Promise<string | null> => {
      if (!client) return '请先配置云端同步';
      const resolved = normalizeCloudAccount(account);
      if (!resolved.ok) return resolved.error;
      const { error } = await client.auth.signInWithPassword({ email: resolved.authEmail, password });
      if (error) return formatCloudAuthError(error.message);
      showSnackbar('已登录，同步中');
      return null;
    },
    [client, showSnackbar, formatCloudAuthError],
  );

  const signUpCloud = useCallback(
    async (account: string, password: string): Promise<{ error: string | null; needsConfirm: boolean }> => {
      if (!client) return { error: '请先配置云端同步', needsConfirm: false };
      const resolved = normalizeCloudAccount(account);
      if (!resolved.ok) return { error: resolved.error, needsConfirm: false };
      const redirectTo =
        typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin) && !window.location.hostname.includes('localhost')
          ? `${window.location.origin}${window.location.pathname}`
          : 'https://tiquinhogantinho19-tech.github.io/google-tasks-sync/';
      const { data: res, error } = await client.auth.signUp({
        email: resolved.authEmail,
        password,
        options: resolved.isUid ? undefined : { emailRedirectTo: redirectTo },
      });
      if (error) return { error: formatCloudAuthError(error.message), needsConfirm: false };
      const needsConfirm = !res.session;
      if (!needsConfirm) {
        showSnackbar('已注册并登录');
      }
      return { error: null, needsConfirm };
    },
    [client, showSnackbar, formatCloudAuthError],
  );

  const signOutCloud = useCallback(async () => {
    if (!client || !user || activeUserRef.current !== user) return;
    try {
      const { error } = await client.auth.signOut();
      if (error) throw error;
    } catch {
      if (activeUserRef.current !== user) return;
      const message = '退出失败，账号仍已登录。请检查网络后重试。';
      setSyncState('error');
      setSyncError(message);
      showSnackbar(message);
      return;
    }
    if (activeUserRef.current && activeUserRef.current !== user) return;
    clearLegacyUnscopedAiConfig();
    switchSession(null);
    setSyncState('disconnected');
    showSnackbar('已退出云端账号');
  }, [client, user, showSnackbar, switchSession]);

  const exportBackupJson = useCallback(() => {
    const payload = {
      exportedAt: nowIso(),
      app: 'google-tasks-sync',
      version: 2,
      data: scheduleSnapshot(dataRef.current),
    };
    const jsonText = JSON.stringify(payload, null, 2);
    const fileName = `tasks-timetable-backup-${getTodayYMD()}.json`;
    const mode = saveExportFile({
      fileName,
      content: jsonText,
      mimeType: 'application/json',
      onNativeResult: (res) => {
        if (res?.ok) showSnackbar('已保存备份文件到手机存储');
        else if (!res?.cancelled) showSnackbar(res?.error || '备份保存失败，请重试');
      },
    });
    if (mode === 'web') {
      showSnackbar('已导出完整备份（含任务与课表）');
    }
  }, [showSnackbar]);

  const exportCalendarIcs = useCallback(() => {
    const { icsText, eventCount } = buildScheduleIcs(dataRef.current, {
      includeCourses: true,
      includeTasks: true,
      alarmMinutes: 15,
    });
    if (eventCount === 0) {
      showSnackbar('当前没有可导出的课程或带日期的未完成日程');
      return;
    }
    const fileName = `tasks-schedule-${getTodayYMD()}.ics`;
    const mode = saveExportFile({
      fileName,
      content: icsText,
      mimeType: 'text/calendar;charset=utf-8',
      onNativeResult: (res) => {
        if (res?.ok) showSnackbar(`已导出 ${eventCount} 条日程到 .ics，可在系统日历中打开导入`);
        else if (!res?.cancelled) showSnackbar(res?.error || '导出日历失败，请重试');
      },
    });
    if (mode === 'web') {
      showSnackbar(`已导出 ${eventCount} 条日程 (.ics)，可直接导入系统日历`);
    }
  }, [showSnackbar]);

  const importBackupJson = useCallback(
    async (file: File): Promise<string | null> => {
      if (file.size > 10 * 1024 * 1024) {
        return '备份文件过大（上限 10MB），请确认文件是否正确';
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as { data?: Partial<AppDataSnapshot> } & Partial<AppDataSnapshot>;
        const rawSnapshot: Partial<AppDataSnapshot> = parsed.data ? parsed.data : parsed;
        if (!Array.isArray(rawSnapshot.lists) || !Array.isArray(rawSnapshot.tasks)) {
          return '文件格式不正确，请选择本应用导出的 JSON 备份';
        }
        if (activeUserRef.current !== user) return '账号已切换，请重新导入。';
        const safeSnapshot = normalizeSnapshot(rawSnapshot);

        if (isCloudActive && client && user) {
          setSyncState('syncing');
          const summary = await migrateSnapshotToCloud(client, user.id, safeSnapshot, dataRef.current);
          if (activeUserRef.current !== user) return '账号已切换，请在原账号中确认导入结果。';
          await refreshCloudData(false);
          const skipped = summary.skippedTasks + summary.skippedCourses;
          showSnackbar(
            skipped > 0
              ? `已合并 ${summary.addedTasks} 条任务与 ${summary.addedCourses} 门课（自动跳过 ${skipped} 项重复）`
              : `已导入并同步 ${summary.addedTasks} 条任务与 ${summary.addedCourses} 门课到云端`,
          );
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

  // Derived badge counts (auto-refreshes at local midnight via currentToday, zero 30s polling churn)
  const counts = useMemo(() => {
    const today = currentToday;
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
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

    const todayCoursesCount = getCoursesForDateSorted(
      today,
      data.courses,
      data.timetableSettings,
    ).filter((session) => session.endMinutes > nowMinutes).length;

    return {
      today: todayCount,
      scheduled: scheduledCount,
      starred: starredCount,
      all: activeTasks.length,
      todayCourses: todayCoursesCount,
      byList,
    };
  }, [currentToday, data.lists, data.tasks, data.courses, data.timetableSettings]);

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

    // UI Tactile Sound, Mobile Dock Layout, Reminders & App Icon
    uiSoundEnabled,
    toggleUiSound,
    reminderEnabled,
    toggleReminderEnabled,
    mobileDockMode,
    setMobileDockMode,
    appIcon,
    setAppIcon,

    // AI Assistant
    aiConfig,
    updateAiConfig,

    // Cloud & Sync state
    supabaseConfig,
    user,
    isCloudActive,
    syncState,
    syncError,
    lastSyncedAt,
    pendingOfflineCount,
    saveCloudConfig,
    resetCloudConfig,
    signInCloud,
    signUpCloud,
    signOutCloud,
    refreshCloudData,
    exportBackupJson,
    exportCalendarIcs,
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
    executeAiAction,
    updateTimetableSettings,
  };
}
