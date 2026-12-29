import { useCallback, useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type {
  ActiveView,
  CourseItem,
  SortMode,
  Subtask,
  TaskItem,
  TaskList,
  TimetableSettings,
} from '../types';
import {
  addDaysYMD,
  formatHeaderToday,
  getTaskWindowInfo,
  getTodayYMD,
  getTomorrowYMD,
  isOverdue,
  isTaskActiveOnDate,
  isTimeWindowTask,
} from '../utils/date';
import {
  formatCourseWeeksLabel,
  getCoursesForDateSorted,
  getCourseTimeRange,
} from '../utils/timetable';
import { useMinuteTick } from '../hooks/useMinuteTick';
import { CourseLine } from './CourseLine';
import { TaskFilters } from './TaskFilters';
import { UpcomingAgenda, type AgendaDay } from './UpcomingAgenda';
import { TaskRow } from './TaskRow';

const EMPTY_SUBTASKS: Subtask[] = [];

interface TaskListViewProps {
  activeView: ActiveView;
  lists: TaskList[];
  tasks: TaskItem[];
  subtasks: Subtask[];
  courses: CourseItem[];
  timetableSettings: TimetableSettings;
  availableTags: string[];
  selectedTaskId: string | null;
  searchQuery: string;
  sortMode: SortMode;
  onChangeSortMode: (mode: SortMode) => void;
  onSelectTask: (id: string) => void;
  onQuickAdd: (date: string | null, tag: string) => void;
  onCreateCustomTag: (tagName: string) => void;
  onToggleComplete: (id: string) => void;
  onToggleStar: (id: string) => void;
  onReorderTasks: (draggedId: string, targetId: string) => void;
  onRescheduleOverdue: () => void;
  onClearCompleted: (ids: string[]) => void;
  onPreviewCourse: (course: CourseItem, dateYmd?: string) => void;
  onEditCurrentList?: (list: TaskList) => void;
}

export function TaskListView({
  activeView,
  lists,
  tasks,
  subtasks,
  courses,
  timetableSettings,
  availableTags,
  selectedTaskId,
  searchQuery,
  sortMode,
  onChangeSortMode,
  onSelectTask,
  onQuickAdd,
  onCreateCustomTag,
  onToggleComplete,
  onToggleStar,
  onReorderTasks,
  onRescheduleOverdue,
  onClearCompleted,
  onPreviewCourse,
  onEditCurrentList,
}: TaskListViewProps) {
  const [showCompleted, setShowCompleted] = useState(false);
  const [selectedTag, setSelectedTag] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const listMap = useMemo(() => new Map(lists.map((l) => [l.id, l])), [lists]);
  const subtasksByTask = useMemo(() => {
    const map = new Map<string, Subtask[]>();
    for (const s of subtasks) {
      const arr = map.get(s.taskId);
      if (arr) arr.push(s);
      else map.set(s.taskId, [s]);
    }
    return map;
  }, [subtasks]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isTodayView =
    !normalizedQuery && activeView.kind === 'smart' && activeView.id === 'today';
  const minuteTick = useMinuteTick(isTodayView);

  const currentList = activeView.kind === 'list' ? listMap.get(activeView.id) || null : null;
  const { today, tomorrow, nextWeekEnd } = useMemo(() => {
    const t = getTodayYMD();
    return {
      today: t,
      tomorrow: getTomorrowYMD(),
      nextWeekEnd: addDaysYMD(t, 7),
    };
  }, [minuteTick]);

  const remainingCourses = useMemo(() => {
    if (!isTodayView) return [];
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    return getCoursesForDateSorted(today, courses, timetableSettings).filter(
      (session) => session.endMinutes > nowMinutes,
    );
  }, [isTodayView, today, courses, timetableSettings, minuteTick]);

  const matchedCourses = useMemo(() => {
    if (!normalizedQuery) return [];
    return courses
      .filter((c) => {
        const hay = `${c.name} ${c.location} ${c.teacher} ${c.notes} ${formatCourseWeeksLabel(c)}`.toLowerCase();
        return hay.includes(normalizedQuery);
      })
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startPeriod - b.startPeriod)
      .slice(0, 12);
  }, [courses, normalizedQuery]);

  const viewTasks = useMemo(() => {
    if (normalizedQuery) {
      return tasks.filter((t) => {
        if (t.title.toLowerCase().includes(normalizedQuery)) return true;
        if (t.notes.toLowerCase().includes(normalizedQuery)) return true;
        if (t.location?.toLowerCase().includes(normalizedQuery)) return true;
        if ((t.tags || []).some((tg) => tg.toLowerCase().includes(normalizedQuery))) return true;
        const subs = subtasksByTask.get(t.id) || [];
        return subs.some((s) => s.title.toLowerCase().includes(normalizedQuery));
      });
    }

    if (activeView.kind === 'list') {
      return tasks.filter((t) => t.listId === activeView.id);
    }

    switch (activeView.id) {
      case 'today':
        return tasks.filter(t => t.dueDate && (t.dueDate <= today || isTaskActiveOnDate(t, today)));
      case 'scheduled':
        return tasks.filter((t) => Boolean(t.dueDate));
      case 'starred':
        return tasks.filter((t) => t.isStarred);
      default:
        return tasks;
    }
  }, [tasks, normalizedQuery, activeView, today, subtasksByTask]);

  const filteredTasks = useMemo(() => {
    if (!selectedTag) return viewTasks;
    return viewTasks.filter((t) => (t.tags || []).includes(selectedTag));
  }, [viewTasks, selectedTag]);

  // Future 7-day unified preview (Tasks + Courses grouped cleanly by day)
  const upcomingWeekDays = useMemo(() => {
    if (!isTodayView) return [];
    const todayIds = new Set(viewTasks.map((t) => t.id));
    const days: AgendaDay[] = [];

    for (let offset = 1; offset <= 7; offset++) {
      const ymd = addDaysYMD(today, offset);
      const dayTasks = tasks
        .filter((t) => {
          if (t.isCompleted || todayIds.has(t.id) || !t.dueDate) return false;
          if (selectedTag && !(t.tags || []).includes(selectedTag)) return false;
          const anchor = isTimeWindowTask(t) && t.startDate ? t.startDate : t.dueDate;
          return anchor === ymd;
        });

      const dayCourses =
        selectedTag && selectedTag !== '课程'
          ? []
          : getCoursesForDateSorted(ymd, courses, timetableSettings);

      if (dayTasks.length > 0 || dayCourses.length > 0) {
        days.push({ ymd, tasks: dayTasks, courses: dayCourses });
      }
    }
    return days;
  }, [isTodayView, today, tasks, viewTasks, selectedTag, courses, timetableSettings]);

  const activeTasks = useMemo(() => {
    const copy = filteredTasks.filter((t) => !t.isCompleted);
    copy.sort((a, b) => {
      if (sortMode === 'due_date') {
        const ad = a.dueDate ? `${a.dueDate} ${a.dueTime || '23:59'}` : '9999-99-99 99:99';
        const bd = b.dueDate ? `${b.dueDate} ${b.dueTime || '23:59'}` : '9999-99-99 99:99';
        if (ad !== bd) return ad.localeCompare(bd);
      } else if (sortMode === 'starred') {
        if (a.isStarred !== b.isStarred) return a.isStarred ? -1 : 1;
      } else if (sortMode === 'created_at') {
        const cmp = b.createdAt.localeCompare(a.createdAt);
        if (cmp !== 0) return cmp;
      }
      return a.sortOrder - b.sortOrder;
    });
    return copy;
  }, [filteredTasks, sortMode]);
  const completedTasks = useMemo(
    () =>
      filteredTasks
        .filter((t) => t.isCompleted)
        .sort((a, b) => (b.completedAt || b.updatedAt).localeCompare(a.completedAt || a.updatedAt)),
    [filteredTasks],
  );

  // Groupings for Today and Scheduled views
  const groups = useMemo(() => {
    if (normalizedQuery) {
      return [{ key: 'search', title: '', isOverdue: false, items: activeTasks }];
    }

    const now = new Date();
    if (activeView.kind === 'smart' && activeView.id === 'today') {
      const overdueItems: TaskItem[] = [];
      const openWindowItems: TaskItem[] = [];
      const todayItems: TaskItem[] = [];

      for (const t of activeTasks) {
        const win = getTaskWindowInfo(t, now);
        if (win.isWindow) {
          if (win.phase === 'overdue') overdueItems.push(t);
          else if (win.phase === 'open' || win.phase === 'ending_soon') openWindowItems.push(t);
          else todayItems.push(t);
        } else if (isOverdue(t.dueDate, t.dueTime)) {
          overdueItems.push(t);
        } else {
          todayItems.push(t);
        }
      }

      const res: Array<{ key: string; title: string; isOverdue: boolean; items: TaskItem[] }> = [];
      if (overdueItems.length > 0) {
        res.push({ key: 'overdue', title: '已逾期', isOverdue: true, items: overdueItems });
      }
      if (openWindowItems.length > 0) {
        res.push({ key: 'open_window', title: '限时开放中', isOverdue: false, items: openWindowItems });
      }
      res.push({ key: 'today', title: '待办', isOverdue: false, items: todayItems });
      return res;
    }

    if (activeView.kind === 'smart' && activeView.id === 'scheduled') {
      const overdueItems: TaskItem[] = [];
      const openWindowItems: TaskItem[] = [];
      const todayItems: TaskItem[] = [];
      const tomorrowItems: TaskItem[] = [];
      const weekItems: TaskItem[] = [];
      const laterItems: TaskItem[] = [];

      for (const t of activeTasks) {
        const win = getTaskWindowInfo(t, now);
        if (win.isWindow) {
          if (win.phase === 'overdue') {
            overdueItems.push(t);
          } else if (win.phase === 'open' || win.phase === 'ending_soon') {
            openWindowItems.push(t);
          } else {
            // Upcoming window task -> bucket by opening date so user sees when it starts
            const anchor = t.startDate || t.dueDate;
            if (anchor === today) todayItems.push(t);
            else if (anchor === tomorrow) tomorrowItems.push(t);
            else if (anchor && anchor <= nextWeekEnd) weekItems.push(t);
            else laterItems.push(t);
          }
          continue;
        }

        if (isOverdue(t.dueDate, t.dueTime)) overdueItems.push(t);
        else if (t.dueDate === today) todayItems.push(t);
        else if (t.dueDate === tomorrow) tomorrowItems.push(t);
        else if (t.dueDate && t.dueDate <= nextWeekEnd) weekItems.push(t);
        else laterItems.push(t);
      }

      return [
        { key: 'overdue', title: '已逾期', isOverdue: true, items: overdueItems },
        { key: 'open_window', title: '限时开放中', isOverdue: false, items: openWindowItems },
        { key: 'today', title: '今天', isOverdue: false, items: todayItems },
        { key: 'tomorrow', title: '明天', isOverdue: false, items: tomorrowItems },
        { key: 'week', title: '未来 7 天', isOverdue: false, items: weekItems },
        { key: 'later', title: '更晚', isOverdue: false, items: laterItems },
      ].filter((g) => g.items.length > 0);
    }

    return [{ key: 'main', title: '', isOverdue: false, items: activeTasks }];
  }, [activeTasks, activeView, normalizedQuery, today, tomorrow, nextWeekEnd, minuteTick]);

  const name = normalizedQuery ? '搜索结果' : currentList?.name ?? (
    activeView.id === 'today' ? '今天' :
    activeView.id === 'scheduled' ? '已计划' :
    activeView.id === 'starred' ? '星标任务' : '全部任务'
  );
  const showCourses = isTodayView && remainingCourses.length > 0 && (!selectedTag || selectedTag === '课程');
  const showListBadge = (activeView.kind !== 'list' || !!normalizedQuery) && lists.length > 1;
  const canDrag = sortMode === 'manual' && !normalizedQuery;
  const quickDefaultDate = isTodayView || (activeView.kind === 'smart' && activeView.id === 'scheduled') ? today : null;

  const handleRowDragStart = useCallback((id: string) => setDraggedId(id), []);
  const handleRowDragOver = useCallback(
    (id: string, e: React.DragEvent) => {
      if (!canDrag) return;
      e.preventDefault();
      setDragOverId(id);
    },
    [canDrag],
  );
  const handleRowDrop = useCallback(
    (targetId: string) => {
      if (draggedId && draggedId !== targetId) {
        onReorderTasks(draggedId, targetId);
      }
      setDraggedId(null);
      setDragOverId(null);
    },
    [draggedId, onReorderTasks],
  );
  const handleRowDragEnd = useCallback(() => {
    setDraggedId(null);
    setDragOverId(null);
  }, []);

  const renderTaskRow = (task: TaskItem) => (
    <TaskRow
      key={task.id}
      task={task}
      list={listMap.get(task.listId)}
      subtasks={subtasksByTask.get(task.id) || EMPTY_SUBTASKS}
      showListBadge={showListBadge}
      contextDate={isTodayView ? today : undefined}
      searchQuery={normalizedQuery}
      selected={selectedTaskId === task.id}
      draggable={canDrag}
      isDragOver={dragOverId === task.id && draggedId !== task.id}
      onSelect={onSelectTask}
      onToggleComplete={onToggleComplete}
      onToggleStar={onToggleStar}
      onDragStart={handleRowDragStart}
      onDragOver={handleRowDragOver}
      onDrop={handleRowDrop}
      onDragEnd={handleRowDragEnd}
    />
  );

  return (
    <div className="task-page">
      <div className="task-page-header">
        <div className="page-heading">
          {currentList && !normalizedQuery && <span className="list-dot" style={{ background: currentList.color }} />}
          <h1>{name}</h1>
          {isTodayView && <time dateTime={today}>{formatHeaderToday()}</time>}
          {!!normalizedQuery && <span>{filteredTasks.length + matchedCourses.length} 项</span>}
        </div>
        <div className="view-actions">
          {currentList && !normalizedQuery && onEditCurrentList && (
            <button type="button" className="icon-btn" aria-label="编辑当前列表" title="编辑列表"
              onClick={() => onEditCurrentList(currentList)}>
              <Pencil size={17} />
            </button>
          )}
          <TaskFilters sortMode={sortMode} onSort={onChangeSortMode} availableTags={availableTags}
            selectedTag={selectedTag} onSelect={setSelectedTag} onCreate={onCreateCustomTag} />
          {!normalizedQuery && (
            <button type="button" data-new-task className="page-add" aria-label="新建任务"
              title="新建任务 (N)" onClick={() => onQuickAdd(quickDefaultDate, selectedTag)}>
              <Plus size={20} /><span>新建任务</span>
            </button>
          )}
        </div>
      </div>
      {selectedTag && (
        <div className="applied-filter">
          <button type="button" className="chip-btn active" onClick={() => setSelectedTag('')}
            aria-label={'移除筛选 ' + selectedTag}>
            {selectedTag}<X size={14} />
          </button>
        </div>
      )}
      <div className="task-scroll">
        <div className={upcomingWeekDays.length ? 'task-container with-agenda' : 'task-container'}>
          <div className="day-content">
            {matchedCourses.length > 0 && (
              <section className="today-courses" aria-label="匹配的课程">
                <div className="section-heading"><h2>课程 ({matchedCourses.length})</h2></div>
                {matchedCourses.map((course) => {
                  const range = getCourseTimeRange(course, timetableSettings);
                  return (
                    <CourseLine
                      key={course.id}
                      session={{ course, startTime: range.start, endTime: range.end }}
                      showPeriod
                      onOpen={() => onPreviewCourse(course)}
                    />
                  );
                })}
              </section>
            )}
            {showCourses && (
              <section className="today-courses" aria-label="今日课程">
                <div className="section-heading"><h2>课程</h2></div>
                {remainingCourses.map(session => (
                  <CourseLine key={session.course.id} session={session}
                    onOpen={() => onPreviewCourse(session.course, today)} />
                ))}
              </section>
            )}
            {!activeTasks.length && (
              showCourses || matchedCourses.length > 0 || upcomingWeekDays.length > 0 || completedTasks.length > 0 ? (
                matchedCourses.length > 0 ? null : <p className="quiet-empty">{selectedTag ? '没有匹配的待办' : '暂无待办'}</p>
              ) : (
                <div className="empty-state">
                  <div className="empty-icon">{normalizedQuery ? <Search size={24} /> : <CheckCircle2 size={26} />}</div>
                  <h2 className="empty-title">{normalizedQuery || selectedTag ? '没有匹配的内容' : '暂无待办'}</h2>
                </div>
              )
            )}
            {groups.map(group => group.items.length > 0 && (
              <section key={group.key} className="task-group">
                {group.title && (
                  <div className="section-heading">
                    <h2 className={group.isOverdue ? 'overdue' : ''}>{group.title}</h2>
                    {group.isOverdue && (
                      <button type="button" className="btn-text" onClick={onRescheduleOverdue}>
                        顺延至今天
                      </button>
                    )}
                  </div>
                )}
                {group.items.map(renderTaskRow)}
              </section>
            ))}
            {completedTasks.length > 0 && (
              <section className="completed-section">
                <div className="section-heading">
                  <button type="button" className="completed-toggle" aria-expanded={showCompleted}
                    onClick={() => setShowCompleted(value => !value)}>
                    {showCompleted ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    已完成 {completedTasks.length}
                  </button>
                  {showCompleted && (
                    <button type="button" className="btn-text btn-danger-text" aria-label="清空已完成任务"
                      onClick={() => onClearCompleted(completedTasks.map(task => task.id))}>
                      <Trash2 size={14} />清空
                    </button>
                  )}
                </div>
                {showCompleted && completedTasks.map(renderTaskRow)}
              </section>
            )}
          </div>
          {upcomingWeekDays.length > 0 && (
            <UpcomingAgenda days={upcomingWeekDays} selectedTaskId={selectedTaskId} onPreviewCourse={onPreviewCourse}
              onSelectTask={onSelectTask} onToggleComplete={onToggleComplete} />
          )}
        </div>
      </div>
    </div>
  );
}
