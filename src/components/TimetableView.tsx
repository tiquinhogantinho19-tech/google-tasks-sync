import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarCog,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  MapPin,
  Minus,
  MoreVertical,
  Plus,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  COURSE_COLORS,
  WEEKDAY_NAMES_MON,
  type CourseItem,
  type PeriodTime,
  type TimetableSettings,
  type WeekParity,
} from '../types';
import type { CourseInput } from '../hooks/useTasksApp';
import { getTodayYMD } from '../utils/date';
import {
  DEFAULT_PERIODS,
  SCHEDULE_PRESETS,
  computeSemesterStartFromWeek,
  formatCourseWeeksLabel,
  formatWeeksCompact,
  getCourseActiveWeeks,
  getCourseTimeRange,
  getDatesForWeek,
  getDayOfWeekMon1,
  getSemesterWeekForDate,
  getWeekDateRange,
  isCourseActiveInWeek,
  normalizeToMondayYMD,
  pickCourseColor,
} from '../utils/timetable';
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
}

/**
 * 计算同一天内重叠节次课程的左右并排布局（类似 Google Calendar 重叠事件排版），
 * 防止前后半学期换课（如 1-8周线性代数 + 10-17周地球科学概论）或单双周课程在同格互相遮挡！
 */
function layoutOverlappingDayCourses(
  dayCourses: CourseItem[],
  viewWeek: number,
): Array<{ course: CourseItem; colIndex: number; colCount: number }> {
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

  const placed: Array<{ course: CourseItem; colIndex: number; colCount: number }> = [];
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

    const colCount = Math.max(1, colEnds.length);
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
}: TimetableViewProps) {
  const todayYmd = getTodayYMD();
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
    return 'grid';
  });

  const toggleMobileViewMode = () => {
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

  const mobileDayCourses = useMemo(
    () =>
      visibleCourses
        .filter((c) => c.dayOfWeek === mobileDay)
        .sort((a, b) => a.startPeriod - b.startPeriod),
    [visibleCourses, mobileDay],
  );

  return (
    <div className="timetable-root">
      <div className="view-header timetable-header">
        <div className="calendar-nav">
          <button
            type="button"
            className={`chip-btn tt-today-chip ${viewWeek === realCurrentWeek ? 'is-current-week' : ''}`}
            style={{ height: 32 }}
            onClick={() => setViewWeek(realCurrentWeek)}
          >
            本周
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => setViewWeek((w) => Math.max(1, w - 1))}
            aria-label="上一周"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            className="tt-week-heading"
            onClick={() => setFirstWeekOpen(true)}
            title={`第 ${viewWeek} 周（第 1 周周一：${normalizeToMondayYMD(settings.semesterStartDate)}，点击校准）`}
          >
            第 {viewWeek} 周
            {viewWeek === realCurrentWeek && <span className="week-now-tag">本周</span>}
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={() => setViewWeek((w) => Math.min(settings.totalWeeks, w + 1))}
            aria-label="下一周"
          >
            <ChevronRight size={18} />
          </button>
        </div>

        <div className="view-actions">
          {duplicateGroups.length > 0 && (
            <button
              type="button"
              className="chip-btn dedupe-trigger-btn tt-desktop-only-btn"
              style={{ height: 32 }}
              onClick={onOpenDedupe}
              title={`检测到 ${duplicateGroups.length} 组重复课程，点击 AI 一键去重`}
            >
              <Sparkles size={13} />
              去重 ({duplicateGroups.length})
            </button>
          )}

          <button
            type="button"
            className="chip-btn tt-mode-toggle-btn"
            style={{ height: 30 }}
            onClick={toggleMobileViewMode}
            title={mobileViewMode === 'grid' ? '切换为按天卡片视图' : '切换为全周网格视图'}
          >
            {mobileViewMode === 'grid' ? '按天' : '全周'}
          </button>

          <button
            type="button"
            className="btn-tonal tt-add-course-btn"
            style={{ height: 32 }}
            onClick={() => setCourseModal({ open: true, editing: null })}
            aria-label="排课"
            title="添加课程"
          >
            <Plus size={15} />
            <span className="tt-add-course-label">排课</span>
          </button>

          <div className="g-menu-wrap" ref={moreMenuRef}>
            <button
              type="button"
              className={`icon-btn icon-btn-sm tt-more-btn ${moreMenuOpen ? 'active' : ''}`}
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
                  <span className="g-menu-text">导入个人课表</span>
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
                  <span className="g-menu-text">查学院课表总表</span>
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
                    <span className="g-menu-text">AI 一键去重</span>
                    <span className="g-menu-badge">{duplicateGroups.length}</span>
                  </button>
                )}
                <div className="g-menu-divider" />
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
                  <span className="g-menu-text">校准开学第 1 周</span>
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
                  <span className="g-menu-text">作息与节次设置</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Day Bar (only shown in single-day card mode, hidden in full-week grid mode) */}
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
                  onClick={() => setMobileDay(day)}
                >
                  <span className="tt-mobile-wd">{label.replace('周', '')}</span>
                  <span className="tt-mobile-date">{ymd.slice(8)}</span>
                  {hasClass && <span className="tt-mobile-dot" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Mobile Day List View */}
      {mobileViewMode === 'day' && (
        <div className="tt-mobile-list">
          {mobileDayCourses.length === 0 ? (
            <div className="empty-state" style={{ padding: '44px 16px' }}>
              <h2 className="empty-title">{WEEKDAY_NAMES_MON[mobileDay - 1]} 没有排课</h2>
              <p className="empty-desc">可以导入学校课表（自动适配上下课时间），或点击右上角手动添加。</p>
              <button type="button" className="btn-tonal" onClick={onOpenImport}>
                <Upload size={15} />
                一键导入课表
              </button>
            </div>
          ) : (
            mobileDayCourses.map((course) => {
              const range = getCourseTimeRange(course, settings);
              const activeNow = isCourseActiveInWeek(course, viewWeek);
              return (
                <div
                  key={course.id}
                  className={`tt-mobile-card ${activeNow ? '' : 'inactive'}`}
                  style={{ borderLeftColor: course.color }}
                  onClick={() => setCourseModal({ open: true, editing: course })}
                >
                  <div className="tt-mobile-card-top">
                    <span className="tt-mobile-course-name">{course.name}</span>
                    <span className="meta-pill subtle">
                      {course.startPeriod === course.endPeriod
                        ? `第${course.startPeriod}节`
                        : `第${course.startPeriod}-${course.endPeriod}节`}
                    </span>
                  </div>
                  <div className="tt-mobile-card-meta">
                    <span>
                      <Clock size={12} /> {range.start}-{range.end}
                    </span>
                    {course.location && (
                      <span>
                        <MapPin size={12} /> {course.location}
                      </span>
                    )}
                    {course.teacher && (
                      <span>
                        <User size={12} /> {course.teacher}
                      </span>
                    )}
                    <span>{formatCourseWeeksLabel(course)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Desktop & Mobile Full-Week Grid */}
      <div className={`tt-grid-scroll ${mobileViewMode === 'day' ? 'hide-on-mobile' : ''}`}>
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
            const dayCourses = visibleCourses.filter((c) => c.dayOfWeek === day);
            const laidOut = layoutOverlappingDayCourses(dayCourses, viewWeek);
            return (
              <div
                key={day}
                className={`tt-day-col ${isTodayCol ? 'today-col' : ''}`}
                style={{ height: visiblePeriods.length * ROW_H }}
              >
                {visiblePeriods.map((p) => (
                  <div
                    key={p.period}
                    className="tt-bg-cell"
                    style={{ height: ROW_H }}
                    onClick={() =>
                      setCourseModal({
                        open: true,
                        editing: null,
                        defaultDay: day,
                        defaultPeriod: p.period,
                      })
                    }
                    title={`点击在${WEEKDAY_NAMES_MON[day - 1]}第${p.period}节添加课程`}
                  />
                ))}

                {laidOut.map(({ course, colIndex, colCount }) => {
                  const activeNow = isCourseActiveInWeek(course, viewWeek);
                  const range = getCourseTimeRange(course, settings);
                  const top = (course.startPeriod - 1) * ROW_H + 2;
                  const span = Math.max(1, course.endPeriod - course.startPeriod + 1);
                  const height = span * ROW_H - 4;
                  const widthPct = 100 / colCount;
                  const leftPct = colIndex * widthPct;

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
                      title={`${course.name} · ${formatCourseWeeksLabel(course)} · ${range.start}-${range.end}${
                        course.location ? ' · ' + course.location : ''
                      }${course.teacher ? ' · ' + course.teacher : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCourseModal({ open: true, editing: course });
                      }}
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

      {/* Add / Edit Course Modal */}
      {courseModal.open && (
        <CourseEditModal
          editing={courseModal.editing}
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

interface CourseEditModalProps {
  editing: CourseItem | null;
  viewWeek: number;
  periods: PeriodTime[];
  defaultDay: number;
  defaultPeriod: number;
  onClose: () => void;
  onSave: (input: CourseInput) => void;
  onRemoveSingleWeek?: (weekNum: number) => void;
  onDelete?: () => void;
}

function CourseEditModal({
  editing,
  viewWeek,
  periods,
  defaultDay,
  defaultPeriod,
  onClose,
  onSave,
  onRemoveSingleWeek,
  onDelete,
}: CourseEditModalProps) {
  const maxP = Math.max(periods.length, editing?.endPeriod || 1);
  const [name, setName] = useState(editing?.name || '');
  const [location, setLocation] = useState(editing?.location || '');
  const [teacher, setTeacher] = useState(editing?.teacher || '');
  const [dayOfWeek, setDayOfWeek] = useState(editing?.dayOfWeek || defaultDay);
  const [startPeriod, setStartPeriod] = useState(
    Math.min(maxP, editing?.startPeriod || defaultPeriod),
  );
  const [endPeriod, setEndPeriod] = useState(
    Math.min(
      maxP,
      editing?.endPeriod || (periods.length <= 7 ? defaultPeriod : Math.min(maxP, defaultPeriod + 1)),
    ),
  );
  const [startTime, setStartTime] = useState(editing?.startTime || '');
  const [endTime, setEndTime] = useState(editing?.endTime || '');
  const [startWeek, setStartWeek] = useState(editing?.startWeek || 1);
  const [endWeek, setEndWeek] = useState(editing?.endWeek || 16);
  const [weekType, setWeekType] = useState<WeekParity>(editing?.weekType || 'all');
  const [customWeeks, setCustomWeeks] = useState<number[] | undefined>(editing?.weeks);
  const [color, setColor] = useState(editing?.color || pickCourseColor(editing?.name || '课'));
  const [notes, setNotes] = useState(editing?.notes || '');

  const activeWeeks = useMemo(
    () => (editing ? getCourseActiveWeeks(editing) : []),
    [editing],
  );
  const canRemoveOnlyCurrentWeek = Boolean(
    editing && onRemoveSingleWeek && activeWeeks.length > 1 && activeWeeks.includes(viewWeek),
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onSave({
      name,
      teacher,
      location,
      dayOfWeek,
      startPeriod,
      endPeriod: Math.max(startPeriod, endPeriod),
      startTime: startTime || undefined,
      endTime: endTime || undefined,
      startWeek,
      endWeek: Math.max(startWeek, endWeek),
      weekType,
      weeks: customWeeks && customWeeks.length > 0 ? customWeeks : undefined,
      color,
      notes,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-header">
          <h3 className="modal-title">{editing ? '编辑课程' : '添加课程'}</h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="detail-field">
            <label className="detail-label" htmlFor="c-name">课程名称</label>
            <input
              id="c-name"
              type="text"
              className="field-control"
              placeholder="例如：操作系统、数据结构与算法"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              required
            />
          </div>

          <div className="detail-row-inputs">
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-loc">上课教室</label>
              <input
                id="c-loc"
                type="text"
                className="field-control"
                placeholder="例如：教3-204"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
              />
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-teacher">任课教师</label>
              <input
                id="c-teacher"
                type="text"
                className="field-control"
                placeholder="例如：张老师"
                value={teacher}
                onChange={(e) => setTeacher(e.target.value)}
              />
            </div>
          </div>

          <div className="detail-row-inputs" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-day">星期</label>
              <select
                id="c-day"
                className="field-control"
                value={dayOfWeek}
                onChange={(e) => setDayOfWeek(Number(e.target.value))}
              >
                {WEEKDAY_NAMES_MON.map((wd, idx) => (
                  <option key={wd} value={idx + 1}>{wd}</option>
                ))}
              </select>
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-sp">开始节次</label>
              <select
                id="c-sp"
                className="field-control"
                value={startPeriod}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setStartPeriod(v);
                  if (endPeriod < v) setEndPeriod(v);
                }}
              >
                {periods.map((p) => (
                  <option key={p.period} value={p.period}>
                    第{p.period}节{p.start ? ` (${p.start})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-ep">结束节次</label>
              <select
                id="c-ep"
                className="field-control"
                value={endPeriod}
                onChange={(e) => setEndPeriod(Number(e.target.value))}
              >
                {periods
                  .filter((p) => p.period >= startPeriod)
                  .map((p) => (
                    <option key={p.period} value={p.period}>
                      第{p.period}节{p.end ? ` (${p.end})` : ''}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="detail-field">
            <div className="detail-label" style={{ justifyContent: 'space-between' }}>
              <span>自定义起止时间（留空则自动跟随上方节次作息表）</span>
              {(startTime || endTime) && (
                <button
                  type="button"
                  className="btn-text"
                  style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                  onClick={() => {
                    setStartTime('');
                    setEndTime('');
                  }}
                >
                  清除
                </button>
              )}
            </div>
            <div className="detail-row-inputs">
              <input
                type="time"
                className="field-control"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                aria-label="自定义上课时间"
              />
              <input
                type="time"
                className="field-control"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                aria-label="自定义下课时间"
              />
            </div>
          </div>

          <div className="detail-row-inputs" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-sw">起始周</label>
              <input
                id="c-sw"
                type="number"
                min={1}
                max={25}
                className="field-control"
                value={startWeek}
                onChange={(e) => {
                  const v = Math.max(1, Math.min(25, Number(e.target.value) || 1));
                  setStartWeek(v);
                  if (endWeek < v) setEndWeek(v);
                  setCustomWeeks(undefined);
                }}
              />
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-ew">结束周</label>
              <input
                id="c-ew"
                type="number"
                min={startWeek}
                max={25}
                className="field-control"
                value={endWeek}
                onChange={(e) => {
                  const v = Math.max(startWeek, Math.min(25, Number(e.target.value) || startWeek));
                  setEndWeek(v);
                  setCustomWeeks(undefined);
                }}
              />
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-wt">单双周</label>
              <select
                id="c-wt"
                className="field-control"
                value={weekType}
                onChange={(e) => {
                  setWeekType(e.target.value as WeekParity);
                  setCustomWeeks(undefined);
                }}
              >
                <option value="all">每周</option>
                <option value="odd">仅单周</option>
                <option value="even">仅双周</option>
              </select>
            </div>
          </div>

          {customWeeks && customWeeks.length > 0 && (
            <div className="fw-hint" style={{ marginTop: -6 }}>
              当前为非连续自定义周次：<strong>{formatWeeksCompact(customWeeks)}</strong>（修改起止周或单双周将重置为连续周次）
            </div>
          )}

          <div className="detail-field">
            <span className="detail-label">课程色标</span>
            <div className="color-palette">
              {COURSE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`color-swatch ${color === c ? 'selected' : ''}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                >
                  {color === c && <Check size={13} strokeWidth={3} />}
                </button>
              ))}
            </div>
          </div>

          <div className="detail-field">
            <label className="detail-label" htmlFor="c-notes">备注</label>
            <input
              id="c-notes"
              type="text"
              className="field-control"
              placeholder="如：需要带电脑 / 实验报告要求"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>

        <div className="modal-footer course-edit-footer">
          {editing && onDelete ? (
            <div className="course-delete-actions">
              {canRemoveOnlyCurrentWeek && onRemoveSingleWeek && (
                <button
                  type="button"
                  className="btn-text"
                  style={{ color: 'var(--warning)' }}
                  onClick={() => onRemoveSingleWeek(viewWeek)}
                  title={`仅从第 ${viewWeek} 周移出本节课，其他周次正常保留`}
                >
                  仅删第 {viewWeek} 周
                </button>
              )}
              <button type="button" className="btn-text btn-danger-text" onClick={onDelete}>
                <Trash2 size={14} />
                {canRemoveOnlyCurrentWeek ? '删整门课' : '删除课程'}
              </button>
            </div>
          ) : (
            <span />
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-text" onClick={onClose}>取消</button>
            <button type="submit" className="btn-primary" disabled={!name.trim()}>保存</button>
          </div>
        </div>
      </form>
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
          <h3 className="modal-title">学期与动态作息时间设置</h3>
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
              第 1 周开学日期（任选该周一天自动对齐周一，或直接按「今天第几周」反推）
            </label>
            <div className="detail-row-inputs">
              <input
                id="sem-start"
                type="date"
                className="field-control"
                value={semesterStartDate}
                onChange={(e) => {
                  if (e.target.value) setSemesterStartDate(e.target.value);
                }}
              />
              <div className="week-stepper-row compact">
                <button
                  type="button"
                  className="icon-btn icon-btn-sm week-stepper-btn"
                  onClick={() => setByTodayWeek(Math.max(1, previewTodayWeek - 1))}
                  aria-label="当前周数减一"
                >
                  <Minus size={14} />
                </button>
                <span className="week-stepper-compact-label">
                  今天第{' '}
                  <strong>
                    {previewTodayWeek >= 1 ? previewTodayWeek : '未开学'}
                  </strong>{' '}
                  {previewTodayWeek >= 1 ? '周' : ''}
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
              第 1 周范围：<strong>{week1Range.monday}</strong>（周一）~{' '}
              <strong>{week1Range.sunday}</strong>（周日）
              {' · '}
              <button
                type="button"
                className="agenda-week-link"
                onClick={() => setSemesterStartDate(normalizeToMondayYMD(todayYmd))}
              >
                将本周设为第 1 周
              </button>
            </span>
          </div>

          <div className="detail-field">
            <span className="detail-label">常见高校作息一键套用（大节制 / 小节制）</span>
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
              <span>每节课起止时间（当前共 {periods.length} 节，可自由增删）</span>
              <button
                type="button"
                className="btn-text"
                style={{ height: 24, padding: '0 8px', fontSize: 12, color: 'var(--primary)' }}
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
                  <span className="period-editor-label">第 {p.period} 节</span>
                  <input
                    type="time"
                    className="field-control"
                    style={{ height: 30 }}
                    value={p.start}
                    onChange={(e) => updatePeriod(idx, 'start', e.target.value)}
                  />
                  <span style={{ color: 'var(--text-muted)' }}>-</span>
                  <input
                    type="time"
                    className="field-control"
                    style={{ height: 30 }}
                    value={p.end}
                    onChange={(e) => updatePeriod(idx, 'end', e.target.value)}
                  />
                  {periods.length > 2 && (
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      style={{ width: 24, height: 24 }}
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
            AI 检查课表重复{duplicateCount > 0 ? ` (${duplicateCount} 组)` : ''}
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
              保存设置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
