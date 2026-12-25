import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import type { TaskList } from './types';
import { useTasksApp } from './hooks/useTasksApp';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { TaskListView } from './components/TaskListView';
import { CalendarView } from './components/CalendarView';
import { TimetableView } from './components/TimetableView';
import { ImportTimetableModal } from './components/ImportTimetableModal';
import { ImportExamModal } from './components/ImportExamModal';
import { SmartScheduleQueryModal } from './components/SmartScheduleQueryModal';
import { CourseDedupeModal } from './components/CourseDedupeModal';
import { AiAssistantDrawer } from './components/AiAssistantDrawer';
import { TaskDetailPanel } from './components/TaskDetailPanel';
import { MobileNav, QuickAddSheet } from './components/MobileNav';
import { SyncModal } from './components/SyncModal';
import { ListModal } from './components/ListModal';
import { evaluateTaskTimeGuard, getTodayYMD, type TaskTimeGuardResult } from './utils/date';
import { hasAiApiKey } from './services/aiService';

export function App() {
  const app = useTasksApp();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importExamOpen, setImportExamOpen] = useState(false);
  const [smartQueryOpen, setSmartQueryOpen] = useState(false);
  const [dedupeModalOpen, setDedupeModalOpen] = useState(false);
  const [aiDrawer, setAiDrawer] = useState<{ open: boolean; tab: 'chat' | 'config' }>({
    open: false,
    tab: 'chat',
  });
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
    if (aiDrawer.open) {
      setAiDrawer((s) => ({ ...s, open: false }));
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
        else if (aiDrawer.open) setAiDrawer((s) => ({ ...s, open: false }));
        else if (dedupeModalOpen) setDedupeModalOpen(false);
        else if (smartQueryOpen) setSmartQueryOpen(false);
        else if (importExamOpen) setImportExamOpen(false);
        else if (importModalOpen) setImportModalOpen(false);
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
    aiDrawer.open,
    dedupeModalOpen,
    smartQueryOpen,
    importExamOpen,
    importModalOpen,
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
              onClick={() => app.setActiveView({ kind: 'smart', id: 'timetable' })}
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
        onToggleTheme={app.toggleTheme}
        onToggleSidebar={handleToggleSidebar}
        searchQuery={app.searchQuery}
        onSearchChange={app.setSearchQuery}
        syncState={app.syncState}
        user={app.user}
        aiConfigured={hasAiApiKey(app.aiConfig)}
        onOpenAi={() => setAiDrawer({ open: true, tab: 'chat' })}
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
          onImportTimetable={() => setImportModalOpen(true)}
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
              onOpenImport={() => setImportModalOpen(true)}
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
              onJumpScheduled={() => app.setActiveView({ kind: 'smart', id: 'scheduled' })}
              onJumpTimetable={() => app.setActiveView({ kind: 'smart', id: 'timetable' })}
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
        aiOpen={aiDrawer.open}
        onSelectView={(view) => {
          setAiDrawer((s) => (s.open ? { ...s, open: false } : s));
          app.setActiveView(view);
          app.setSearchQuery('');
        }}
        onOpenAi={() => setAiDrawer({ open: true, tab: 'chat' })}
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

      <ImportTimetableModal
        open={importModalOpen}
        settings={app.data.timetableSettings}
        aiConfig={app.aiConfig}
        onClose={() => setImportModalOpen(false)}
        onImport={app.importCoursesBatch}
        onOpenAiSettings={() => {
          setImportModalOpen(false);
          setAiDrawer({ open: true, tab: 'config' });
        }}
      />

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
          setAiDrawer({ open: true, tab: 'config' });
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
          setAiDrawer({ open: true, tab: 'config' });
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
          setAiDrawer({ open: true, tab: 'config' });
        }}
      />

      <AiAssistantDrawer
        key={app.user?.id || 'local'}
        open={aiDrawer.open}
        initialTab={aiDrawer.tab}
        data={app.data}
        aiConfig={app.aiConfig}
        onUpdateAiConfig={app.updateAiConfig}
        onRefreshNextPlan={app.refreshAiNextPlan}
        onExecuteReschedule={app.applyAiRescheduleAction}
        onExecuteCreateTask={app.applyAiCreateTaskAction}
        onExecuteCreateTasksBatch={app.applyAiCreateTasksBatch}
        onExecuteBatchExams={app.applyAiBatchExamsAction}
        onExecuteBatchCourses={app.applyAiBatchCoursesAction}
        onClose={() => setAiDrawer((s) => ({ ...s, open: false }))}
      />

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
      />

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
