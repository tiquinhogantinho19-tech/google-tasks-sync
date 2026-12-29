import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarCog,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Minus,
  MoreVertical,
  Pencil,
  Plus,
  Settings,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  WEEKDAY_NAMES_MON,
  type CourseItem,
  type PeriodTime,
  type TimetableSettings,
} from '../types';
import type { CourseInput } from '../hooks/useTasksApp';
import { getTodayYMD } from '../utils/date';
import { useCurrentDate } from '../hooks/useCurrentDate';
import {
  DEFAULT_PERIODS,
  SCHEDULE_PRESETS,
  computeSemesterStartFromWeek,
  formatCourseWeeksLabel,
  getCourseTimeRange,
  getDatesForWeek,
  getDayOfWeekMon1,
  getSemesterWeekForDate,
  getWeekDateRange,
  isCourseActiveInWeek,
  normalizeToMondayYMD,
} from '../utils/timetable';
import { playSoftSwitchTick } from '../utils/uiSound';
import { CourseEditModal, CoursePreviewModal } from './CourseModals';
import { CourseLine } from './CourseLine';
import { FirstWeekModal } from './FirstWeekModal';
import { detectDuplicateCourseGroups } from '../utils/courseDedupe';

interface TimetableViewProps {
  courses: CourseItem[];
  settings: TimetableSettings;
  onAddCourse: (input: CourseInput) => void;
  onUpdateCourse: (id: string, patch: Partial<Omit<CourseItem, 'id' | 'createdAt'>>) => void;
  onDeleteCourse: (id: string) => void;
  onRemoveCourseWeeks: (id: string, weeks: number[]) => void;
  onUpdateSettings: (next: TimetableSettings) => void;
  onOpenImport: () => void;
  onOpenSmartQuery: () => void;
  onOpenDedupe: () => void;
  onExportIcs: () => void;
}

type CourseGroup = { courses: CourseItem[]; startPeriod: number; endPeriod: number };
type WeekSlot = { course: CourseItem; colIndex: number; colCount: number } | CourseGroup;

// Each set of overlapping periods can use the full width of its own day.
function layoutOverlappingDayCourses(dayCourses: CourseItem[], viewWeek: number, maxColumns: number): WeekSlot[] {
  if (dayCourses.length === 0) return [];
  const sorted = [...dayCourses].sort((a, b) => {
    if (a.startPeriod !== b.startPeriod) return a.startPeriod - b.startPeriod;
    const aActive = isCourseActiveInWeek(a, viewWeek) ? 0 : 1;
    const bActive = isCourseActiveInWeek(b, viewWeek) ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return a.startWeek - b.startWeek;
  });

  // Partition into connected overlap clusters
  const clusters: CourseItem[][] = [];
  let currentCluster: CourseItem[] = [];
  let clusterMaxEnd = -1;

  for (const c of sorted) {
    if (currentCluster.length === 0 || c.startPeriod <= clusterMaxEnd) {
      currentCluster.push(c);
      clusterMaxEnd = Math.max(clusterMaxEnd, c.endPeriod);
    } else {
      clusters.push(currentCluster);
      currentCluster = [c];
      clusterMaxEnd = c.endPeriod;
    }
  }
  if (currentCluster.length > 0) clusters.push(currentCluster);

  const placed: WeekSlot[] = [];
  for (const cluster of clusters) {
    const colEnds: number[] = [];
    const assigned: Array<{ course: CourseItem; colIndex: number }> = [];

    for (const c of cluster) {
      let colIdx = colEnds.findIndex((endP) => endP < c.startPeriod);
      if (colIdx === -1) {
        colIdx = colEnds.length;
        colEnds.push(c.endPeriod);
      } else {
        colEnds[colIdx] = c.endPeriod;
      }
      assigned.push({ course: c, colIndex: colIdx });
    }

    const colCount = colEnds.length;
    if (colCount > maxColumns) {
      placed.push({ courses: cluster, startPeriod: cluster[0].startPeriod, endPeriod: Math.max(...colEnds) });
      continue;
    }
    for (const item of assigned) {
      placed.push({ course: item.course, colIndex: item.colIndex, colCount });
    }
  }
  return placed;
}

export function TimetableView({
  courses,
  settings,
  onAddCourse,
  onUpdateCourse,
  onDeleteCourse,
  onRemoveCourseWeeks,
  onUpdateSettings,
  onOpenImport,
  onOpenSmartQuery,
  onOpenDedupe,
  onExportIcs,
}: TimetableViewProps) {
  const todayYmd = useCurrentDate();
  const realCurrentWeek = Math.max(
    1,
    Math.min(settings.totalWeeks, getSemesterWeekForDate(todayYmd, settings)),
  );
  const [viewWeek, setViewWeek] = useState(realCurrentWeek);
  const [showInactive, setShowInactive] = useState(false);
  const [mobileDay, setMobileDay] = useState(() => getDayOfWeekMon1(todayYmd));
  const [mobileViewMode, setMobileViewMode] = useState<'day' | 'grid'>(() => {
    try {
      const saved = localStorage.getItem('gts_tt_mobile_mode');
      if (saved === 'day' || saved === 'grid') return saved;
    } catch {
      // ignore
    }
    return 'day';
  });

  const toggleMobileViewMode = () => {
    playSoftSwitchTick();
    setMobileViewMode((m) => {
      const next = m === 'day' ? 'grid' : 'day';
      try {
        localStorage.setItem('gts_tt_mobile_mode', next);
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Read-only mode (default) vs Edit mode so tapping a course previews details instead of opening edit form
  const [editMode, setEditMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('gts_tt_edit_mode_v1') === 'edit';
    } catch {
      return false;
    }
  });

  const toggleEditMode = () => {
    playSoftSwitchTick();
    setEditMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('gts_tt_edit_mode_v1', next ? 'edit' : 'readonly');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [previewCourse, setPreviewCourse] = useState<CourseItem | null>(null);

  // 当用户重新设置了开学第 1 周或总周数时，课表视图自动跟随切到新的本周
  useEffect(() => {
    setViewWeek(realCurrentWeek);
  }, [settings.semesterStartDate, realCurrentWeek]);

  const [courseModal, setCourseModal] = useState<{
    open: boolean;
    editing: CourseItem | null;
    defaultDay?: number;
    defaultPeriod?: number;
  }>({ open: false, editing: null });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [firstWeekOpen, setFirstWeekOpen] = useState(false);
  const [group, setGroup] = useState<CourseGroup | null>(null);
  const [maxColumns, setMaxColumns] = useState(1);
  const dayColumn = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dayColumn.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      // Keep each course at least 44px wide after the gutters.
      setMaxColumns(Math.max(1, Math.floor(entry.contentRect.width / 48)));
    });
    observer.observe(dayColumn.current);
    return () => observer.disconnect();
  }, []);

  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const swipeStartRef = useRef<{ x: number; y: number; scrollLeft: number } | null>(null);

  const handleSwipeStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) {
      swipeStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    swipeStartRef.current = {
      x: t.clientX,
      y: t.clientY,
      scrollLeft: e.currentTarget.scrollLeft,
    };
  };

  const handleDaySwipeEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    if (dx < 0) {
      if (mobileDay < 7) {
        playSoftSwitchTick();
        setMobileDay((d) => d + 1);
      } else if (viewWeek < settings.totalWeeks) {
        playSoftSwitchTick();
        setViewWeek((w) => w + 1);
        setMobileDay(1);
      }
    } else if (mobileDay > 1) {
      playSoftSwitchTick();
      setMobileDay((d) => d - 1);
    } else if (viewWeek > 1) {
      playSoftSwitchTick();
      setViewWeek((w) => w - 1);
      setMobileDay(7);
    }
  };

  const handleWeekSwipeEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    // Ignore horizontal pan if the wide grid itself scrolled horizontally
    if (Math.abs(e.currentTarget.scrollLeft - start.scrollLeft) > 8) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.7) return;
    if (dx < 0 && viewWeek < settings.totalWeeks) {
      playSoftSwitchTick();
      setViewWeek((w) => w + 1);
    } else if (dx > 0 && viewWeek > 1) {
      playSoftSwitchTick();
      setViewWeek((w) => w - 1);
    }
  };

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

  const periods = settings.periods.length > 0 ? settings.periods : DEFAULT_PERIODS;
  const maxCoursePeriod = courses.reduce((m, c) => Math.max(m, c.endPeriod), 0);
  const totalRows = Math.max(periods.length, maxCoursePeriod, 1);

  const visiblePeriods = useMemo(
    () =>
      Array.from({ length: Math.min(14, totalRows) }, (_, idx) => {
        const p = idx + 1;
        return periods.find((item) => item.period === p) || { period: p, start: '', end: '' };
      }),
    [periods, totalRows],
  );

  // Dynamically expand row height when school uses big-slot mode (<= 7 periods/day, e.g. 08:30-10:30)
  const isBigSlotSchedule = visiblePeriods.length <= 7;
  const ROW_H = isBigSlotSchedule ? 104 : 58;

  const weekDates = useMemo(() => getDatesForWeek(viewWeek, settings), [viewWeek, settings]);

  const visibleCourses = useMemo(
    () => courses.filter((c) => showInactive || isCourseActiveInWeek(c, viewWeek)),
    [courses, showInactive, viewWeek],
  );

  const duplicateGroups = useMemo(() => detectDuplicateCourseGroups(courses), [courses]);

  const daySlotsByDay = useMemo(() => {
    const byDay = new Map<number, CourseItem[]>();
    for (const c of visibleCourses) {
      const arr = byDay.get(c.dayOfWeek);
      if (arr) arr.push(c);
      else byDay.set(c.dayOfWeek, [c]);
    }
    return [1, 2, 3, 4, 5, 6, 7].map((day) =>
      layoutOverlappingDayCourses(byDay.get(day) || [], viewWeek, maxColumns),
    );
  }, [visibleCourses, viewWeek, maxColumns]);

  const mobileDayCourses = useMemo(
    () =>
      visibleCourses
        .filter((c) => c.dayOfWeek === mobileDay)
        .sort((a, b) => a.startPeriod - b.startPeriod),
    [visibleCourses, mobileDay],
  );

  function openCourse(course: CourseItem) {
    setGroup(null);
    if (editMode) setCourseModal({ open: true, editing: course });
    else setPreviewCourse(course);
  }

  function renderCourse(course: CourseItem) {
    const range = getCourseTimeRange(course, settings);
    const active = isCourseActiveInWeek(course, viewWeek);
    return (
      <div key={course.id} className={active ? '' : 'tt-inactive'}>
        <CourseLine
          session={{ course, startTime: range.start, endTime: range.end }}
          showPeriod
          onOpen={() => openCourse(course)}
        />
        {!active && <span className="tt-inactive-label">{formatCourseWeeksLabel(course)}</span>}
      </div>
    );
  }

  return (
    <div className="timetable-root">
      <div className="planner-toolbar timetable-header">
        <div className="planner-nav">
          <button
            type="button"
            className="planner-title tt-week-heading"
            onClick={() => setFirstWeekOpen(true)}
            title={`第 1 周周一为 ${normalizeToMondayYMD(settings.semesterStartDate)}，点击调整`}
            aria-live="polite"
          >
            第 {viewWeek} 周
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setViewWeek((w) => w - 1)}
            aria-label="上一周"
            disabled={viewWeek <= 1}
          >
            <ChevronLeft size={19} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setViewWeek((w) => w + 1)}
            aria-label="下一周"
            disabled={viewWeek >= settings.totalWeeks}
          >
            <ChevronRight size={19} />
          </button>
          {viewWeek !== realCurrentWeek && (
            <button
              type="button"
              className="btn-text tt-today-chip"
              onClick={() => {
                setViewWeek(realCurrentWeek);
                setMobileDay(getDayOfWeekMon1(todayYmd));
              }}
            >
              本周
            </button>
          )}
        </div>

        <div className="planner-actions">
          {editMode && (
            <button
              type="button"
              className="icon-btn active"
              onClick={toggleEditMode}
              aria-label="退出编辑模式"
              title="退出编辑模式"
            >
              <Pencil size={16} />
            </button>
          )}
          <button
            type="button"
            className="btn-text tt-mode-toggle-btn"
            onClick={toggleMobileViewMode}
            title={mobileViewMode === 'grid' ? '按天查看' : '查看全周'}
          >
            {mobileViewMode === 'grid' ? '按天' : '全周'}
          </button>
          <div className="g-menu-wrap" ref={moreMenuRef}>
            <button
              type="button"
              className={`icon-btn tt-more-btn ${moreMenuOpen ? 'active' : ''}`}
              onClick={() => setMoreMenuOpen((o) => !o)}
              aria-label="更多课表操作"
              aria-expanded={moreMenuOpen}
              title="导入与设置"
            >
              <MoreVertical size={18} />
              {duplicateGroups.length > 0 && <span className="tt-more-alert-dot" aria-hidden="true" />}
            </button>

            {moreMenuOpen && (
              <div className="g-menu g-menu-right" role="menu">
                <button
                  type="button"
                  className="g-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenImport();
                  }}
                >
                  <Upload size={15} />
                  <span className="g-menu-text">导入与分享</span>
                </button>
                <button
                  type="button"
                  className="g-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenSmartQuery();
                  }}
                >
                  <FileSpreadsheet size={15} />
                  <span className="g-menu-text">学院总课表</span>
                </button>
                <button
                  type="button"
                  className="g-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onExportIcs();
                  }}
                >
                  <Download size={15} />
                  <span className="g-menu-text">导出到系统日历 (.ics)</span>
                </button>
                {duplicateGroups.length > 0 && (
                  <button
                    type="button"
                    className="g-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onOpenDedupe();
                    }}
                  >
                    <Sparkles size={15} />
                    <span className="g-menu-text">课程去重</span>
                    <span className="g-menu-badge">{duplicateGroups.length}</span>
                  </button>
                )}
                <div className="g-menu-divider" />
                <button
                  type="button"
                  className="g-menu-item"
                  role="menuitemcheckbox"
                  aria-checked={editMode}
                  onClick={() => {
                    toggleEditMode();
                    setMoreMenuOpen(false);
                  }}
                >
                  <span className="g-menu-check">{editMode && <Check size={14} />}</span>
                  <span className="g-menu-text">编辑模式</span>
                </button>
                <button
                  type="button"
                  className="g-menu-item"
                  role="menuitemcheckbox"
                  aria-checked={showInactive}
                  onClick={() => setShowInactive((s) => !s)}
                >
                  <span className="g-menu-check">{showInactive && <Check size={14} />}</span>
                  <span className="g-menu-text">显示非本周课程</span>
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
                <button
                  type="button"
                  className="g-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setSettingsOpen(true);
                  }}
                >
                  <Settings size={15} />
                  <span className="g-menu-text">作息与节次</span>
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="page-add"
            onClick={() => setCourseModal({
              open: true,
              editing: null,
              defaultDay: mobileViewMode === 'day' && window.matchMedia('(max-width: 768px)').matches
                ? mobileDay : getDayOfWeekMon1(todayYmd),
            })}
            aria-label="添加课程"
            title="添加课程"
          >
            <Plus size={19} />
            <span>添加课程</span>
          </button>
        </div>
      </div>

      {mobileViewMode === 'day' && (
        <div className="tt-mobile-bar">
          <div className="tt-mobile-days">
            {WEEKDAY_NAMES_MON.map((label, idx) => {
              const day = idx + 1;
              const ymd = weekDates[idx];
              const isToday = ymd === todayYmd;
              const hasClass = visibleCourses.some((c) => c.dayOfWeek === day);
              return (
                <button
                  key={label}
                  type="button"
                  className={`tt-mobile-day-btn ${mobileDay === day ? 'active' : ''} ${
                    isToday ? 'today' : ''
                  }`}
                  aria-pressed={mobileDay === day}
                  aria-label={`${ymd} ${label}${hasClass ? ' 有课' : ''}`}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => setMobileDay(day)}
                >
                  <span className="tt-mobile-wd">{label.replace('周', '')}</span>
                  <span className="tt-mobile-date">{Number(ymd.slice(8))}</span>
                  {hasClass && <span className="tt-mobile-dot" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {mobileViewMode === 'day' && (
        <div
          className="tt-mobile-list"
          onTouchStart={handleSwipeStart}
          onTouchEnd={handleDaySwipeEnd}
        >
          <div className="tt-selected-date">
            {Number(weekDates[mobileDay - 1].slice(5, 7))}月{Number(weekDates[mobileDay - 1].slice(8))}日
            {' · '}{WEEKDAY_NAMES_MON[mobileDay - 1]}
          </div>
          {mobileDayCourses.length === 0 && (
            <div className="planner-empty">
              {courses.length > 0 ? '当天没有课程' : (
                <button type="button" className="btn-tonal" onClick={onOpenImport}>
                  <Upload size={16} />
                  导入课表
                </button>
              )}
            </div>
          )}
          {mobileDayCourses.map(renderCourse)}
        </div>
      )}

      {/* Desktop & Mobile Full-Week Grid */}
      <div
        className={`tt-grid-scroll ${mobileViewMode === 'day' ? 'hide-on-mobile' : ''}`}
        onTouchStart={handleSwipeStart}
        onTouchEnd={handleWeekSwipeEnd}
      >
        <div className="tt-grid-head">
          <div className="tt-time-col-head">
            <span className="tt-head-desktop-label">节次/时间</span>
            <span className="tt-head-mobile-label">
              {weekDates[0] ? `${Number(weekDates[0].slice(5, 7))}月` : '节次'}
            </span>
          </div>
          {WEEKDAY_NAMES_MON.map((wd, idx) => {
            const ymd = weekDates[idx];
            const isToday = ymd === todayYmd;
            return (
              <div key={wd} className={`tt-day-head ${isToday ? 'today' : ''}`}>
                <span className="tt-head-desktop-label">{wd}</span>
                <span className="tt-head-mobile-label">{wd.replace('周', '')}</span>
                <span className="tt-day-sub tt-head-desktop-label">{ymd.slice(5)}</span>
                <span className="tt-day-sub tt-head-mobile-label">{Number(ymd.slice(8))}</span>
              </div>
            );
          })}
        </div>

        <div className="tt-grid-body" style={{ height: visiblePeriods.length * ROW_H }}>
          <div className="tt-time-axis">
            {visiblePeriods.map((p) => (
              <div key={p.period} className="tt-period-slot" style={{ height: ROW_H }}>
                <span className="tt-period-num">{p.period}</span>
                {p.start && <span className="tt-period-clock">{p.start}</span>}
                {p.end && <span className="tt-period-clock tt-period-end">{p.end}</span>}
              </div>
            ))}
          </div>

          {[1, 2, 3, 4, 5, 6, 7].map((day) => {
            const isTodayCol = weekDates[day - 1] === todayYmd;
            const laidOut = daySlotsByDay[day - 1];
            return (
              <div
                key={day}
                ref={day === 1 ? dayColumn : undefined}
                className={`tt-day-col ${isTodayCol ? 'today-col' : ''}`}
                style={{ height: visiblePeriods.length * ROW_H }}
              >
                {visiblePeriods.map((p) => (
                  <div
                    key={p.period}
                    className={`tt-bg-cell ${editMode ? 'editable' : 'readonly'}`}
                    style={{ height: ROW_H }}
                    onClick={() => {
                      if (!editMode) return;
                      setCourseModal({
                        open: true,
                        editing: null,
                        defaultDay: day,
                        defaultPeriod: p.period,
                      });
                    }}
                    title={
                      editMode
                        ? `点击在${WEEKDAY_NAMES_MON[day - 1]}第${p.period}节添加课程`
                        : undefined
                    }
                  />
                ))}

                {laidOut.map(slot => {
                  if ('courses' in slot) {
                    const { courses: groupCourses, startPeriod, endPeriod } = slot;
                    const label = groupCourses.map(c => c.name).join('、');
                    return (
                      <button
                        key={`group-${startPeriod}`}
                        type="button"
                        className="tt-course-card tt-group"
                        style={{ top: (startPeriod - 1) * ROW_H + 2, height: (endPeriod - startPeriod + 1) * ROW_H - 4 }}
                        title={label}
                        aria-label={`${WEEKDAY_NAMES_MON[day - 1]}，${groupCourses.length} 门课程，${label}`}
                        aria-haspopup="dialog"
                        onClick={() => setGroup(slot)}
                      >
                        <span>{groupCourses.length} 门</span>
                        <span className="tt-group-colors">
                          {groupCourses.slice(0, 3).map(c => <i key={c.id} style={{ background: c.color }} />)}
                        </span>
                      </button>
                    );
                  }
                  const { course, colIndex, colCount } = slot;
                  const activeNow = isCourseActiveInWeek(course, viewWeek);
                  const range = getCourseTimeRange(course, settings);
                  const top = (course.startPeriod - 1) * ROW_H + 2;
                  const span = Math.max(1, course.endPeriod - course.startPeriod + 1);
                  const height = span * ROW_H - 4;
                  const widthPct = 100 / colCount;
                  const leftPct = colIndex * widthPct;
                  const courseInfo = [course.name, formatCourseWeeksLabel(course), `${range.start}-${range.end}`,
                    course.location, course.teacher].filter(Boolean).join(' · ');

                  return (
                    <button
                      key={course.id}
                      type="button"
                      className={`tt-course-card ${activeNow ? '' : 'inactive'} ${
                        colCount > 1 ? 'compact-split' : ''
                      }`}
                      style={{
                        top,
                        height,
                        left: `calc(${leftPct}% + 2px)`,
                        width: `calc(${widthPct}% - 4px)`,
                        right: 'auto',
                        borderLeftColor: course.color,
                        ['--card-accent' as string]: course.color,
                      }}
                      title={courseInfo}
                      aria-label={courseInfo}
                      onClick={() => openCourse(course)}
                    >
                      <div className="tt-course-title">{course.name}</div>
                      {(isBigSlotSchedule || span >= 2 || course.startTime) && colCount === 1 && (
                        <div className="tt-course-time-tag">
                          {range.start}-{range.end}
                        </div>
                      )}
                      {course.location && <div className="tt-course-loc">{course.location}</div>}
                      {(colCount > 1 || !activeNow) && (
                        <div className="tt-week-range-tag">{formatCourseWeeksLabel(course)}</div>
                      )}
                      {(span >= 2 || isBigSlotSchedule) && colCount === 1 && course.teacher && (
                        <div className="tt-course-teacher">{course.teacher}</div>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {group && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="tt-group-heading"
          onClick={() => setGroup(null)}>
          <div className="modal-card tt-group-picker" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title" id="tt-group-heading">
                {WEEKDAY_NAMES_MON[group.courses[0].dayOfWeek - 1]} · 第 {group.startPeriod}
                {group.startPeriod !== group.endPeriod && `–${group.endPeriod}`} 节
              </h3>
              <button type="button" autoFocus className="icon-btn" aria-label="关闭" onClick={() => setGroup(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">{group.courses.map(renderCourse)}</div>
          </div>
        </div>
      )}

      {previewCourse && (
        <CoursePreviewModal
          course={previewCourse}
          settings={settings}
          contextWeek={viewWeek}
          onClose={() => setPreviewCourse(null)}
          onEdit={() => {
            const target = previewCourse;
            setPreviewCourse(null);
            setCourseModal({ open: true, editing: target });
          }}
        />
      )}

      {/* Add / Edit Course Modal */}
      {courseModal.open && (
        <CourseEditModal
          editing={courseModal.editing}
          existingCourses={courses}
          viewWeek={viewWeek}
          periods={visiblePeriods}
          defaultDay={courseModal.defaultDay || 1}
          defaultPeriod={courseModal.defaultPeriod || 1}
          onClose={() => setCourseModal({ open: false, editing: null })}
          onSave={(input) => {
            if (courseModal.editing) {
              onUpdateCourse(courseModal.editing.id, input);
            } else {
              onAddCourse(input);
            }
          }}
          onRemoveSingleWeek={
            courseModal.editing
              ? (weekNum) => {
                  onRemoveCourseWeeks(courseModal.editing!.id, [weekNum]);
                  setCourseModal({ open: false, editing: null });
                }
              : undefined
          }
          onDelete={
            courseModal.editing
              ? () => {
                  onDeleteCourse(courseModal.editing!.id);
                  setCourseModal({ open: false, editing: null });
                }
              : undefined
          }
        />
      )}

      {/* Semester & Dynamic Period Settings Modal */}
      {settingsOpen && (
        <TimetableSettingsModal
          settings={settings}
          duplicateCount={duplicateGroups.length}
          onOpenDedupe={() => {
            setSettingsOpen(false);
            onOpenDedupe();
          }}
          onClose={() => setSettingsOpen(false)}
          onSave={(next) => {
            onUpdateSettings(next);
            setSettingsOpen(false);
          }}
        />
      )}

      {/* Quick First Week Alignment Modal */}
      <FirstWeekModal
        open={firstWeekOpen}
        settings={settings}
        onClose={() => setFirstWeekOpen(false)}
        onSave={onUpdateSettings}
      />
    </div>
  );
}

interface TimetableSettingsModalProps {
  settings: TimetableSettings;
  duplicateCount: number;
  onOpenDedupe: () => void;
  onClose: () => void;
  onSave: (next: TimetableSettings) => void;
}

function TimetableSettingsModal({
  settings,
  duplicateCount,
  onOpenDedupe,
  onClose,
  onSave,
}: TimetableSettingsModalProps) {
  const todayYmd = getTodayYMD();
  const [semesterName, setSemesterName] = useState(settings.semesterName);
  const [semesterStartDate, setSemesterStartDate] = useState(() =>
    normalizeToMondayYMD(settings.semesterStartDate),
  );
  const [totalWeeks, setTotalWeeks] = useState(settings.totalWeeks);
  const [periods, setPeriods] = useState<PeriodTime[]>(settings.periods.map((p) => ({ ...p })));

  const normalizedStart = normalizeToMondayYMD(semesterStartDate);
  const week1Range = getWeekDateRange(1, normalizedStart);
  const previewTodayWeek = getSemesterWeekForDate(todayYmd, {
    ...settings,
    semesterStartDate: normalizedStart,
    totalWeeks,
  });

  const setByTodayWeek = (weekNum: number) => {
    const clamped = Math.max(1, Math.min(25, weekNum));
    setSemesterStartDate(computeSemesterStartFromWeek(clamped, todayYmd));
  };

  const updatePeriod = (idx: number, field: 'start' | 'end', value: string) => {
    setPeriods((prev) => prev.map((p, i) => (i === idx ? { ...p, [field]: value } : p)));
  };

  const addPeriodRow = () => {
    if (periods.length >= 14) return;
    const last = periods[periods.length - 1];
    setPeriods((prev) => [
      ...prev,
      {
        period: prev.length + 1,
        start: last?.end || '19:00',
        end: last?.end || '20:40',
      },
    ]);
  };

  const removePeriodRow = (idx: number) => {
    if (periods.length <= 2) return;
    setPeriods((prev) =>
      prev.filter((_, i) => i !== idx).map((p, i) => ({ ...p, period: i + 1 })),
    );
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">学期与作息</h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="detail-row-inputs">
            <div className="detail-field">
              <label className="detail-label" htmlFor="sem-name">学期名称</label>
              <input
                id="sem-name"
                type="text"
                className="field-control"
                value={semesterName}
                onChange={(e) => setSemesterName(e.target.value)}
              />
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="sem-weeks">学期总周数</label>
              <input
                id="sem-weeks"
                type="number"
                min={8}
                max={25}
                className="field-control"
                value={totalWeeks}
                onChange={(e) => setTotalWeeks(Number(e.target.value) || 20)}
              />
            </div>
          </div>

          <div className="detail-field">
            <label className="detail-label" htmlFor="sem-start">
              第 1 周（自动对齐周一）
            </label>
            <div className="detail-row-inputs semester-start">
              <input
                id="sem-start"
                type="date"
                className="field-control"
                value={semesterStartDate}
                onChange={(e) => {
                  if (e.target.value) setSemesterStartDate(e.target.value);
                }}
              />
              <div className="week-stepper-row compact" role="group" aria-label="当前周">
                <button
                  type="button"
                  className="icon-btn icon-btn-sm week-stepper-btn"
                  onClick={() => setByTodayWeek(Math.max(1, previewTodayWeek - 1))}
                  aria-label="当前周数减一"
                >
                  <Minus size={14} />
                </button>
                <span className="week-stepper-compact-label">
                  {previewTodayWeek >= 1 ? <>第 <strong>{previewTodayWeek}</strong> 周</> : '未开学'}
                </span>
                <button
                  type="button"
                  className="icon-btn icon-btn-sm week-stepper-btn"
                  onClick={() => setByTodayWeek(previewTodayWeek < 1 ? 1 : previewTodayWeek + 1)}
                  aria-label="当前周数加一"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
            <span className="fw-hint">
              {week1Range.monday} 至 {week1Range.sunday.slice(5)}
              {' · '}
              <button
                type="button"
                className="agenda-week-link"
                onClick={() => setSemesterStartDate(normalizeToMondayYMD(todayYmd))}
              >
                本周设为第 1 周
              </button>
            </span>
          </div>

          <div className="detail-field">
            <span className="detail-label">作息模板</span>
            <div className="quick-chips">
              {SCHEDULE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="chip-btn"
                  title={preset.desc}
                  onClick={() => setPeriods(preset.periods.map((p) => ({ ...p })))}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="detail-field">
            <div className="detail-label" style={{ justifyContent: 'space-between' }}>
              <span>节次（{periods.length}）</span>
              <button
                type="button"
                className="btn-text"
                style={{ color: 'var(--primary)' }}
                onClick={addPeriodRow}
                disabled={periods.length >= 14}
              >
                <Plus size={13} />
                添加一节
              </button>
            </div>
            <div className="period-editor-grid">
              {periods.map((p, idx) => (
                <div key={p.period} className="period-editor-row">
                  <span className="period-editor-label">{p.period}</span>
                  <input
                    type="time"
                    className="field-control"
                    aria-label={`第 ${p.period} 节开始时间`}
                    value={p.start}
                    onChange={(e) => updatePeriod(idx, 'start', e.target.value)}
                  />
                  <span style={{ color: 'var(--text-muted)' }}>-</span>
                  <input
                    type="time"
                    className="field-control"
                    aria-label={`第 ${p.period} 节结束时间`}
                    value={p.end}
                    onChange={(e) => updatePeriod(idx, 'end', e.target.value)}
                  />
                  {periods.length > 2 && (
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      onClick={() => removePeriodRow(idx)}
                      aria-label={`删除第${p.period}节`}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button
            type="button"
            className="btn-text"
            style={{ color: 'var(--primary)', fontSize: 12.5 }}
            onClick={onOpenDedupe}
          >
            <Sparkles size={13} />
            课程去重{duplicateCount > 0 ? ` (${duplicateCount} 组)` : ''}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-text" onClick={onClose}>取消</button>
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                onSave({
                  semesterName: semesterName.trim() || '本学期',
                  semesterStartDate: normalizedStart,
                  totalWeeks: Math.max(8, Math.min(25, totalWeeks)),
                  periods,
                })
              }
            >
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
