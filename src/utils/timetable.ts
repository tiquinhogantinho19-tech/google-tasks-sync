import {
  COURSE_COLORS,
  WEEKDAY_NAMES_MON,
  type CourseItem,
  type PeriodTime,
  type TimetableSettings,
} from '../types/index.ts';
import { addDaysYMD, formatDateYMD, getTodayYMD, parseDateYMD } from './date.ts';
import { generateId, nowIso } from './id.ts';

export const DEFAULT_PERIODS: PeriodTime[] = [
  { period: 1, start: '08:00', end: '08:45' },
  { period: 2, start: '08:55', end: '09:40' },
  { period: 3, start: '10:00', end: '10:45' },
  { period: 4, start: '10:55', end: '11:40' },
  { period: 5, start: '14:00', end: '14:45' },
  { period: 6, start: '14:55', end: '15:40' },
  { period: 7, start: '16:00', end: '16:45' },
  { period: 8, start: '16:55', end: '17:40' },
  { period: 9, start: '19:00', end: '19:45' },
  { period: 10, start: '19:55', end: '20:40' },
  { period: 11, start: '20:50', end: '21:35' },
  { period: 12, start: '21:40', end: '22:25' },
];

export interface SchedulePreset {
  id: string;
  label: string;
  desc: string;
  periods: PeriodTime[];
}

export const SCHEDULE_PRESETS: SchedulePreset[] = [
  {
    id: 'small-800',
    label: '12小节 · 08:00起',
    desc: '每小节45分钟（常见连上2节如08:00-09:40）',
    periods: DEFAULT_PERIODS,
  },
  {
    id: 'small-830',
    label: '12小节 · 08:30起',
    desc: '每小节45分钟，早八半开课',
    periods: [
      { period: 1, start: '08:30', end: '09:15' },
      { period: 2, start: '09:25', end: '10:10' },
      { period: 3, start: '10:30', end: '11:15' },
      { period: 4, start: '11:25', end: '12:10' },
      { period: 5, start: '14:30', end: '15:15' },
      { period: 6, start: '15:25', end: '16:10' },
      { period: 7, start: '16:30', end: '17:15' },
      { period: 8, start: '17:25', end: '18:10' },
      { period: 9, start: '19:00', end: '19:45' },
      { period: 10, start: '19:55', end: '20:40' },
      { period: 11, start: '20:50', end: '21:35' },
      { period: 12, start: '21:45', end: '22:30' },
    ],
  },
  {
    id: 'big-800',
    label: '5大节 · 08:00-09:40',
    desc: '每大节100分钟（一天5大节）',
    periods: [
      { period: 1, start: '08:00', end: '09:40' },
      { period: 2, start: '10:00', end: '11:40' },
      { period: 3, start: '14:00', end: '15:40' },
      { period: 4, start: '16:00', end: '17:40' },
      { period: 5, start: '19:00', end: '20:40' },
    ],
  },
  {
    id: 'big-830',
    label: '5大节 · 08:30-10:30',
    desc: '每大节2小时（一天5大节）',
    periods: [
      { period: 1, start: '08:30', end: '10:30' },
      { period: 2, start: '10:45', end: '12:45' },
      { period: 3, start: '14:00', end: '16:00' },
      { period: 4, start: '16:15', end: '18:15' },
      { period: 5, start: '19:00', end: '21:00' },
    ],
  },
];

export function getMondayOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

/**
 * 将任意 YYYY-MM-DD 对齐到所在周的周一（YYYY-MM-DD）
 */
export function normalizeToMondayYMD(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return formatDateYMD(getMondayOfWeek(new Date()));
  }
  return formatDateYMD(getMondayOfWeek(parseDateYMD(ymd)));
}

/**
 * 根据「某天（默认今天）属于本学期第 N 周」，反推出第 1 周周一的 YYYY-MM-DD
 */
export function computeSemesterStartFromWeek(
  weekNumber: number,
  referenceYmd: string = getTodayYMD(),
): string {
  const safeWeek = Math.max(1, Math.min(30, Math.round(weekNumber) || 1));
  const refMondayYmd = normalizeToMondayYMD(referenceYmd);
  return addDaysYMD(refMondayYmd, -(safeWeek - 1) * 7);
}

/**
 * 返回第 1 周周一到周日的范围字符串（用于设置页实时预览）
 */
export function getWeekDateRange(weekNumber: number, startDateYmd: string): {
  monday: string;
  sunday: string;
} {
  const baseMon = normalizeToMondayYMD(startDateYmd);
  const monday = addDaysYMD(baseMon, (weekNumber - 1) * 7);
  const sunday = addDaysYMD(monday, 6);
  return { monday, sunday };
}

export function createDefaultTimetableSettings(): TimetableSettings {
  const todayMonday = getMondayOfWeek(new Date());
  // 默认把当前周设为第 12 周（开学 11 周前的周一），更贴合在校使用直觉
  const semStart = new Date(todayMonday);
  semStart.setDate(semStart.getDate() - 11 * 7);
  return {
    semesterName: `${new Date().getFullYear()} 学期`,
    semesterStartDate: formatDateYMD(semStart),
    totalWeeks: 20,
    periods: DEFAULT_PERIODS.map((p) => ({ ...p })),
  };
}

export function createStarterCourses(): CourseItem[] {
  const now = nowIso();
  const todayDow = getDayOfWeekMon1(getTodayYMD());
  const nextDow = todayDow === 7 ? 1 : todayDow + 1;

  return [
    {
      id: generateId(),
      name: '数据结构与算法',
      teacher: '陈老师',
      location: '教3-204',
      dayOfWeek: todayDow,
      startPeriod: 5,
      endPeriod: 6,
      startWeek: 1,
      endWeek: 18,
      weekType: 'all',
      color: COURSE_COLORS[0],
      notes: '记得带实验指导书',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: generateId(),
      name: 'Java Web 应用开发',
      teacher: '林老师',
      location: '软件楼机房 B302',
      dayOfWeek: todayDow,
      startPeriod: 9,
      endPeriod: 10,
      startWeek: 1,
      endWeek: 18,
      weekType: 'all',
      color: COURSE_COLORS[2],
      notes: '',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: generateId(),
      name: '数据库系统原理',
      teacher: '周老师',
      location: '教1-405',
      dayOfWeek: nextDow,
      startPeriod: 1,
      endPeriod: 2,
      startWeek: 1,
      endWeek: 18,
      weekType: 'all',
      color: COURSE_COLORS[3],
      notes: '',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: generateId(),
      name: '计算机网络',
      teacher: '王老师',
      location: '教2-108',
      dayOfWeek: ((todayDow + 1) % 5) + 1,
      startPeriod: 3,
      endPeriod: 4,
      startWeek: 1,
      endWeek: 18,
      weekType: 'all',
      color: COURSE_COLORS[4],
      notes: '',
      createdAt: now,
      updatedAt: now,
    },
  ];
}

/**
 * 返回 1 (周一) ~ 7 (周日)
 */
export function getDayOfWeekMon1(ymd: string): number {
  const jsDay = parseDateYMD(ymd).getDay();
  return jsDay === 0 ? 7 : jsDay;
}

/**
 * 计算某个日期属于本学期第几周（可能 <=0 或 >totalWeeks）
 * 使用 Date.UTC 计算纯自然日差，彻底规避跨夏令时 23h/25h 偏移
 */
export function getSemesterWeekForDate(ymd: string, settings: TimetableSettings): number {
  const startMon = getMondayOfWeek(parseDateYMD(settings.semesterStartDate));
  const target = parseDateYMD(ymd);
  const startUtc = Date.UTC(startMon.getFullYear(), startMon.getMonth(), startMon.getDate());
  const targetUtc = Date.UTC(target.getFullYear(), target.getMonth(), target.getDate());
  const diffDays = Math.floor((targetUtc - startUtc) / (24 * 60 * 60 * 1000));
  return Math.floor(diffDays / 7) + 1;
}

/**
 * 获取某一周（第 week 周）周一到周日的 7 个 YYYY-MM-DD 日期
 */
export function getDatesForWeek(weekNumber: number, settings: TimetableSettings): string[] {
  const startMon = getMondayOfWeek(parseDateYMD(settings.semesterStartDate));
  const baseYmd = formatDateYMD(startMon);
  const offset = (weekNumber - 1) * 7;
  return Array.from({ length: 7 }, (_, i) => addDaysYMD(baseYmd, offset + i));
}

export function isCourseActiveInWeek(course: CourseItem, weekNumber: number): boolean {
  if (weekNumber < 1) return false;
  if (course.weeks && course.weeks.length > 0) {
    return course.weeks.includes(weekNumber);
  }
  if (weekNumber < course.startWeek || weekNumber > course.endWeek) return false;
  if (course.weekType === 'odd' && weekNumber % 2 === 0) return false;
  if (course.weekType === 'even' && weekNumber % 2 === 1) return false;
  return true;
}

export function getCourseTimeRange(
  course: CourseItem,
  settings: TimetableSettings,
): { start: string; end: string } {
  if (course.startTime && course.endTime) {
    return { start: course.startTime, end: course.endTime };
  }
  const periods = settings.periods.length > 0 ? settings.periods : DEFAULT_PERIODS;
  const startP = periods.find((p) => p.period === course.startPeriod) || periods[0];
  const endP =
    periods.find((p) => p.period === course.endPeriod) ||
    periods[Math.min(course.endPeriod - 1, periods.length - 1)] ||
    startP;
  return {
    start: course.startTime || startP?.start || '08:00',
    end: course.endTime || endP?.end || '09:40',
  };
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export interface ResolvedCourseSession {
  course: CourseItem;
  ymd: string;
  weekNumber: number;
  startTime: string;
  endTime: string;
  startMinutes: number;
  endMinutes: number;
}

export function sortResolvedSessions(list: ResolvedCourseSession[]): ResolvedCourseSession[] {
  return [...list].sort(
    (a, b) => a.startMinutes - b.startMinutes || a.course.startPeriod - b.course.startPeriod,
  );
}

export function getCoursesForDateSorted(
  ymd: string,
  courses: CourseItem[],
  settings: TimetableSettings,
): ResolvedCourseSession[] {
  const weekNumber = getSemesterWeekForDate(ymd, settings);
  if (weekNumber < 1 || weekNumber > settings.totalWeeks) return [];
  const dow = getDayOfWeekMon1(ymd);

  const sessions: ResolvedCourseSession[] = courses
    .filter((c) => c.dayOfWeek === dow && isCourseActiveInWeek(c, weekNumber))
    .map((course) => {
      const range = getCourseTimeRange(course, settings);
      return {
        course,
        ymd,
        weekNumber,
        startTime: range.start,
        endTime: range.end,
        startMinutes: timeToMinutes(range.start),
        endMinutes: timeToMinutes(range.end),
      };
    });

  return sortResolvedSessions(sessions);
}

export interface NextCourseStatus {
  ongoing: ResolvedCourseSession | null;
  next: ResolvedCourseSession | null;
  minutesUntilNext: number | null;
  daysUntilNext: number | null;
}

/**
 * 精确查找当前正在上的课 + 未来 14 天内的下一节课（跨今天/明天/下周）
 */
export function findNextCourseStatus(
  courses: CourseItem[],
  settings: TimetableSettings,
  now = new Date(),
): NextCourseStatus {
  if (courses.length === 0) {
    return { ongoing: null, next: null, minutesUntilNext: null, daysUntilNext: null };
  }

  const todayYmd = formatDateYMD(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const todaySessions = getCoursesForDateSorted(todayYmd, courses, settings);
  const ongoing =
    todaySessions.find((s) => nowMinutes >= s.startMinutes && nowMinutes < s.endMinutes) || null;

  const laterToday = todaySessions.find((s) => s.startMinutes > nowMinutes) || null;
  if (laterToday) {
    return {
      ongoing,
      next: laterToday,
      minutesUntilNext: laterToday.startMinutes - nowMinutes,
      daysUntilNext: 0,
    };
  }

  for (let offset = 1; offset <= 14; offset++) {
    const checkYmd = addDaysYMD(todayYmd, offset);
    const daySessions = getCoursesForDateSorted(checkYmd, courses, settings);
    if (daySessions.length > 0) {
      const first = daySessions[0];
      const mins = offset * 1440 - nowMinutes + first.startMinutes;
      return {
        ongoing,
        next: first,
        minutesUntilNext: mins,
        daysUntilNext: offset,
      };
    }
  }

  return { ongoing, next: null, minutesUntilNext: null, daysUntilNext: null };
}

export function getCourseActiveWeeks(
  course: Pick<CourseItem, 'startWeek' | 'endWeek' | 'weekType' | 'weeks'>,
): number[] {
  if (course.weeks && course.weeks.length > 0) {
    return Array.from(
      new Set(course.weeks.map((w) => Math.round(w)).filter((w) => w >= 1 && w <= 30)),
    ).sort((a, b) => a - b);
  }
  const s = Math.max(1, Math.round(course.startWeek || 1));
  const e = Math.max(s, Math.min(30, Math.round(course.endWeek || s)));
  const out: number[] = [];
  for (let w = s; w <= e; w++) {
    if (course.weekType === 'odd' && w % 2 === 0) continue;
    if (course.weekType === 'even' && w % 2 === 1) continue;
    out.push(w);
  }
  return out;
}

export function summarizeCourseWeeks(weekNums: number[]): {
  startWeek: number;
  endWeek: number;
  weekType: CourseItem['weekType'];
  weeks?: number[];
} {
  const sorted = Array.from(
    new Set(weekNums.map((w) => Math.round(w)).filter((w) => w >= 1 && w <= 30)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { startWeek: 1, endWeek: 1, weekType: 'all', weeks: [] };
  }
  const startWeek = sorted[0];
  const endWeek = sorted[sorted.length - 1];
  const fullSpan: number[] = [];
  for (let w = startWeek; w <= endWeek; w++) fullSpan.push(w);

  if (fullSpan.length === sorted.length) {
    return { startWeek, endWeek, weekType: 'all', weeks: undefined };
  }
  if (sorted.length >= 2) {
    if (sorted.every((w) => w % 2 === 1) && fullSpan.filter((w) => w % 2 === 1).length === sorted.length) {
      return { startWeek, endWeek, weekType: 'odd', weeks: undefined };
    }
    if (sorted.every((w) => w % 2 === 0) && fullSpan.filter((w) => w % 2 === 0).length === sorted.length) {
      return { startWeek, endWeek, weekType: 'even', weeks: undefined };
    }
  }
  return { startWeek, endWeek, weekType: 'all', weeks: sorted };
}

export function removeWeeksFromCourse(
  course: CourseItem,
  weeksToRemove: number[],
): Pick<CourseItem, 'startWeek' | 'endWeek' | 'weekType' | 'weeks'> | null {
  const removeSet = new Set(weeksToRemove);
  const remaining = getCourseActiveWeeks(course).filter((w) => !removeSet.has(w));
  if (remaining.length === 0) return null;
  return summarizeCourseWeeks(remaining);
}

export function formatWeeksCompact(weekNums: number[]): string {
  const sorted = Array.from(
    new Set(weekNums.map((w) => Math.round(w)).filter((w) => w >= 1 && w <= 30)),
  ).sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  if (sorted.length === 1) return `第${sorted[0]}周`;

  const summary = summarizeCourseWeeks(sorted);
  if (!summary.weeks) {
    const suffix =
      summary.weekType === 'odd' ? ' (单)' : summary.weekType === 'even' ? ' (双)' : '';
    return summary.startWeek === summary.endWeek
      ? `第${summary.startWeek}周`
      : `${summary.startWeek}-${summary.endWeek}周${suffix}`;
  }

  const runs: string[] = [];
  let runStart = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      runs.push(runStart === prev ? `${runStart}` : `${runStart}-${prev}`);
      runStart = sorted[i];
      prev = sorted[i];
    }
  }
  runs.push(runStart === prev ? `${runStart}` : `${runStart}-${prev}`);
  return `${runs.join(',')}周`;
}

export function formatCourseWeeksLabel(
  course: Pick<CourseItem, 'weeks' | 'weekType' | 'startWeek' | 'endWeek'>,
): string {
  if (course.weeks && course.weeks.length > 0) {
    return formatWeeksCompact(course.weeks);
  }
  const suffix = course.weekType === 'odd' ? ' (单)' : course.weekType === 'even' ? ' (双)' : '';
  return course.startWeek === course.endWeek
    ? `第${course.startWeek}周`
    : `${course.startWeek}-${course.endWeek}周${suffix}`;
}

export function formatCourseSlotLabel(course: CourseItem): string {
  const wd = WEEKDAY_NAMES_MON[(course.dayOfWeek - 1) % 7] || '周一';
  const period =
    course.startPeriod === course.endPeriod
      ? `第${course.startPeriod}节`
      : `第${course.startPeriod}-${course.endPeriod}节`;
  return `${wd} ${period}`;
}

export interface CourseTimeConflict {
  course: CourseItem;
  overlapWeeks: number[];
}

/**
 * Checks if a candidate course overlaps with any existing course on the same weekday,
 * overlapping period range, and at least one shared active week.
 */
export function findCourseTimeConflicts(
  candidate: Pick<CourseItem, 'dayOfWeek' | 'startPeriod' | 'endPeriod' | 'startWeek' | 'endWeek' | 'weekType' | 'weeks'>,
  existingCourses: CourseItem[],
  excludeCourseId?: string,
): CourseTimeConflict[] {
  const candStart = Math.min(candidate.startPeriod, candidate.endPeriod);
  const candEnd = Math.max(candidate.startPeriod, candidate.endPeriod);
  const candWeeks = new Set(getCourseActiveWeeks(candidate));
  if (candWeeks.size === 0) return [];

  const conflicts: CourseTimeConflict[] = [];
  for (const existing of existingCourses) {
    if (excludeCourseId && existing.id === excludeCourseId) continue;
    if (existing.dayOfWeek !== candidate.dayOfWeek) continue;
    const exStart = Math.min(existing.startPeriod, existing.endPeriod);
    const exEnd = Math.max(existing.startPeriod, existing.endPeriod);
    if (candEnd < exStart || candStart > exEnd) continue;

    const exWeeks = getCourseActiveWeeks(existing);
    const overlapWeeks = exWeeks.filter((w) => candWeeks.has(w));
    if (overlapWeeks.length > 0) {
      conflicts.push({ course: existing, overlapWeeks });
    }
  }
  return conflicts;
}

export function pickCourseColor(name: string, fallbackIndex = 0): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash + fallbackIndex) % COURSE_COLORS.length;
  return COURSE_COLORS[idx];
}
