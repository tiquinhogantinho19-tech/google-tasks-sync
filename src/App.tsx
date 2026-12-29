import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import type { ActiveView, CourseItem, TaskList } from './types';
import { useTasksApp } from './hooks/useTasksApp';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { TaskListView } from './components/TaskListView';
import {
  AiTransitionOverlay,
  type AiStarOrigin,
  type AiTransitionPhase,
} from './components/AiTransitionOverlay';
import { MobileNav } from './components/MobileNav';
import { QuickAddSheet } from './components/QuickAddSheet';
import { UpcomingReminderBar } from './components/UpcomingReminderBar';
import { evaluateTaskTimeGuard, formatFullDateCN, getTodayYMD, type TaskTimeGuardResult } from './utils/date';
import { DEFAULT_PERIODS, getSemesterWeekForDate } from './utils/timetable';
import { hasAiApiKey } from './services/aiConfigStore';
import {
  consumeNativeSharedImport,
  type NativeSharedPayload,
} from './utils/campusPortal';
import { playAiEnterSound, playAiExitSound } from './utils/uiSound';

const CalendarView = lazy(() =>
  import('./components/CalendarView').then((m) => ({ default: m.CalendarView })),
);
const TimetableView = lazy(() =>
  import('./components/TimetableView').then((m) => ({ default: m.TimetableView })),
);
const TaskDetailPanel = lazy(() =>
  import('./components/TaskDetailPanel').then((m) => ({ default: m.TaskDetailPanel })),
);
const CourseEditModal = lazy(() =>
  import('./components/CourseModals').then((m) => ({ default: m.CourseEditModal })),
);
const CoursePreviewModal = lazy(() =>
  import('./components/CourseModals').then((m) => ({ default: m.CoursePreviewModal })),
);
const ImportTimetableModal = lazy(() =>
  import('./components/ImportTimetableModal').then((m) => ({ default: m.ImportTimetableModal })),
);
const ImportExamModal = lazy(() =>
  import('./components/ImportExamModal').then((m) => ({ default: m.ImportExamModal })),
);
const SmartScheduleQueryModal = lazy(() =>
  import('./components/SmartScheduleQueryModal').then((m) => ({ default: m.SmartScheduleQueryModal })),
);
const CourseDedupeModal = lazy(() =>
  import('./components/CourseDedupeModal').then((m) => ({ default: m.CourseDedupeModal })),
);
const AiAssistantDrawer = lazy(() =>
  import('./components/AiAssistantDrawer').then((m) => ({ default: m.AiAssistantDrawer })),
);
const SyncModal = lazy(() =>
  import('./components/SyncModal').then((m) => ({ default: m.SyncModal })),
);
const ListModal = lazy(() =>
  import('./components/ListModal').then((m) => ({ default: m.ListModal })),
);

export function App() {
  const app = useTasksApp();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [mobileLayout, setMobileLayout] = useState(() => window.matchMedia('(max-width: 768px)').matches);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 768px)');
    const onChange = () => {
      setMobileLayout(media.matches);
      setMobileDrawerOpen(false);
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importExamOpen, setImportExamOpen] = useState(false);
  const [smartQueryOpen, setSmartQueryOpen] = useState(false);
  const [dedupeModalOpen, setDedupeModalOpen] = useState(false);
  const [aiDrawerTab, setAiDrawerTab] = useState<'chat' | 'config'>('chat');
  const [aiPhase, setAiPhase] = useState<AiTransitionPhase>('idle');
  const [aiDrawerVisible, setAiDrawerVisible] = useState(false);
  const [aiEverOpened, setAiEverOpened] = useState(false);
  const [aiFxRunId, setAiFxRunId] = useState(0);
  const [aiStarOrigin, setAiStarOrigin] = useState<AiStarOrigin>({
    x: 300,
    y: 780,
    size: 20,
  });
  const aiTimersRef = useRef<number[]>([]);

  const clearAiTimers = () => {
    for (const id of aiTimersRef.current) {
      window.clearTimeout(id);
    }
    aiTimersRef.current = [];
  };

  useEffect(() => () => clearAiTimers(), []);

  const measureLiveAiOrigin = (explicit?: AiStarOrigin): AiStarOrigin => {
    if (explicit && Number.isFinite(explicit.x) && Number.isFinite(explicit.y)) {
      return explicit;
    }
    const candidates = [
      document.querySelector('[data-ai-star-anchor="active"]') as HTMLElement | null,
      document.querySelector('[data-ai-star-anchor="desktop"]') as HTMLElement | null,
    ];
    for (const el of candidates) {
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const computedColor = window.getComputedStyle(el).color;
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          size: Math.max(16, Math.min(28, Math.round(Math.min(rect.width, rect.height) || 20))),
          defaultColor: computedColor || undefined,
        };
      }
    }
    return {
      x: Math.max(40, window.innerWidth - 52),
      y: Math.max(40, window.innerHeight - 44),
      size: 20,
    };
  };

  const openAiWithTransition = (tab: 'chat' | 'config' = 'chat', origin?: AiStarOrigin) => {
    setAiDrawerTab(tab);
    setAiEverOpened(true);
    if (aiPhase === 'open' || aiPhase === 'entering') {
      return;
    }
    clearAiTimers();
    const resolvedOrigin = measureLiveAiOrigin(origin);
    setAiStarOrigin(resolvedOrigin);
    setAiFxRunId((n) => n + 1);
    setAiPhase('entering');
    setAiDrawerVisible(false);
    playAiEnterSound();

    // Mount AI drawer invisibly during the solid-blue curtain hold (265..345ms) so
    // zero React/WebView layout happens while the star is expanding!
    const tReveal = window.setTimeout(() => {
      setAiDrawerVisible(true);
    }, 280);
    // Finish once the solid-blue curtain completes its pure GPU opacity fade-out
    const tDone = window.setTimeout(() => {
      setAiPhase('open');
    }, 530);
    aiTimersRef.current = [tReveal, tDone];
  };

  const closeAiWithTransition = () => {
    if (aiPhase === 'idle' || aiPhase === 'exiting') return;
    clearAiTimers();
    // Re-measure live anchor so if dock mode changed in Settings, star shrinks into the NEW button!
    const resolvedOrigin = measureLiveAiOrigin();
    setAiStarOrigin(resolvedOrigin);
    setAiFxRunId((n) => n + 1);
    setAiPhase('exiting');
    playAiExitSound();

    // Unmount AI drawer invisibly during the solid-blue curtain hold (135..205ms) so
    // the reverse star contraction runs at 120fps with an idle main thread!
    const tHide = window.setTimeout(() => {
      setAiDrawerVisible(false);
    }, 150);
    // Clean handoff back to resting dock icon once blue -> default fade completes
    const tDone = window.setTimeout(() => {
      setAiPhase('idle');
    }, 530);
    aiTimersRef.current = [tHide, tDone];
  };
  const [timeGuardDialog, setTimeGuardDialog] = useState<{
    taskId: string;
    guard: TaskTimeGuardResult;
  } | null>(null);

  const tasksRef = useRef(app.data.tasks);
  tasksRef.current = app.data.tasks;

  const handleGuardedToggleComplete = useCallback(
    (taskId: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (!target) return;
      if (!target.isCompleted) {
        const guard = evaluateTaskTimeGuard(target, 'complete');
        if (guard.needsConfirm) {
          setTimeGuardDialog({ taskId, guard });
          return;
        }
      }
      app.toggleTaskComplete(taskId);
    },
    [app.toggleTaskComplete],
  );

  const handleGuardedDeleteTask = useCallback(
    (taskId: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (!target) return;
      const guard = evaluateTaskTimeGuard(target, 'delete');
      if (guard.needsConfirm) {
        setTimeGuardDialog({ taskId, guard });
        return;
      }
      app.deleteTask(taskId);
    },
    [app.deleteTask],
  );
  const [listModalState, setListModalState] = useState<{ open: boolean; editing: TaskList | null }>({
    open: false,
    editing: null,
  });
  const [quickSheetOpen, setQuickSheetOpen] = useState(false);
  const [quickSheetDate, setQuickSheetDate] = useState<string | null>(null);
  const [quickSheetTag, setQuickSheetTag] = useState('');
  const [emailVerifiedNotice, setEmailVerifiedNotice] = useState(false);
  const [pendingSharedImport, setPendingSharedImport] = useState<NativeSharedPayload | null>(null);
  const [courseInspect, setCourseInspect] = useState<{
    mode: 'preview' | 'edit';
    course: CourseItem;
    dateYmd?: string;
  } | null>(null);

  const openCoursePreview = (course: CourseItem, dateYmd?: string) => {
    setCourseInspect({ mode: 'preview', course, dateYmd });
  };

  useEffect(() => {
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    if (/(?:^|[#&?])type=(?:signup|email|magiclink)\b/i.test(hash + '&' + search)) {
      setEmailVerifiedNotice(true);
    }
  }, []);

  // Receive images / links shared into the Android app via system share sheet (e.g. screenshot -> Share -> 日程清单)
  useEffect(() => {
    const pickUpSharedPayload = () => {
      const payload = consumeNativeSharedImport();
      if (!payload) return;
      setPendingSharedImport(payload);
      app.setActiveView({ kind: 'smart', id: 'timetable' });
      setImportExamOpen(false);
      setSmartQueryOpen(false);
      setDedupeModalOpen(false);
      setImportModalOpen(true);
    };
    const win = window as Window & { __onNativeSharedImportReady?: () => void };
    win.__onNativeSharedImportReady = pickUpSharedPayload;
    pickUpSharedPayload();
    return () => {
      if (win.__onNativeSharedImportReady === pickUpSharedPayload) {
        delete win.__onNativeSharedImportReady;
      }
    };
  }, [app.setActiveView]);

  // Native Android back-button / gesture handler (registered on window for Capacitor WebView)
  const nativeBackHandlerRef = useRef<() => boolean>(() => false);
  nativeBackHandlerRef.current = () => {
    const firstWeek = document.querySelector<HTMLElement>('.first-week-backdrop');
    if (firstWeek) {
      firstWeek.click();
      return true;
    }
    if (timeGuardDialog) {
      setTimeGuardDialog(null);
      return true;
    }
    if (courseInspect) {
      setCourseInspect(null);
      return true;
    }
    if (aiPhase === 'open' || aiPhase === 'entering') {
      closeAiWithTransition();
      return true;
    }
    if (dedupeModalOpen) {
      setDedupeModalOpen(false);
      return true;
    }
    if (smartQueryOpen) {
      setSmartQueryOpen(false);
      return true;
    }
    if (importExamOpen) {
      setImportExamOpen(false);
      return true;
    }
    if (importModalOpen) {
      setImportModalOpen(false);
      return true;
    }
    if (syncModalOpen) {
      setSyncModalOpen(false);
      return true;
    }
    if (listModalState.open) {
      setListModalState({ open: false, editing: null });
      return true;
    }
    if (quickSheetOpen) {
      setQuickSheetOpen(false);
      return true;
    }

    // Close any child-level modal (e.g. CourseEditModal, TimetableSettingsModal, FirstWeekModal) or popover menu
    const openMenus = document.querySelectorAll('.g-menu');
    if (openMenus.length > 0) {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return true;
    }
    const openBackdrops = document.querySelectorAll('.modal-backdrop');
    if (openBackdrops.length > 0) {
      (openBackdrops[openBackdrops.length - 1] as HTMLElement).click();
      return true;
    }

    if (mobileDrawerOpen) {
      setMobileDrawerOpen(false);
      return true;
    }
    if (app.selectedTaskId) {
      app.setSelectedTaskId(null);
      return true;
    }
    if (mobileSearchOpen || app.searchQuery.trim()) {
      setMobileSearchOpen(false);
      app.setSearchQuery('');
      return true;
    }
    if (!(app.activeView.kind === 'smart' && app.activeView.id === 'today')) {
      app.setActiveView({ kind: 'smart', id: 'today' });
      return true;
    }
    return false;
  };

  useEffect(() => {
    const win = window as unknown as { __handleNativeBack?: () => boolean };
    win.__handleNativeBack = () => nativeBackHandlerRef.current();
    return () => {
      delete win.__handleNativeBack;
    };
  }, []);

  const keydownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keydownHandlerRef.current = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      if (document.querySelector('.g-menu')) return;
      const childDialog = document.querySelector<HTMLElement>('.first-week-backdrop, .timetable-root .modal-backdrop');
      if (childDialog) childDialog.click();
      else if (timeGuardDialog) setTimeGuardDialog(null);
      else if (courseInspect) setCourseInspect(null);
      else if (aiPhase === 'open' || aiPhase === 'entering') closeAiWithTransition();
      else if (dedupeModalOpen) setDedupeModalOpen(false);
      else if (smartQueryOpen) setSmartQueryOpen(false);
      else if (importExamOpen) setImportExamOpen(false);
      else if (importModalOpen) setImportModalOpen(false);
      else if (syncModalOpen) setSyncModalOpen(false);
      else if (listModalState.open) setListModalState({ open: false, editing: null });
      else if (quickSheetOpen) setQuickSheetOpen(false);
      else if (mobileDrawerOpen) setMobileDrawerOpen(false);
      else if (app.selectedTaskId) app.setSelectedTaskId(null);
      else if (mobileSearchOpen || app.searchQuery) {
        app.setSearchQuery('');
        setMobileSearchOpen(false);
      }
      return;
    }

    if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'n' || e.key === 'N')) {
      if (document.querySelector('[role="dialog"], .modal-backdrop, .g-menu, .sidebar.mobile-open')) return;
      e.preventDefault();
      const trigger = document.querySelector<HTMLButtonElement>('[data-new-task]');
      if (trigger) trigger.click();
      else openTaskSheet(getTodayYMD());
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keydownHandlerRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleToggleSidebar = () => {
    if (mobileLayout) {
      setMobileDrawerOpen((o) => !o);
    } else {
      setSidebarCollapsed((c) => !c);
    }
  };

  function selectView(view: ActiveView) {
    if (aiPhase === 'open' || aiPhase === 'entering') closeAiWithTransition();
    setMobileSearchOpen(false);
    app.setSearchQuery('');
    app.setSelectedTaskId(null);
    app.setActiveView(view);
  }

  function openTaskSheet(date: string | null, tag = '') {
    setQuickSheetDate(date);
    setQuickSheetTag(tag);
    setQuickSheetOpen(true);
  }

  const isCalendarView =
    !app.searchQuery.trim() && app.activeView.kind === 'smart' && app.activeView.id === 'calendar';
  const isTimetableView =
    !app.searchQuery.trim() && app.activeView.kind === 'smart' && app.activeView.id === 'timetable';

  const currentListId = app.activeView.kind === 'list' ? app.activeView.id : app.defaultListId;

  return (
    <div className="app-shell" data-dock={app.mobileDockMode}>
      <TopBar
        appIcon={app.appIcon}
        onToggleSidebar={handleToggleSidebar}
        sidebarExpanded={mobileLayout ? mobileDrawerOpen : !sidebarCollapsed}
        searchQuery={app.searchQuery}
        mobileSearchOpen={mobileLayout && (mobileSearchOpen || !!app.searchQuery)}
        onMobileSearchChange={setMobileSearchOpen}
        onSearchChange={app.setSearchQuery}
        syncState={app.syncState}
        user={app.user}
        aiConfigured={hasAiApiKey(app.aiConfig)}
        onOpenAi={(origin) => openAiWithTransition('chat', origin)}
        onOpenSyncModal={() => setSyncModalOpen(true)}
      />

      <div className="app-body">
        <Sidebar
          collapsed={sidebarCollapsed}
          mobileOpen={mobileDrawerOpen}
          onCloseMobile={() => setMobileDrawerOpen(false)}
          activeView={app.activeView}
          onSelectView={selectView}
          lists={app.data.lists}
          counts={app.counts}
          onOpenNewList={() => setListModalState({ open: true, editing: null })}
          onEditList={(list) => setListModalState({ open: true, editing: list })}
        />

        <main className="main-paper">
          <UpcomingReminderBar
            enabled={app.reminderEnabled}
            courses={app.data.courses}
            tasks={app.data.tasks}
            timetableSettings={app.data.timetableSettings}
            onOpenTimetable={() => selectView({ kind: 'smart', id: 'timetable' })}
            onSelectTask={app.setSelectedTaskId}
          />
          {isTimetableView ? (
            <Suspense fallback={null}>
              <TimetableView
                courses={app.data.courses}
                settings={app.data.timetableSettings}
                onAddCourse={app.addCourse}
                onUpdateCourse={app.updateCourse}
                onDeleteCourse={app.deleteCourse}
                onRemoveCourseWeeks={app.removeCourseWeeks}
                onUpdateSettings={app.updateTimetableSettings}
                onOpenImport={() => setImportModalOpen(true)}
                onOpenSmartQuery={() => setSmartQueryOpen(true)}
                onOpenDedupe={() => setDedupeModalOpen(true)}
                onExportIcs={app.exportCalendarIcs}
              />
            </Suspense>
          ) : isCalendarView ? (
            <Suspense fallback={null}>
              <CalendarView
                lists={app.data.lists}
                tasks={app.data.tasks}
                subtasks={app.data.subtasks}
                courses={app.data.courses}
                timetableSettings={app.data.timetableSettings}
                selectedTaskId={app.selectedTaskId}
                onSelectTask={app.setSelectedTaskId}
                onToggleComplete={handleGuardedToggleComplete}
                onToggleStar={app.toggleTaskStar}
                onQuickAddForDate={openTaskSheet}
                onPreviewCourse={openCoursePreview}
                onJumpTimetable={() => selectView({ kind: 'smart', id: 'timetable' })}
                onOpenImportExams={() => setImportExamOpen(true)}
                onUpdateTimetableSettings={app.updateTimetableSettings}
              />
            </Suspense>
          ) : (
            <TaskListView
              key={app.searchQuery.trim() ? 'search' : `${app.activeView.kind}-${app.activeView.id}`}
              activeView={app.activeView}
              lists={app.data.lists}
              tasks={app.data.tasks}
              subtasks={app.data.subtasks}
              courses={app.data.courses}
              timetableSettings={app.data.timetableSettings}
              availableTags={app.availableTags}
              selectedTaskId={app.selectedTaskId}
              searchQuery={app.searchQuery}
              sortMode={app.sortMode}
              onQuickAdd={openTaskSheet}
              onChangeSortMode={app.setSortMode}
              onSelectTask={app.setSelectedTaskId}
              onCreateCustomTag={app.createCustomTag}
              onToggleComplete={handleGuardedToggleComplete}
              onToggleStar={app.toggleTaskStar}
              onReorderTasks={app.reorderTasks}
              onRescheduleOverdue={app.rescheduleOverdueToToday}
              onClearCompleted={app.clearCompletedTasks}
              onPreviewCourse={openCoursePreview}
              onEditCurrentList={(list) => setListModalState({ open: true, editing: list })}
            />
          )}
        </main>

        {app.selectedTask && !isTimetableView && (
          <Suspense fallback={null}>
            <TaskDetailPanel
              task={app.selectedTask}
              subtasks={app.selectedTaskSubtasks}
              lists={app.data.lists}
              availableTags={app.availableTags}
              onClose={() => app.setSelectedTaskId(null)}
              onUpdateTask={app.updateTask}
              onCreateCustomTag={app.createCustomTag}
              onDeleteCustomTag={app.deleteCustomTag}
              onToggleComplete={handleGuardedToggleComplete}
              onDeleteTask={handleGuardedDeleteTask}
              onAddSubtask={app.addSubtask}
              onUpdateSubtask={app.updateSubtask}
              onDeleteSubtask={app.deleteSubtask}
            />
          </Suspense>
        )}
      </div>

      <MobileNav
        activeView={app.activeView}
        aiPhase={aiPhase}
        dockMode={app.mobileDockMode}
        onSelectView={selectView}
        onOpenAi={(origin) => openAiWithTransition('chat', origin)}
      />

      <QuickAddSheet
        open={quickSheetOpen}
        lists={app.data.lists}
        availableTags={app.availableTags}
        defaultListId={currentListId}
        defaultDueDate={quickSheetDate}
        defaultTag={quickSheetTag}
        defaultStarred={app.activeView.kind === 'smart' && app.activeView.id === 'starred'}
        onCreateCustomTag={app.createCustomTag}
        onClose={() => setQuickSheetOpen(false)}
        onAdd={app.addTask}
      />

      {importModalOpen && (
        <Suspense fallback={null}>
          <ImportTimetableModal
            suspended={aiDrawerVisible}
            courses={app.data.courses}
            settings={app.data.timetableSettings}
            aiConfig={app.aiConfig}
            initialSharedPayload={pendingSharedImport}
            onConsumedSharedPayload={() => setPendingSharedImport(null)}
            onClose={() => setImportModalOpen(false)}
            onImport={app.importCoursesBatch}
            onOpenAiSettings={() => openAiWithTransition('config')}
          />
        </Suspense>
      )}

      {importExamOpen && (
        <Suspense fallback={null}>
          <ImportExamModal
            open={!aiDrawerVisible}
            lists={app.data.lists}
            courses={app.data.courses}
            settings={app.data.timetableSettings}
            aiConfig={app.aiConfig}
            onClose={() => setImportExamOpen(false)}
            onImportTasks={app.importExamTasksBatch}
            onUpdateSettings={app.updateTimetableSettings}
            onOpenAiSettings={() => openAiWithTransition('config')}
          />
        </Suspense>
      )}

      {smartQueryOpen && (
        <Suspense fallback={null}>
          <SmartScheduleQueryModal
            open={!aiDrawerVisible}
            existingCourses={app.data.courses}
            settings={app.data.timetableSettings}
            aiConfig={app.aiConfig}
            onClose={() => setSmartQueryOpen(false)}
            onImportCourses={(courses, replaceAll) => app.importCoursesBatch(courses, replaceAll)}
            onOpenAiSettings={() => openAiWithTransition('config')}
          />
        </Suspense>
      )}

      {dedupeModalOpen && (
        <Suspense fallback={null}>
          <CourseDedupeModal
            open={dedupeModalOpen}
            courses={app.data.courses}
            aiConfig={app.aiConfig}
            onClose={() => setDedupeModalOpen(false)}
            onApplyPlan={app.applyCourseDedupePlan}
            onOpenAiSettings={() => {
              setDedupeModalOpen(false);
              openAiWithTransition('config');
            }}
          />
        </Suspense>
      )}

      {aiEverOpened && (
        <Suspense fallback={null}>
          <AiAssistantDrawer
            key={app.user?.id || 'local'}
            open={aiDrawerVisible}
            transitionPhase={aiPhase}
            initialTab={aiDrawerTab}
            chatScopeId={app.user?.id || null}
            data={app.data}
            aiConfig={app.aiConfig}
            cloudUserEmail={app.user?.email || null}
            onUpdateAiConfig={app.updateAiConfig}
            onExecuteCreateTask={app.applyAiCreateTaskAction}
            onExecuteCreateTasksBatch={app.applyAiCreateTasksBatch}
            onExecuteAction={app.executeAiAction}
            onClose={closeAiWithTransition}
          />
        </Suspense>
      )}

      <AiTransitionOverlay phase={aiPhase} origin={aiStarOrigin} runId={aiFxRunId} />

      {syncModalOpen && (
        <Suspense fallback={null}>
          <SyncModal
            open={syncModalOpen}
            theme={app.theme}
            onToggleTheme={app.toggleTheme}
            uiSoundEnabled={app.uiSoundEnabled}
            onToggleUiSound={app.toggleUiSound}
            reminderEnabled={app.reminderEnabled}
            onToggleReminder={app.toggleReminderEnabled}
            onClose={() => setSyncModalOpen(false)}
            supabaseConfig={app.supabaseConfig}
            user={app.user}
            syncState={app.syncState}
            syncError={app.syncError}
            lastSyncedAt={app.lastSyncedAt}
            pendingOfflineCount={app.pendingOfflineCount}
            onSaveConfig={app.saveCloudConfig}
            onResetConfig={app.resetCloudConfig}
            onSignIn={app.signInCloud}
            onSignUp={app.signUpCloud}
            onSignOut={app.signOutCloud}
            onManualSync={() => app.refreshCloudData(false)}
            onMigrateLocal={app.migrateLocalToCloud}
            onExportJson={app.exportBackupJson}
            onExportIcs={app.exportCalendarIcs}
            onImportJson={app.importBackupJson}
            mobileDockMode={app.mobileDockMode}
            onChangeMobileDockMode={app.setMobileDockMode}
            appIcon={app.appIcon}
            onChangeAppIcon={app.setAppIcon}
          />
        </Suspense>
      )}

      {/* Course Preview -> Edit Modal triggered from Home / Today Banner / Calendar (no forced timetable jump) */}
      {courseInspect && (
        <Suspense fallback={null}>
          {(() => {
            const liveCourse =
              app.data.courses.find((c) => c.id === courseInspect.course.id) || courseInspect.course;
            const refDate = courseInspect.dateYmd || getTodayYMD();
            const contextWeek = Math.max(
              1,
              Math.min(
                app.data.timetableSettings.totalWeeks,
                getSemesterWeekForDate(refDate, app.data.timetableSettings),
              ),
            );
            const rawPeriods =
              app.data.timetableSettings.periods.length > 0
                ? app.data.timetableSettings.periods
                : DEFAULT_PERIODS;
            const maxP = Math.max(rawPeriods.length, liveCourse.endPeriod, 1);
            const periods = Array.from({ length: Math.min(14, maxP) }, (_, idx) => {
              const p = idx + 1;
              return rawPeriods.find((item) => item.period === p) || { period: p, start: '', end: '' };
            });

            if (courseInspect.mode === 'preview') {
              return (
                <CoursePreviewModal
                  course={liveCourse}
                  settings={app.data.timetableSettings}
                  contextWeek={contextWeek}
                  contextDateLabel={courseInspect.dateYmd ? formatFullDateCN(courseInspect.dateYmd) : undefined}
                  onClose={() => setCourseInspect(null)}
                  onEdit={() =>
                    setCourseInspect((prev) => (prev ? { ...prev, mode: 'edit', course: liveCourse } : null))
                  }
                  onOpenTimetable={() => {
                    setCourseInspect(null);
                    selectView({ kind: 'smart', id: 'timetable' });
                  }}
                />
              );
            }

            return (
              <CourseEditModal
                editing={liveCourse}
                existingCourses={app.data.courses}
                viewWeek={contextWeek}
                periods={periods}
                defaultDay={liveCourse.dayOfWeek}
                defaultPeriod={liveCourse.startPeriod}
                onClose={() => setCourseInspect(null)}
                onSave={(input) => {
                  app.updateCourse(liveCourse.id, input);
                }}
                onRemoveSingleWeek={(weekNum) => {
                  app.removeCourseWeeks(liveCourse.id, [weekNum]);
                  setCourseInspect(null);
                }}
                onDelete={() => {
                  app.deleteCourse(liveCourse.id);
                  setCourseInspect(null);
                }}
              />
            );
          })()}
        </Suspense>
      )}

      {listModalState.open && (
        <Suspense fallback={null}>
          <ListModal
            open={listModalState.open}
            editingList={listModalState.editing}
            canDelete={app.data.lists.length > 1}
            onClose={() => setListModalState({ open: false, editing: null })}
            onSave={(name, color) => {
              if (listModalState.editing) {
                app.updateList(listModalState.editing.id, { name, color });
              } else {
                setMobileDrawerOpen(false);
                setMobileSearchOpen(false);
                app.setSelectedTaskId(null);
                app.setSearchQuery('');
                app.addList(name, color);
              }
            }}
            onDelete={(listId) => app.deleteList(listId)}
          />
        </Suspense>
      )}

      {timeGuardDialog && (
        <div
          className="modal-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="time-guard-title"
          onClick={() => setTimeGuardDialog(null)}
        >
          <div
            className="modal-card time-guard-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header" style={{ paddingBottom: 6 }}>
              <h3 id="time-guard-title" className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className={`time-guard-icon ${timeGuardDialog.guard.intent}`}>
                  <Clock size={16} />
                </span>
                {timeGuardDialog.guard.title}
              </h3>
            </div>
            <div className="modal-body" style={{ gap: 10 }}>
              <p className="time-guard-reason">{timeGuardDialog.guard.reason}</p>
              <div className="time-guard-compare">
                <span>当前：{timeGuardDialog.guard.currentLabel}</span>
                <span>·</span>
                <strong>{timeGuardDialog.guard.targetLabel}</strong>
              </div>
            </div>
            <div className="modal-footer" style={{ borderTop: 'none', paddingTop: 4 }}>
              <button
                type="button"
                className={
                  timeGuardDialog.guard.intent === 'delete'
                    ? 'btn-text btn-danger-text'
                    : 'btn-text'
                }
                onClick={() => {
                  const { taskId, guard } = timeGuardDialog;
                  setTimeGuardDialog(null);
                  if (guard.intent === 'delete') app.deleteTask(taskId);
                  else app.toggleTaskComplete(taskId);
                }}
              >
                {timeGuardDialog.guard.intent === 'delete' ? '确认删除' : '确认已完成'}
              </button>
              <button
                type="button"
                className="btn-primary"
                autoFocus
                onClick={() => setTimeGuardDialog(null)}
              >
                保留任务
              </button>
            </div>
          </div>
        </div>
      )}

      {emailVerifiedNotice && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setEmailVerifiedNotice(false)}
        >
          <div
            className="modal-card time-guard-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header" style={{ paddingBottom: 6 }}>
              <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={20} color="var(--success)" />
                账号已激活
              </h3>
            </div>
            <div className="modal-body" style={{ gap: 8 }}>
              <p className="time-guard-reason">
                账号已完成验证，现在可以登录同步。
              </p>
            </div>
            <div className="modal-footer" style={{ borderTop: 'none', paddingTop: 4 }}>
              <button
                type="button"
                className="btn-primary"
                autoFocus
                onClick={() => setEmailVerifiedNotice(false)}
              >
                知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {app.snackbar && (
        <div className="snackbar" role="status" aria-live="polite">
          <span>{app.snackbar.text}</span>
          {app.snackbar.actionLabel && app.snackbar.onAction && (
            <button
              type="button"
              className="snackbar-action"
              onClick={() => {
                app.snackbar?.onAction?.();
                app.dismissSnackbar();
              }}
            >
              {app.snackbar.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
