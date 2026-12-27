import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import type { CourseItem, TaskList } from './types';
import { useTasksApp } from './hooks/useTasksApp';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { TaskListView } from './components/TaskListView';
import { CalendarView } from './components/CalendarView';
import { TimetableView } from './components/TimetableView';
import { CourseEditModal, CoursePreviewModal } from './components/CourseModals';
import { ImportTimetableModal, type ImportTimetableMode } from './components/ImportTimetableModal';
import { ImportExamModal } from './components/ImportExamModal';
import { SmartScheduleQueryModal } from './components/SmartScheduleQueryModal';
import { CourseDedupeModal } from './components/CourseDedupeModal';
import { AiAssistantDrawer } from './components/AiAssistantDrawer';
import {
  AiTransitionOverlay,
  type AiStarOrigin,
  type AiTransitionPhase,
} from './components/AiTransitionOverlay';
import { TaskDetailPanel } from './components/TaskDetailPanel';
import { MobileNav, QuickAddSheet } from './components/MobileNav';
import { SyncModal } from './components/SyncModal';
import { ListModal } from './components/ListModal';
import { evaluateTaskTimeGuard, formatFullDateCN, getTodayYMD, type TaskTimeGuardResult } from './utils/date';
import { DEFAULT_PERIODS, getSemesterWeekForDate } from './utils/timetable';
import { hasAiApiKey } from './services/aiService';
import { playAiEnterSound, playAiExitSound } from './utils/uiSound';

export function App() {
  const app = useTasksApp();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [importModalState, setImportModalState] = useState<{
    open: boolean;
    mode: ImportTimetableMode;
  }>({ open: false, mode: 'file' });
  const [importExamOpen, setImportExamOpen] = useState(false);
  const [smartQueryOpen, setSmartQueryOpen] = useState(false);
  const [dedupeModalOpen, setDedupeModalOpen] = useState(false);
  const [aiDrawerTab, setAiDrawerTab] = useState<'chat' | 'config'>('chat');
  const [aiPhase, setAiPhase] = useState<AiTransitionPhase>('idle');
  const [aiDrawerVisible, setAiDrawerVisible] = useState(false);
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

  const handleGuardedToggleComplete = (taskId: string) => {
    const target = app.data.tasks.find((t) => t.id === taskId);
    if (!target) return;
    if (!target.isCompleted) {
      const guard = evaluateTaskTimeGuard(target, 'complete');
      if (guard.needsConfirm) {
        setTimeGuardDialog({ taskId, guard });
        return;
      }
    }
    app.toggleTaskComplete(taskId);
  };

  const handleGuardedDeleteTask = (taskId: string) => {
    const target = app.data.tasks.find((t) => t.id === taskId);
    if (!target) return;
    const guard = evaluateTaskTimeGuard(target, 'delete');
    if (guard.needsConfirm) {
      setTimeGuardDialog({ taskId, guard });
      return;
    }
    app.deleteTask(taskId);
  };
  const [listModalState, setListModalState] = useState<{ open: boolean; editing: TaskList | null }>({
    open: false,
    editing: null,
  });
  const [quickSheetOpen, setQuickSheetOpen] = useState(false);
  const [quickSheetDate, setQuickSheetDate] = useState<string | null>(null);
  const [focusQuickAddTrigger, setFocusQuickAddTrigger] = useState(0);
  const [emailVerifiedNotice, setEmailVerifiedNotice] = useState(false);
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

  // Native Android back-button / gesture handler (registered on window for Capacitor WebView)
  const nativeBackHandlerRef = useRef<() => boolean>(() => false);
  nativeBackHandlerRef.current = () => {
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
    if (importModalState.open) {
      setImportModalState((prev) => ({ ...prev, open: false }));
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
    const mobileSearchEl = document.querySelector('.topbar-search-wrap.mobile-open');
    if (mobileSearchEl || app.searchQuery.trim()) {
      const clearBtn = document.querySelector('.topbar-search-wrap .search-clear-btn') as HTMLElement | null;
      if (clearBtn) clearBtn.click();
      else app.setSearchQuery('');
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'Escape') {
        if (timeGuardDialog) setTimeGuardDialog(null);
        else if (courseInspect) setCourseInspect(null);
        else if (aiPhase === 'open' || aiPhase === 'entering') closeAiWithTransition();
        else if (dedupeModalOpen) setDedupeModalOpen(false);
        else if (smartQueryOpen) setSmartQueryOpen(false);
        else if (importExamOpen) setImportExamOpen(false);
        else if (importModalState.open) setImportModalState((prev) => ({ ...prev, open: false }));
        else if (syncModalOpen) setSyncModalOpen(false);
        else if (listModalState.open) setListModalState({ open: false, editing: null });
        else if (quickSheetOpen) setQuickSheetOpen(false);
        else if (app.selectedTaskId) app.setSelectedTaskId(null);
        return;
      }

      if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        const isSpecialView =
          app.activeView.kind === 'smart' &&
          (app.activeView.id === 'calendar' || app.activeView.id === 'timetable');
        if (window.innerWidth <= 768 || isSpecialView) {
          setQuickSheetDate(getTodayYMD());
          setQuickSheetOpen(true);
        } else {
          setFocusQuickAddTrigger((c) => c + 1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    timeGuardDialog,
    courseInspect,
    aiPhase,
    dedupeModalOpen,
    smartQueryOpen,
    importExamOpen,
    importModalState.open,
    syncModalOpen,
    listModalState.open,
    quickSheetOpen,
    app.selectedTaskId,
    app.activeView,
  ]);

  const handleToggleSidebar = () => {
    if (window.innerWidth <= 768) {
      setMobileDrawerOpen((o) => !o);
    } else {
      setSidebarCollapsed((c) => !c);
    }
  };

  const handleComposeClick = () => {
    const defaultDate =
      app.activeView.kind === 'smart' &&
      (app.activeView.id === 'today' || app.activeView.id === 'scheduled')
        ? getTodayYMD()
        : null;

    const isSpecialView =
      app.activeView.kind === 'smart' &&
      (app.activeView.id === 'calendar' || app.activeView.id === 'timetable');

    if (window.innerWidth <= 768 || isSpecialView) {
      setQuickSheetDate(defaultDate || getTodayYMD());
      setQuickSheetOpen(true);
    } else {
      setFocusQuickAddTrigger((c) => c + 1);
    }
  };

  const isCalendarView =
    !app.searchQuery.trim() && app.activeView.kind === 'smart' && app.activeView.id === 'calendar';
  const isTimetableView =
    !app.searchQuery.trim() && app.activeView.kind === 'smart' && app.activeView.id === 'timetable';

  const currentListId = app.activeView.kind === 'list' ? app.activeView.id : app.defaultListId;

  const todayBanner =
    app.remainingTodayCourses.length > 0 ? (
      <div className="today-classes-bar" aria-label="今日待上课程">
        <span className="today-classes-label">今日待上</span>
        <div className="today-courses-pills">
          {app.remainingTodayCourses.map((s) => (
            <button
              key={s.course.id}
              type="button"
              className="today-course-chip"
              onClick={() => openCoursePreview(s.course, getTodayYMD())}
            >
              <span className="list-dot" style={{ width: 6, height: 6, background: s.course.color }} />
              <span className="today-course-time">{s.startTime}</span>
              <strong>{s.course.name}</strong>
              {s.course.location && (
                <span className="today-course-loc">{s.course.location}</span>
              )}
            </button>
          ))}
        </div>
      </div>
    ) : null;

  return (
    <div className="app-shell">
      <TopBar
        theme={app.theme}
        appIcon={app.appIcon}
        onToggleTheme={app.toggleTheme}
        uiSoundEnabled={app.uiSoundEnabled}
        onToggleUiSound={app.toggleUiSound}
        onToggleSidebar={handleToggleSidebar}
        searchQuery={app.searchQuery}
        onSearchChange={app.setSearchQuery}
        syncState={app.syncState}
        user={app.user}
        aiConfigured={hasAiApiKey(app.aiConfig)}
        onOpenAi={(origin) => openAiWithTransition('chat', origin)}
        onOpenSyncModal={() => setSyncModalOpen(true)}
        onManualSync={() => app.refreshCloudData(false)}
      />

      <div className="app-body">
        <Sidebar
          collapsed={sidebarCollapsed}
          mobileOpen={mobileDrawerOpen}
          onCloseMobile={() => setMobileDrawerOpen(false)}
          activeView={app.activeView}
          onSelectView={(view) => {
            app.setActiveView(view);
            app.setSearchQuery('');
          }}
          lists={app.data.lists}
          counts={app.counts}
          onQuickCreate={handleComposeClick}
          onImportTimetable={(mode = 'file') => setImportModalState({ open: true, mode })}
          onOpenSmartQuery={() => setSmartQueryOpen(true)}
          onImportExams={() => setImportExamOpen(true)}
          onOpenNewList={() => setListModalState({ open: true, editing: null })}
          onEditList={(list) => setListModalState({ open: true, editing: list })}
        />

        <main className="main-paper">
          {isTimetableView ? (
            <TimetableView
              courses={app.data.courses}
              settings={app.data.timetableSettings}
              onAddCourse={app.addCourse}
              onUpdateCourse={app.updateCourse}
              onDeleteCourse={app.deleteCourse}
              onRemoveCourseWeeks={app.removeCourseWeeks}
              onUpdateSettings={app.updateTimetableSettings}
              onOpenImport={(mode = 'file') => setImportModalState({ open: true, mode })}
              onOpenSmartQuery={() => setSmartQueryOpen(true)}
              onOpenDedupe={() => setDedupeModalOpen(true)}
            />
          ) : isCalendarView ? (
            <CalendarView
              lists={app.data.lists}
              tasks={app.data.tasks}
              subtasks={app.data.subtasks}
              courses={app.data.courses}
              timetableSettings={app.data.timetableSettings}
              selectedTaskId={app.selectedTaskId}
              onSelectTask={(id) => app.setSelectedTaskId(id)}
              onToggleComplete={handleGuardedToggleComplete}
              onToggleStar={app.toggleTaskStar}
              onQuickAddForDate={(ymd) => {
                setQuickSheetDate(ymd);
                setQuickSheetOpen(true);
              }}
              onPreviewCourse={openCoursePreview}
              onJumpTimetable={() => app.setActiveView({ kind: 'smart', id: 'timetable' })}
              onOpenImportExams={() => setImportExamOpen(true)}
              onUpdateTimetableSettings={app.updateTimetableSettings}
            />
          ) : (
            <TaskListView
              activeView={app.activeView}
              lists={app.data.lists}
              tasks={app.data.tasks}
              subtasks={app.data.subtasks}
              courses={app.data.courses}
              timetableSettings={app.data.timetableSettings}
              availableTags={app.availableTags}
              defaultListId={app.defaultListId}
              selectedTaskId={app.selectedTaskId}
              searchQuery={app.searchQuery}
              sortMode={app.sortMode}
              focusQuickAddTrigger={focusQuickAddTrigger}
              todayBanner={todayBanner}
              onChangeSortMode={app.setSortMode}
              onSelectTask={(id) => app.setSelectedTaskId(id)}
              onAddTask={app.addTask}
              onCreateCustomTag={app.createCustomTag}
              onToggleComplete={handleGuardedToggleComplete}
              onToggleStar={app.toggleTaskStar}
              onReorderTasks={app.reorderTasks}
              onRescheduleOverdue={app.rescheduleOverdueToToday}
              onClearCompleted={app.clearCompletedTasks}
              onSelectView={(view) => {
                app.setActiveView(view);
                app.setSearchQuery('');
              }}
              viewCounts={{
                today: app.counts.today,
                all: app.counts.all,
                starred: app.counts.starred,
              }}
              onJumpScheduled={() => app.setActiveView({ kind: 'smart', id: 'all' })}
              onJumpTimetable={() => app.setActiveView({ kind: 'smart', id: 'timetable' })}
              onPreviewCourse={openCoursePreview}
              onEditCurrentList={(list) => setListModalState({ open: true, editing: list })}
            />
          )}
        </main>

        {app.selectedTask && !isTimetableView && (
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
        )}
      </div>

      <MobileNav
        activeView={app.activeView}
        aiPhase={aiPhase}
        dockMode={app.mobileDockMode}
        onSelectView={(view) => {
          if (aiPhase === 'open' || aiPhase === 'entering') {
            closeAiWithTransition();
          }
          app.setActiveView(view);
          app.setSearchQuery('');
        }}
        onOpenAi={(origin) => openAiWithTransition('chat', origin)}
        onOpenQuickAdd={() => {
          const defaultDate =
            app.activeView.kind === 'smart' &&
            (app.activeView.id === 'today' || app.activeView.id === 'scheduled')
              ? getTodayYMD()
              : null;
          setQuickSheetDate(defaultDate);
          setQuickSheetOpen(true);
        }}
      />

      <QuickAddSheet
        open={quickSheetOpen}
        lists={app.data.lists}
        availableTags={app.availableTags}
        defaultListId={currentListId}
        defaultDueDate={quickSheetDate}
        defaultStarred={app.activeView.kind === 'smart' && app.activeView.id === 'starred'}
        onCreateCustomTag={app.createCustomTag}
        onClose={() => setQuickSheetOpen(false)}
        onAdd={app.addTask}
      />

      {importModalState.open && (
        <ImportTimetableModal
          initialMode={importModalState.mode}
          courses={app.data.courses}
          settings={app.data.timetableSettings}
          aiConfig={app.aiConfig}
          onClose={() => setImportModalState((prev) => ({ ...prev, open: false }))}
          onImport={app.importCoursesBatch}
          onOpenAiSettings={() => {
            setImportModalState((prev) => ({ ...prev, open: false }));
            openAiWithTransition('config');
          }}
        />
      )}

      <ImportExamModal
        open={importExamOpen}
        lists={app.data.lists}
        courses={app.data.courses}
        settings={app.data.timetableSettings}
        aiConfig={app.aiConfig}
        onClose={() => setImportExamOpen(false)}
        onImportTasks={app.importExamTasksBatch}
        onUpdateSettings={app.updateTimetableSettings}
        onOpenAiSettings={() => {
          setImportExamOpen(false);
          openAiWithTransition('config');
        }}
      />

      <SmartScheduleQueryModal
        open={smartQueryOpen}
        existingCourses={app.data.courses}
        settings={app.data.timetableSettings}
        aiConfig={app.aiConfig}
        onClose={() => setSmartQueryOpen(false)}
        onImportCourses={(courses, replaceAll) => app.importCoursesBatch(courses, replaceAll)}
        onOpenAiSettings={() => {
          setSmartQueryOpen(false);
          openAiWithTransition('config');
        }}
      />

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

      <AiAssistantDrawer
        key={app.user?.id || 'local'}
        open={aiDrawerVisible}
        transitionPhase={aiPhase}
        initialTab={aiDrawerTab}
        data={app.data}
        aiConfig={app.aiConfig}
        cloudUserEmail={app.user?.email || null}
        mobileDockMode={app.mobileDockMode}
        onChangeMobileDockMode={app.setMobileDockMode}
        onUpdateAiConfig={app.updateAiConfig}
        onRefreshNextPlan={app.refreshAiNextPlan}
        onExecuteReschedule={app.applyAiRescheduleAction}
        onExecuteCreateTask={app.applyAiCreateTaskAction}
        onExecuteCreateTasksBatch={app.applyAiCreateTasksBatch}
        onExecuteBatchExams={app.applyAiBatchExamsAction}
        onExecuteBatchCourses={app.applyAiBatchCoursesAction}
        onExecuteAction={app.executeAiAction}
        onClose={closeAiWithTransition}
      />

      <AiTransitionOverlay phase={aiPhase} origin={aiStarOrigin} runId={aiFxRunId} />

      <SyncModal
        open={syncModalOpen}
        onClose={() => setSyncModalOpen(false)}
        supabaseConfig={app.supabaseConfig}
        user={app.user}
        syncState={app.syncState}
        syncError={app.syncError}
        lastSyncedAt={app.lastSyncedAt}
        onSaveConfig={app.saveCloudConfig}
        onResetConfig={app.resetCloudConfig}
        onSignIn={app.signInCloud}
        onSignUp={app.signUpCloud}
        onSignOut={app.signOutCloud}
        onManualSync={() => app.refreshCloudData(false)}
        onMigrateLocal={app.migrateLocalToCloud}
        onExportJson={app.exportBackupJson}
        onImportJson={app.importBackupJson}
        mobileDockMode={app.mobileDockMode}
        onChangeMobileDockMode={app.setMobileDockMode}
        appIcon={app.appIcon}
        onChangeAppIcon={app.setAppIcon}
      />

      {/* Course Preview -> Edit Modal triggered from Home / Today Banner / Calendar (no forced timetable jump) */}
      {courseInspect && (() => {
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
                app.setActiveView({ kind: 'smart', id: 'timetable' });
              }}
            />
          );
        }

        return (
          <CourseEditModal
            editing={liveCourse}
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

      <ListModal
        open={listModalState.open}
        editingList={listModalState.editing}
        canDelete={app.data.lists.length > 1}
        onClose={() => setListModalState({ open: false, editing: null })}
        onSave={(name, color) => {
          if (listModalState.editing) {
            app.updateList(listModalState.editing.id, { name, color });
          } else {
            app.addList(name, color);
          }
        }}
        onDelete={(listId) => app.deleteList(listId)}
      />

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
                邮箱验证成功
              </h3>
            </div>
            <div className="modal-body" style={{ gap: 8 }}>
              <p className="time-guard-reason">
                你的账号已激活完成！现在可以直接在这里使用网页版，或者切回手机 / 电脑「日程清单」客户端登录同步。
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
