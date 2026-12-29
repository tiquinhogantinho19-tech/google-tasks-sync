import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarCog,
  ChevronLeft,
  ChevronRight,
  Check,
  GraduationCap,
  MoreVertical,
  Plus,
} from 'lucide-react';
import type { CourseItem, Subtask, TaskItem, TaskList, TimetableSettings } from '../types';
import {
  buildMonthGrid,
  formatDateYMD,
  formatFullDateCN,
  parseDateYMD,
  getTaskSpanDates,
  isTimeWindowTask,
} from '../utils/date';
import { useCurrentDate } from '../hooks/useCurrentDate';
import { getCnHolidayInfo } from '../utils/cnHolidays';
import {
  getCoursesForDateSorted,
  getSemesterWeekForDate,
  normalizeToMondayYMD,
} from '../utils/timetable';
import { FirstWeekModal } from './FirstWeekModal';
import { CourseLine } from './CourseLine';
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
const EMPTY_SUBTASKS: Subtask[] = [];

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
  const todayYmd = useCurrentDate();
  const [selectedYmd, setSelectedYmd] = useState(todayYmd);
  const selectedDate = parseDateYMD(selectedYmd);
  const viewYear = selectedDate.getFullYear();
  const viewMonth = selectedDate.getMonth();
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

  const cells = useMemo(() => {
    const grid = buildMonthGrid(viewYear, viewMonth, todayYmd);
    // Drop trailing weeks that would only repeat dates from next month.
    while (grid.length > 28 && !grid[grid.length - 7].inCurrentMonth) grid.splice(-7);
    return grid;
  }, [viewYear, viewMonth, todayYmd]);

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
  const selectedDayCourses = useMemo(() => {
    if (!showCourses) return [];
    return coursesByDate.get(selectedYmd) ?? getCoursesForDateSorted(selectedYmd, courses, timetableSettings);
  }, [showCourses, coursesByDate, selectedYmd, courses, timetableSettings]);
  const selectedWeekNum = getSemesterWeekForDate(selectedYmd, timetableSettings);
  const selectedHoliday = getCnHolidayInfo(selectedYmd);
  const currentStartMonday = normalizeToMondayYMD(timetableSettings.semesterStartDate);

  const moveMonth = (offset: number) => {
    const target = new Date(viewYear, viewMonth + offset + 1, 0);
    target.setDate(Math.min(selectedDate.getDate(), target.getDate()));
    setSelectedYmd(formatDateYMD(target));
  };

  return (
    <div className="calendar-layout">
      <div className="calendar-main">
        <div className="planner-toolbar">
          <div className="planner-nav">
            <h1 className="planner-title" aria-live="polite">{viewYear}年{viewMonth + 1}月</h1>
            <button type="button" className="icon-btn" onClick={() => moveMonth(-1)} aria-label="上个月">
              <ChevronLeft size={19} />
            </button>
            <button type="button" className="icon-btn" onClick={() => moveMonth(1)} aria-label="下个月">
              <ChevronRight size={19} />
            </button>
          </div>
          <div className="planner-actions">
            <button type="button" className="btn-text" onClick={() => setSelectedYmd(todayYmd)}>
              今天
            </button>
            <div className="g-menu-wrap" ref={moreMenuRef}>
              <button
                type="button"
                className={`icon-btn ${moreMenuOpen ? 'active' : ''}`}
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
                    role="menuitemcheckbox"
                    aria-checked={showCourses}
                    onClick={() => {
                      setShowCourses((s) => !s);
                      setMoreMenuOpen(false);
                    }}
                  >
                    <span className="g-menu-check">{showCourses && <Check size={15} />}</span>
                    <span className="g-menu-text">显示课程</span>
                  </button>
                  <div className="g-menu-divider" />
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
                    <span className="g-menu-text">设置第 1 周</span>
                  </button>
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
            const holiday = getCnHolidayInfo(cell.ymd);

            return (
              <div
                key={cell.ymd}
                className={`calendar-cell ${cell.inCurrentMonth ? '' : 'other-month'} ${
                  isSelected ? 'selected' : ''
                } ${holiday ? `is-holiday-${holiday.kind}` : ''}`}
                onClick={() => setSelectedYmd(cell.ymd)}
              >
                <button
                  className="calendar-cell-top"
                  type="button"
                  aria-pressed={isSelected}
                  aria-current={cell.isToday ? 'date' : undefined}
                  aria-label={`${formatFullDateCN(cell.ymd)}${
                    holiday
                      ? `，${holiday.dayLabel || holiday.holidayName}（${holiday.badge}）`
                      : ''
                  }，${combined.length} 项安排`}
                >
                  {showRowWeekBadge ? (
                    <span
                      className="cal-week-badge"
                      title={`本学期第 ${rowWeekNum} 周`}
                    >
                      {rowWeekNum}周
                    </span>
                  ) : null}
                  <span className={`calendar-day-num ${cell.isToday ? 'today' : ''}`}>
                    {cell.dayNumber}
                  </span>
                  {holiday && (
                    <span
                      className={`cal-holiday-badge ${holiday.kind}`}
                      title={
                        holiday.kind === 'rest'
                          ? `${holiday.holidayName}放假`
                          : `${holiday.holidayName}调休上班`
                      }
                      aria-hidden="true"
                    >
                      {holiday.badge}
                    </span>
                  )}
                </button>

                {holiday?.dayLabel && (
                  <div className="cal-festival-label" title={holiday.holidayName}>
                    {holiday.dayLabel}
                  </div>
                )}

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
                    <button
                      type="button"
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
                    </button>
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
          <h2>{formatFullDateCN(selectedYmd).replace(/^\d+年/, '')}</h2>
          {selectedHoliday && (
            <span className={`agenda-holiday-pill ${selectedHoliday.kind}`}>
              {selectedHoliday.badge} ·{' '}
              {selectedHoliday.kind === 'rest'
                ? selectedHoliday.dayLabel || selectedHoliday.holidayName
                : `${selectedHoliday.holidayName}调休`}
            </span>
          )}
          {selectedWeekNum >= 1 && selectedWeekNum <= timetableSettings.totalWeeks && (
            <button
              type="button"
              className="agenda-week"
              onClick={() => setFirstWeekOpen(true)}
              title={`第 1 周周一为 ${currentStartMonday}，点击调整`}
            >
              第 {selectedWeekNum} 周
            </button>
          )}
          <button
            type="button"
            className="page-add"
            data-new-task
            onClick={() => onQuickAddForDate(selectedYmd)}
            title="在这一天新建任务"
            aria-label="在这一天新建任务"
          >
            <Plus size={20} />
          </button>
        </div>

        {selectedDayCourses.length > 0 && (
          <section aria-label="课程">
            {selectedDayCourses.map((session) => (
              <CourseLine
                key={session.course.id}
                session={session}
                onOpen={() => onPreviewCourse(session.course, selectedYmd)}
              />
            ))}
          </section>
        )}
        {selectedDayTasks.length > 0 && (
          <section aria-label="任务">
            {selectedDayTasks.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                list={listMap.get(t.listId)}
                subtasks={subtasksByTask.get(t.id) || EMPTY_SUBTASKS}
                contextDate={selectedYmd}
                showListBadge
                selected={selectedTaskId === t.id}
                onSelect={onSelectTask}
                onToggleComplete={onToggleComplete}
                onToggleStar={onToggleStar}
              />
            ))}
          </section>
        )}
        {!selectedDayCourses.length && !selectedDayTasks.length && (
          <p className="planner-empty">当天没有安排</p>
        )}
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
