import { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ActiveView,
  CourseItem,
  SortMode,
  Subtask,
  TaskItem,
  TaskList,
  TimetableSettings,
} from '../types';
import type { NewTaskInput } from '../hooks/useTasksApp';
import {
  addDaysYMD,
  formatHeaderToday,
  formatRelativeDue,
  getTaskWindowInfo,
  getTodayYMD,
  getTomorrowYMD,
  isOverdue,
  isTaskActiveOnDate,
  isTimeWindowTask,
  parseDateYMD,
} from '../utils/date';
import { getCoursesForDateSorted } from '../utils/timetable';
import { getTagColorStyle, normalizeTagName } from '../utils/tags';
import { playSoftSwitchTick } from '../utils/uiSound';
import { QuickAddBar } from './QuickAddBar';
import { TaskRow } from './TaskRow';

interface TaskListViewProps {
  activeView: ActiveView;
  lists: TaskList[];
  tasks: TaskItem[];
  subtasks: Subtask[];
  courses: CourseItem[];
  timetableSettings: TimetableSettings;
  availableTags: string[];
  defaultListId: string;
  selectedTaskId: string | null;
  searchQuery: string;
  sortMode: SortMode;
  focusQuickAddTrigger: number;
  todayBanner?: React.ReactNode;
  onChangeSortMode: (mode: SortMode) => void;
  onSelectTask: (id: string) => void;
  onAddTask: (input: NewTaskInput) => void;
  onCreateCustomTag: (tagName: string) => void;
  onToggleComplete: (id: string) => void;
  onToggleStar: (id: string) => void;
  onReorderTasks: (draggedId: string, targetId: string) => void;
  onRescheduleOverdue: () => void;
  onClearCompleted: (ids: string[]) => void;
  onSelectView?: (view: ActiveView) => void;
  viewCounts?: { today: number; all: number; starred: number };
  onJumpScheduled?: () => void;
  onJumpTimetable?: () => void;
  onPreviewCourse?: (course: CourseItem, dateYmd?: string) => void;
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
  defaultListId,
  selectedTaskId,
  searchQuery,
  sortMode,
  focusQuickAddTrigger,
  todayBanner,
  onChangeSortMode,
  onSelectTask,
  onAddTask,
  onCreateCustomTag,
  onToggleComplete,
  onToggleStar,
  onReorderTasks,
  onRescheduleOverdue,
  onClearCompleted,
  onSelectView,
  viewCounts,
  onJumpScheduled,
  onJumpTimetable,
  onPreviewCourse,
  onEditCurrentList,
}: TaskListViewProps) {
  const [showCompleted, setShowCompleted] = useState(false);
  const [showAllUpcoming, setShowAllUpcoming] = useState(false);
  const [upcomingFilter, setUpcomingFilter] = useState<'all' | 'tasks' | 'courses'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [addingFilterTag, setAddingFilterTag] = useState(false);
  const [newFilterTagDraft, setNewFilterTagDraft] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const newTagInputRef = useRef<HTMLInputElement>(null);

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

  const currentList = activeView.kind === 'list' ? listMap.get(activeView.id) || null : null;
  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();
  const nextWeekEnd = addDaysYMD(today, 7);

  // Filter tasks by search query OR active view
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const viewTasks = useMemo(() => {
    if (normalizedQuery) {
      return tasks.filter((t) => {
        if (t.title.toLowerCase().includes(normalizedQuery)) return true;
        if (t.notes.toLowerCase().includes(normalizedQuery)) return true;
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
        return tasks.filter((t) => {
          if (!t.isCompleted) {
            return Boolean(t.dueDate && (t.dueDate <= today || isTaskActiveOnDate(t, today)));
          }
          // Keep tasks completed today or spanning today visible in completed accordion
          return Boolean(t.dueDate && (t.dueDate <= today || isTaskActiveOnDate(t, today)));
        });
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

  const tagActiveCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of viewTasks) {
      if (t.isCompleted) continue;
      for (const tg of t.tags || []) {
        counts.set(tg, (counts.get(tg) || 0) + 1);
      }
    }
    return counts;
  }, [viewTasks]);

  const isAllTasksView =
    !normalizedQuery && activeView.kind === 'smart' && activeView.id === 'all';
  const isTodayView =
    !normalizedQuery && activeView.kind === 'smart' && activeView.id === 'today';

  // Future 7-day unified preview (Tasks + Courses grouped cleanly by day)
  const upcomingWeekDays = useMemo(() => {
    if (!isTodayView) return [];
    const todayIds = new Set(viewTasks.map((t) => t.id));
    const days: Array<{
      ymd: string;
      tasks: TaskItem[];
      courses: ReturnType<typeof getCoursesForDateSorted>;
    }> = [];

    for (let offset = 1; offset <= 7; offset++) {
      const ymd = addDaysYMD(today, offset);
      const dayTasks = tasks
        .filter((t) => {
          if (t.isCompleted || todayIds.has(t.id) || !t.dueDate) return false;
          if (selectedTag && !(t.tags || []).includes(selectedTag)) return false;
          const anchor = isTimeWindowTask(t) && t.startDate ? t.startDate : t.dueDate;
          return anchor === ymd;
        })
        .sort((a, b) => {
          const at = (isTimeWindowTask(a) ? a.startTime : a.dueTime) || '23:59';
          const bt = (isTimeWindowTask(b) ? b.startTime : b.dueTime) || '23:59';
          return at.localeCompare(bt);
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

  const filteredUpcomingDays = useMemo(() => {
    return upcomingWeekDays
      .map((d) => ({
        ymd: d.ymd,
        tasks: upcomingFilter === 'courses' ? [] : d.tasks,
        courses: upcomingFilter === 'tasks' ? [] : d.courses,
      }))
      .filter((d) => d.tasks.length > 0 || d.courses.length > 0);
  }, [upcomingWeekDays, upcomingFilter]);

  const upcomingCounts = useMemo(() => {
    let taskCount = 0;
    let courseCount = 0;
    for (const d of upcomingWeekDays) {
      taskCount += d.tasks.length;
      courseCount += d.courses.length;
    }
    return { taskCount, courseCount, total: taskCount + courseCount };
  }, [upcomingWeekDays]);

  const formatUpcomingDayBadge = (ymd: string): string => {
    if (ymd === tomorrow) return '明天';
    const d = parseDateYMD(ymd);
    const wds = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return `${d.getMonth() + 1}/${d.getDate()} ${wds[d.getDay()]}`;
  };

  const commitNewFilterTag = () => {
    const clean = normalizeTagName(newFilterTagDraft);
    if (clean) {
      onCreateCustomTag(clean);
      setSelectedTag(clean);
    }
    setNewFilterTagDraft('');
    setAddingFilterTag(false);
  };

  const sortTasks = (arr: TaskItem[]) => {
    const copy = [...arr];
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
  };

  const activeTasks = useMemo(
    () => sortTasks(filteredTasks.filter((t) => !t.isCompleted)),
    [filteredTasks, sortMode],
  );
  const completedTasks = useMemo(
    () =>
      [...filteredTasks.filter((t) => t.isCompleted)].sort((a, b) =>
        (b.completedAt || b.updatedAt).localeCompare(a.completedAt || a.updatedAt),
      ),
    [filteredTasks],
  );

  // Groupings for Today and Scheduled views
  const groups = useMemo(() => {
    if (normalizedQuery) {
      return [{ key: 'search', title: `搜索结果`, isOverdue: false, items: activeTasks }];
    }

    if (activeView.kind === 'smart' && activeView.id === 'today') {
      const overdueItems: TaskItem[] = [];
      const openWindowItems: TaskItem[] = [];
      const todayItems: TaskItem[] = [];

      for (const t of activeTasks) {
        const win = getTaskWindowInfo(t);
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
      res.push({ key: 'today', title: '今天', isOverdue: false, items: todayItems });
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
        const win = getTaskWindowInfo(t);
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
  }, [activeTasks, activeView, normalizedQuery, today, tomorrow, nextWeekEnd]);

  const headerInfo = (() => {
    if (normalizedQuery) {
      return { title: `搜索 “${searchQuery.trim()}”`, subtitle: `共找到 ${filteredTasks.length} 项任务` };
    }
    if (currentList) {
      return {
        title: currentList.name,
        subtitle: `${activeTasks.length} 项待办 · ${completedTasks.length} 项已完成`,
      };
    }
    if (activeView.kind === 'smart') {
      switch (activeView.id) {
        case 'today':
          return { title: '今天', subtitle: formatHeaderToday() };
        case 'scheduled':
          return { title: '已计划', subtitle: `${activeTasks.length} 项已排期` };
        case 'starred':
          return { title: '已加星标', subtitle: `${activeTasks.length} 项重要任务` };
        default:
          return { title: '全部任务', subtitle: `${activeTasks.length} 项未完成` };
      }
    }
    return { title: '任务', subtitle: '' };
  })();

  const showListBadge = activeView.kind !== 'list' && lists.length > 1;
  const canDrag = sortMode === 'manual' && !normalizedQuery;
  const quickDefaultDate =
    activeView.kind === 'smart' && (activeView.id === 'today' || activeView.id === 'scheduled')
      ? today
      : null;
  const quickDefaultStarred = activeView.kind === 'smart' && activeView.id === 'starred';
  const quickDefaultListId = currentList?.id || defaultListId;

  const renderTaskRow = (task: TaskItem) => (
    <TaskRow
      key={task.id}
      task={task}
      list={listMap.get(task.listId)}
      subtasks={subtasksByTask.get(task.id) || []}
      showListBadge={showListBadge}
      selected={selectedTaskId === task.id}
      draggable={canDrag}
      isDragOver={dragOverId === task.id && draggedId !== task.id}
      onSelect={() => onSelectTask(task.id)}
      onToggleComplete={() => onToggleComplete(task.id)}
      onToggleStar={() => onToggleStar(task.id)}
      onDragStart={() => setDraggedId(task.id)}
      onDragOver={(e) => {
        if (!canDrag) return;
        e.preventDefault();
        setDragOverId(task.id);
      }}
      onDrop={() => {
        if (draggedId && draggedId !== task.id) {
          onReorderTasks(draggedId, task.id);
        }
        setDraggedId(null);
        setDragOverId(null);
      }}
      onDragEnd={() => {
        setDraggedId(null);
        setDragOverId(null);
      }}
    />
  );

  return (
    <>
      <div className="view-header">
        <div className="view-title-group">
          <div className="view-title-row">
            {currentList && (
              <span
                className="list-dot"
                style={{ width: 12, height: 12, background: currentList.color }}
              />
            )}
            <h1 className="view-title">{headerInfo.title}</h1>
          </div>
          {headerInfo.subtitle && <span className="view-subtitle">{headerInfo.subtitle}</span>}
        </div>

        <div className="view-actions">
          {!isAllTasksView && !normalizedQuery && (
            <select
              className="sort-select"
              value={selectedTag}
              onChange={(e) => setSelectedTag(e.target.value)}
              aria-label="按标签筛选"
            >
              <option value="">全部标签</option>
              {availableTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                  {tagActiveCounts.get(tag) ? ` (${tagActiveCounts.get(tag)})` : ''}
                </option>
              ))}
            </select>
          )}

          <select
            className="sort-select"
            value={sortMode}
            onChange={(e) => onChangeSortMode(e.target.value as SortMode)}
            aria-label="排序方式"
          >
            <option value="manual">手动排序</option>
            <option value="due_date">按截止时间</option>
            <option value="starred">按星标优先</option>
            <option value="created_at">按创建时间</option>
          </select>

          {currentList && onEditCurrentList && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => onEditCurrentList(currentList)}
              title="编辑当前列表"
              aria-label="编辑当前列表"
            >
              <Pencil size={17} />
            </button>
          )}
        </div>
      </div>

      <div className="task-scroll">
        <div className="task-container">
          {!normalizedQuery && onSelectView && (
            <div className="mobile-view-switcher" role="tablist" aria-label="任务视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={activeView.kind === 'smart' && activeView.id === 'today'}
                className={`mobile-view-pill ${activeView.kind === 'smart' && activeView.id === 'today' ? 'active' : ''}`}
                onClick={() => {
                  playSoftSwitchTick();
                  onSelectView({ kind: 'smart', id: 'today' });
                }}
              >
                <span>今日</span>
                {viewCounts && viewCounts.today > 0 && (
                  <span className="mobile-view-count">{viewCounts.today}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeView.kind === 'smart' && activeView.id === 'all'}
                className={`mobile-view-pill ${activeView.kind === 'smart' && activeView.id === 'all' ? 'active' : ''}`}
                onClick={() => {
                  playSoftSwitchTick();
                  onSelectView({ kind: 'smart', id: 'all' });
                }}
              >
                <span>全部</span>
                {viewCounts && viewCounts.all > 0 && (
                  <span className="mobile-view-count">{viewCounts.all}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeView.kind === 'smart' && activeView.id === 'starred'}
                className={`mobile-view-pill ${activeView.kind === 'smart' && activeView.id === 'starred' ? 'active' : ''}`}
                onClick={() => {
                  playSoftSwitchTick();
                  onSelectView({ kind: 'smart', id: 'starred' });
                }}
              >
                <span>星标</span>
                {viewCounts && viewCounts.starred > 0 && (
                  <span className="mobile-view-count">{viewCounts.starred}</span>
                )}
              </button>
            </div>
          )}

          {!normalizedQuery && activeView.kind === 'smart' && activeView.id === 'today' && todayBanner}

          {isAllTasksView && (
            <div className="tag-filter-bar" role="tablist" aria-label="按标签筛选任务">
              <button
                type="button"
                className={`tag-filter-chip ${selectedTag === '' ? 'active' : ''}`}
                onClick={() => setSelectedTag('')}
              >
                全部
              </button>
              {availableTags.map((tag) => {
                const active = selectedTag === tag;
                const count = tagActiveCounts.get(tag) || 0;
                const style = getTagColorStyle(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    className={`tag-filter-chip ${active ? 'active' : ''}`}
                    style={
                      active
                        ? { color: style.color, background: style.background, borderColor: 'transparent' }
                        : undefined
                    }
                    onClick={() => setSelectedTag(active ? '' : tag)}
                  >
                    <span className="tag-color-dot" style={{ background: style.color }} />
                    <span>{tag}</span>
                    {count > 0 && <span className="tag-filter-count">{count}</span>}
                  </button>
                );
              })}

              {addingFilterTag ? (
                <input
                  ref={newTagInputRef}
                  type="text"
                  className="tag-inline-input"
                  placeholder="标签名回车"
                  maxLength={16}
                  value={newFilterTagDraft}
                  onChange={(e) => setNewFilterTagDraft(e.target.value)}
                  onBlur={commitNewFilterTag}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitNewFilterTag();
                    } else if (e.key === 'Escape') {
                      setAddingFilterTag(false);
                      setNewFilterTagDraft('');
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="tag-filter-chip add-custom"
                  onClick={() => {
                    setAddingFilterTag(true);
                    setTimeout(() => newTagInputRef.current?.focus(), 20);
                  }}
                >
                  <Plus size={12} />
                  自定义
                </button>
              )}
            </div>
          )}

          {!normalizedQuery && (
            <QuickAddBar
              lists={lists}
              availableTags={availableTags}
              defaultListId={quickDefaultListId}
              defaultDueDate={quickDefaultDate}
              defaultStarred={quickDefaultStarred}
              defaultTags={selectedTag ? [selectedTag] : []}
              focusTrigger={focusQuickAddTrigger}
              onCreateCustomTag={onCreateCustomTag}
              onAdd={onAddTask}
            />
          )}

          {activeTasks.length === 0 ? (
            isTodayView && upcomingCounts.total > 0 ? (
              <div className="today-quiet-clear">今日待办已清空</div>
            ) : (
              <div className="empty-state">
                <div className="empty-icon">
                  {normalizedQuery ? <Sparkles size={26} /> : <CheckCircle2 size={28} />}
                </div>
                <h2 className="empty-title">
                  {normalizedQuery ? '没有找到匹配的任务' : '此刻很清爽，没有待办'}
                </h2>
                <p className="empty-desc">
                  {normalizedQuery
                    ? '试试更换关键词，或清空搜索框查看全部日程。'
                    : '点击上方「添加任务」或右下角按钮，随时记录新的日程安排。'}
                </p>
              </div>
            )
          ) : (
            groups.map((group) => {
              if (group.items.length === 0) return null;
              return (
                <section key={group.key} className="task-group">
                  {group.title && (
                    <div className="task-group-header">
                      <span className={`task-group-title ${group.isOverdue ? 'overdue' : ''}`}>
                        {group.title}
                        <span className="task-group-count">{group.items.length}</span>
                      </span>
                      {group.isOverdue && (
                        <button
                          type="button"
                          className="btn-text"
                          style={{ height: 28, fontSize: 12, color: 'var(--primary)' }}
                          onClick={onRescheduleOverdue}
                        >
                          全部顺延至今天
                        </button>
                      )}
                    </div>
                  )}
                  <div>{group.items.map(renderTaskRow)}</div>
                </section>
              );
            })
          )}

          {isTodayView && upcomingCounts.total > 0 && (
            <section className="upcoming-week-section" aria-label="未来一周日程与课程预览">
              <div className="task-group-header">
                <div className="upcoming-header-left">
                  <span className="task-group-title">未来 7 天</span>
                  <div className="upcoming-seg" role="tablist" aria-label="预览筛选">
                    <button
                      type="button"
                      className={`upcoming-seg-btn ${upcomingFilter === 'all' ? 'active' : ''}`}
                      onClick={() => setUpcomingFilter('all')}
                    >
                      全部 {upcomingCounts.total}
                    </button>
                    <button
                      type="button"
                      className={`upcoming-seg-btn ${upcomingFilter === 'tasks' ? 'active' : ''}`}
                      onClick={() => setUpcomingFilter('tasks')}
                    >
                      任务 {upcomingCounts.taskCount}
                    </button>
                    <button
                      type="button"
                      className={`upcoming-seg-btn ${upcomingFilter === 'courses' ? 'active' : ''}`}
                      onClick={() => setUpcomingFilter('courses')}
                    >
                      课程 {upcomingCounts.courseCount}
                    </button>
                  </div>
                </div>
                {onJumpScheduled && (
                  <button
                    type="button"
                    className="upcoming-more-link"
                    onClick={onJumpScheduled}
                  >
                    全部计划
                    <ChevronRight size={14} />
                  </button>
                )}
              </div>

              {filteredUpcomingDays.length === 0 ? (
                <div className="today-quiet-clear" style={{ paddingTop: 4 }}>
                  未来 7 天暂无此类安排
                </div>
              ) : (
                <div className="upcoming-days-list">
                  {(showAllUpcoming ? filteredUpcomingDays : filteredUpcomingDays.slice(0, 4)).map((day) => (
                    <div key={day.ymd} className="upcoming-day-block">
                      <div className={`upcoming-date-col ${day.ymd === tomorrow ? 'is-tomorrow' : ''}`}>
                        {formatUpcomingDayBadge(day.ymd)}
                      </div>
                      <div className="upcoming-day-items">
                        {day.tasks.map((task) => {
                          const win = getTaskWindowInfo(task);
                          const timeText = win.isWindow
                            ? `${task.startTime ? task.startTime + ' ' : ''}开放`
                            : task.dueTime || '';
                          return (
                            <div
                              key={task.id}
                              className={`upcoming-preview-row ${selectedTaskId === task.id ? 'selected' : ''}`}
                              onClick={() => onSelectTask(task.id)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  onSelectTask(task.id);
                                }
                              }}
                            >
                              <button
                                type="button"
                                className="task-check upcoming-check"
                                aria-label="标记为已完成"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleComplete(task.id);
                                }}
                              />
                              <span className="upcoming-row-title">{task.title}</span>
                              <span className="upcoming-row-meta">
                                {task.tags && task.tags[0] && (
                                  <span
                                    className="meta-pill task-tag-pill"
                                    style={{
                                      color: getTagColorStyle(task.tags[0]).color,
                                      background: getTagColorStyle(task.tags[0]).background,
                                    }}
                                  >
                                    {task.tags[0]}
                                  </span>
                                )}
                                {timeText && (
                                  <span
                                    className="upcoming-row-time"
                                    title={win.isWindow ? win.rangeLabel : formatRelativeDue(task.dueDate, task.dueTime)}
                                  >
                                    {timeText}
                                  </span>
                                )}
                              </span>
                            </div>
                          );
                        })}

                        {day.courses.map((s) => (
                          <button
                            key={`${day.ymd}-${s.course.id}`}
                            type="button"
                            className="upcoming-preview-row upcoming-course-row"
                            onClick={() => {
                              if (onPreviewCourse) onPreviewCourse(s.course, day.ymd);
                              else onJumpTimetable?.();
                            }}
                            title={`查看课程详情：${s.course.name} · ${s.startTime}-${s.endTime}${s.course.location ? ' · ' + s.course.location : ''}`}
                          >
                            <span
                              className="upcoming-course-dot"
                              style={{ background: s.course.color }}
                            />
                            <span className="upcoming-course-body">
                              <span className="upcoming-row-title">{s.course.name}</span>
                              {s.course.location && (
                                <span className="upcoming-course-loc">{s.course.location}</span>
                              )}
                            </span>
                            <span className="upcoming-row-meta">
                              <span className="upcoming-row-time">
                                {s.startTime}-{s.endTime}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {filteredUpcomingDays.length > 4 && (
                <button
                  type="button"
                  className="upcoming-expand-btn"
                  onClick={() => setShowAllUpcoming((v) => !v)}
                >
                  {showAllUpcoming ? '收起' : `展开其余 ${filteredUpcomingDays.length - 4} 天`}
                </button>
              )}
            </section>
          )}

          {completedTasks.length > 0 && (
            <section className="completed-section">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <button
                  type="button"
                  className="completed-toggle"
                  onClick={() => setShowCompleted((s) => !s)}
                >
                  <span className="completed-toggle-left">
                    {showCompleted ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    <span>已完成 ({completedTasks.length})</span>
                  </span>
                </button>
                {showCompleted && (
                  <button
                    type="button"
                    className="btn-text btn-danger-text"
                    style={{ height: 30, fontSize: 12, flexShrink: 0 }}
                    onClick={() => onClearCompleted(completedTasks.map((t) => t.id))}
                  >
                    <Trash2 size={13} />
                    清空已完成
                  </button>
                )}
              </div>

              {showCompleted && (
                <div style={{ marginTop: 4 }}>{completedTasks.map(renderTaskRow)}</div>
              )}
            </section>
          )}
        </div>
      </div>
    </>
  );
}
