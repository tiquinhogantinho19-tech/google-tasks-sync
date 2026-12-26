import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarCog,
  ChevronLeft,
  ChevronRight,
  Clock,
  GraduationCap,
  MapPin,
  MoreVertical,
  Plus,
} from 'lucide-react';
import type { CourseItem, Subtask, TaskItem, TaskList, TimetableSettings } from '../types';
import {
  buildMonthGrid,
  formatFullDateCN,
  getTaskSpanDates,
  getTodayYMD,
  isTimeWindowTask,
} from '../utils/date';
import {
  getCoursesForDateSorted,
  getSemesterWeekForDate,
  normalizeToMondayYMD,
} from '../utils/timetable';
import { FirstWeekModal } from './FirstWeekModal';
import { TaskRow } from './TaskRow';

interface CalendarViewProps {
  lists: TaskList[];
  tasks: TaskItem[];
  subtasks: Subtask[];
  courses: CourseItem[];
  timetableSettings: TimetableSettings;
  selectedTaskId: string | null;
  onSelectTask: (id: string) => void;
  onToggleComplete: (id: string) => void;
  onToggleStar: (id: string) => void;
  onQuickAddForDate: (ymd: string) => void;
  onPreviewCourse: (course: CourseItem, dateYmd?: string) => void;
  onJumpTimetable: () => void;
  onOpenImportExams: () => void;
  onUpdateTimetableSettings: (next: TimetableSettings) => void;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

export function CalendarView({
  lists,
  tasks,
  subtasks,
  courses,
  timetableSettings,
  selectedTaskId,
  onSelectTask,
  onToggleComplete,
  onToggleStar,
  onQuickAddForDate,
  onPreviewCourse,
  onJumpTimetable,
  onOpenImportExams,
  onUpdateTimetableSettings,
}: CalendarViewProps) {
  const now = new Date();
  const todayYmd = getTodayYMD();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth());
  const [selectedYmd, setSelectedYmd] = useState(todayYmd);
  const [showCourses, setShowCourses] = useState(true);
  const [firstWeekOpen, setFirstWeekOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [moreMenuOpen]);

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

  const tasksByDate = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const t of tasks) {
      if (!t.dueDate) continue;
      const spanDates = getTaskSpanDates(t);
      for (const ymd of spanDates) {
        const arr = map.get(ymd);
        if (arr) arr.push(t);
        else map.set(ymd, [t]);
      }
    }
    for (const [, arr] of map) {
      arr.sort((a, b) => {
        if (a.isCompleted !== b.isCompleted) return a.isCompleted ? 1 : -1;
        return (a.dueTime || '23:59').localeCompare(b.dueTime || '23:59');
      });
    }
    return map;
  }, [tasks]);

  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  const coursesByDate = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getCoursesForDateSorted>>();
    if (!showCourses || courses.length === 0) return map;
    for (const cell of cells) {
      const list = getCoursesForDateSorted(cell.ymd, courses, timetableSettings);
      if (list.length > 0) map.set(cell.ymd, list);
    }
    return map;
  }, [cells, courses, timetableSettings, showCourses]);

  const selectedDayTasks = tasksByDate.get(selectedYmd) || [];
  const selectedDayCourses = useMemo(
    () =>
      showCourses ? getCoursesForDateSorted(selectedYmd, courses, timetableSettings) : [],
    [selectedYmd, courses, timetableSettings, showCourses],
  );
  const selectedWeekNum = getSemesterWeekForDate(selectedYmd, timetableSettings);
  const todayWeekNum = getSemesterWeekForDate(todayYmd, timetableSettings);
  const selectedMonday = normalizeToMondayYMD(selectedYmd);
  const currentStartMonday = normalizeToMondayYMD(timetableSettings.semesterStartDate);
  const isSelectedWeekFirst = selectedMonday === currentStartMonday;

  const setSelectedWeekAsFirst = () => {
    onUpdateTimetableSettings({
      ...timetableSettings,
      semesterStartDate: selectedMonday,
    });
  };

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const goToday = () => {
    const d = new Date();
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
    setSelectedYmd(getTodayYMD());
  };

  return (
    <div className="calendar-layout">
      <div className="calendar-main">
        <div className="calendar-toolbar">
          <div className="calendar-nav">
            <button type="button" className="chip-btn" style={{ height: 32 }} onClick={goToday}>
              今天
            </button>
            <button type="button" className="icon-btn icon-btn-sm" onClick={goPrevMonth} aria-label="上个月">
              <ChevronLeft size={18} />
            </button>
            <button type="button" className="icon-btn icon-btn-sm" onClick={goNextMonth} aria-label="下个月">
              <ChevronRight size={18} />
            </button>
            <span className="calendar-month-label">
              {viewYear}年{viewMonth + 1}月
            </span>
          </div>

          <div className="calendar-toolbar-actions">
            <button
              type="button"
              className={`chip-btn ${showCourses ? 'active' : ''}`}
              style={{ height: 32 }}
              onClick={() => setShowCourses((s) => !s)}
            >
              <BookOpen size={13} />
              {showCourses ? '显示课程' : '隐藏课程'}
            </button>

            <div className="g-menu-wrap" ref={moreMenuRef}>
              <button
                type="button"
                className={`icon-btn icon-btn-sm ${moreMenuOpen ? 'active' : ''}`}
                onClick={() => setMoreMenuOpen((o) => !o)}
                aria-label="更多日历操作"
                aria-expanded={moreMenuOpen}
                title="更多操作"
              >
                <MoreVertical size={18} />
              </button>

              {moreMenuOpen && (
                <div className="g-menu g-menu-right" role="menu">
                  <button
                    type="button"
                    className="g-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onOpenImportExams();
                    }}
                  >
                    <GraduationCap size={15} />
                    <span className="g-menu-text">导入考试安排</span>
                  </button>
                  <button
                    type="button"
                    className="g-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setFirstWeekOpen(true);
                    }}
                  >
                    <CalendarCog size={15} />
                    <span className="g-menu-text">校准开学第 1 周</span>
                    {todayWeekNum >= 1 && todayWeekNum <= timetableSettings.totalWeeks && (
                      <span className="g-menu-hint">第{todayWeekNum}周</span>
                    )}
                  </button>
                  {!isSelectedWeekFirst && (
                    <button
                      type="button"
                      className="g-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setSelectedWeekAsFirst();
                      }}
                    >
                      <CalendarCog size={15} />
                      <span className="g-menu-text">将所选周设为第 1 周</span>
                    </button>
                  )}
                  <div className="g-menu-divider" />
                  <button
                    type="button"
                    className="g-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onJumpTimetable();
                    }}
                  >
                    <BookOpen size={15} />
                    <span className="g-menu-text">打开周课表</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="calendar-weekdays">
          {WEEKDAYS.map((wd) => (
            <div key={wd}>{wd}</div>
          ))}
        </div>

        <div className="calendar-grid">
          {cells.map((cell, cellIdx) => {
            const dayTasks = tasksByDate.get(cell.ymd) || [];
            const dayCourses = coursesByDate.get(cell.ymd) || [];
            const isSelected = cell.ymd === selectedYmd;
            const isMondayCell = cellIdx % 7 === 0;
            const rowWeekNum = isMondayCell
              ? getSemesterWeekForDate(cell.ymd, timetableSettings)
              : null;
            const showRowWeekBadge =
              rowWeekNum !== null &&
              rowWeekNum >= 1 &&
              rowWeekNum <= timetableSettings.totalWeeks;

            // Combine courses + tasks cleanly in cell preview (max 3 pills)
            const combined: Array<{
              key: string;
              kind: 'course' | 'task';
              label: string;
              color: string;
              completed?: boolean;
              windowSpan?: 'start' | 'mid' | 'end' | 'same';
              taskId?: string;
            }> = [
              ...dayCourses.map((s) => ({
                key: `c-${s.course.id}`,
                kind: 'course' as const,
                label: `${s.startTime} ${s.course.name}`,
                color: s.course.color,
              })),
              ...dayTasks.map((t) => {
                const isWin = isTimeWindowTask(t);
                let windowSpan: 'start' | 'mid' | 'end' | 'same' | undefined;
                let label = `${t.dueTime ? t.dueTime + ' ' : ''}${t.title}`;
                if (isWin && t.startDate && t.dueDate) {
                  if (t.startDate === t.dueDate) {
                    windowSpan = 'same';
                    label = `${t.startTime || ''}-${t.dueTime || ''} ${t.title}`.trim();
                  } else if (cell.ymd === t.startDate) {
                    windowSpan = 'start';
                    label = `开·${t.title}`;
                  } else if (cell.ymd === t.dueDate) {
                    windowSpan = 'end';
                    label = `止·${t.title}`;
                  } else {
                    windowSpan = 'mid';
                    label = `开放·${t.title}`;
                  }
                }
                return {
                  key: `t-${t.id}`,
                  kind: 'task' as const,
                  label,
                  color: listMap.get(t.listId)?.color || '#1A73E8',
                  completed: t.isCompleted,
                  windowSpan,
                  taskId: t.id,
                };
              }),
            ];

            const visiblePills = combined.slice(0, 3);
            const extraCount = combined.length - visiblePills.length;

            return (
              <div
                key={cell.ymd}
                className={`calendar-cell ${cell.inCurrentMonth ? '' : 'other-month'} ${
                  isSelected ? 'selected' : ''
                }`}
                onClick={() => setSelectedYmd(cell.ymd)}
              >
                <div className="calendar-cell-top">
                  {showRowWeekBadge ? (
                    <span
                      className={`cal-week-badge ${rowWeekNum === 1 ? 'first-week' : ''}`}
                      title={`本学期第 ${rowWeekNum} 周（点击顶部「设第1周」可调整）`}
                    >
                      <span className="cal-week-full">第{rowWeekNum}周</span>
                      <span className="cal-week-short">W{rowWeekNum}</span>
                    </span>
                  ) : (
                    <span className="cal-week-spacer" />
                  )}
                  <span className={`calendar-day-num ${cell.isToday ? 'today' : ''}`}>
                    {cell.dayNumber}
                  </span>
                </div>

                {visiblePills.map((item) =>
                  item.kind === 'course' ? (
                    <div
                      key={item.key}
                      className="cal-course-pill"
                      style={{
                        borderLeftColor: item.color,
                        ['--card-accent' as string]: item.color,
                      }}
                      title={`课程：${item.label}`}
                    >
                      {item.label}
                    </div>
                  ) : (
                    <div
                      key={item.key}
                      className={`cal-pill ${item.completed ? 'completed' : ''} ${
                        item.windowSpan === 'mid' ? 'window-mid' : ''
                      }`}
                      style={
                        item.windowSpan === 'mid'
                          ? { borderColor: item.color, color: item.color }
                          : { background: item.color }
                      }
                      title={item.label}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedYmd(cell.ymd);
                        if (item.taskId) onSelectTask(item.taskId);
                      }}
                    >
                      {item.label}
                    </div>
                  ),
                )}
                {extraCount > 0 && <div className="cal-more">+{extraCount} 项</div>}

                {combined.length > 0 && (
                  <div className="cal-dots-mobile">
                    {combined.slice(0, 4).map((item) => (
                      <span
                        key={item.key}
                        className="cal-dot"
                        style={{
                          background: item.color,
                          opacity: item.completed ? 0.35 : 1,
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <aside className="calendar-agenda">
        <div className="agenda-header">
          <div>
            <h2 className="agenda-date-title">{formatFullDateCN(selectedYmd)}</h2>
            <span className="view-subtitle">
              <button
                type="button"
                className="agenda-week-inline-btn"
                onClick={() => setFirstWeekOpen(true)}
                title={`第 1 周周一：${currentStartMonday}，点击校准`}
              >
                {selectedWeekNum >= 1 && selectedWeekNum <= timetableSettings.totalWeeks
                  ? `第 ${selectedWeekNum} 周`
                  : selectedWeekNum < 1
                    ? '开学前'
                    : `第 ${selectedWeekNum} 周`}
              </button>
              {' · '}
              {selectedDayCourses.length} 节课 · {selectedDayTasks.length} 项待办
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onQuickAddForDate(selectedYmd)}
            title="在这一天新建日程"
            aria-label="在这一天新建日程"
          >
            <Plus size={18} />
          </button>
        </div>

        {/* Courses of selected day */}
        {selectedDayCourses.length > 0 && (
          <div className="agenda-section">
            <div className="agenda-section-label">
              <span>当日课程</span>
              <button
                type="button"
                className="btn-text"
                style={{ height: 24, padding: '0 6px', fontSize: 11.5, color: 'var(--primary)' }}
                onClick={onJumpTimetable}
              >
                去课表
              </button>
            </div>
            <div className="agenda-course-list">
              {selectedDayCourses.map((s) => (
                <div
                  key={s.course.id}
                  className="agenda-course-card"
                  style={{ borderLeftColor: s.course.color }}
                  onClick={() => onPreviewCourse(s.course, selectedYmd)}
                >
                  <div className="agenda-course-name">{s.course.name}</div>
                  <div className="agenda-course-meta">
                    <span>
                      <Clock size={11} /> {s.startTime}-{s.endTime} (第{s.course.startPeriod}-{s.course.endPeriod}节)
                    </span>
                    {s.course.location && (
                      <span>
                        <MapPin size={11} /> {s.course.location}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tasks of selected day */}
        <div className="agenda-section">
          <div className="agenda-section-label">
            <span>当日待办</span>
          </div>
          {selectedDayTasks.length === 0 ? (
            <div className="empty-state" style={{ padding: '28px 12px' }}>
              <p className="empty-desc">这一天还没有待办任务</p>
              <button
                type="button"
                className="btn-tonal"
                style={{ marginTop: 6 }}
                onClick={() => onQuickAddForDate(selectedYmd)}
              >
                <Plus size={15} />
                添加这天的任务
              </button>
            </div>
          ) : (
            <div>
              {selectedDayTasks.map((t) => (
                <TaskRow
                  key={t.id}
                  task={t}
                  list={listMap.get(t.listId)}
                  subtasks={subtasksByTask.get(t.id) || []}
                  showListBadge
                  selected={selectedTaskId === t.id}
                  onSelect={() => onSelectTask(t.id)}
                  onToggleComplete={() => onToggleComplete(t.id)}
                  onToggleStar={() => onToggleStar(t.id)}
                />
              ))}
            </div>
          )}
        </div>
      </aside>

      <FirstWeekModal
        open={firstWeekOpen}
        settings={timetableSettings}
        anchorDateYmd={selectedYmd}
        onClose={() => setFirstWeekOpen(false)}
        onSave={onUpdateTimetableSettings}
      />
    </div>
  );
}
