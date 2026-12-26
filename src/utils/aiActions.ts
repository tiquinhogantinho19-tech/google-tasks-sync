import {
  COURSE_COLORS,
  LIST_COLORS,
  REPEAT_LABELS,
  WEEKDAY_NAMES_MON,
  type AiAssistantAction,
  type AiBatchCourseItem,
  type AiCreateTaskAction,
  type AiRescheduleCourseAction,
  type AiUpdateCourseAction,
  type AiUpdateTaskAction,
  type AppDataSnapshot,
  type CourseItem,
  type PeriodTime,
  type RepeatRule,
  type TaskItem,
  type TaskList,
  type TimetableSettings,
  type WeekParity,
} from '../types';
import { formatDateYMD, getTodayYMD } from './date';
import { generateId, nowIso } from './id';
import {
  DEFAULT_PERIODS,
  computeSemesterStartFromWeek,
  formatCourseWeeksLabel,
  getCourseTimeRange,
  getDatesForWeek,
  getDayOfWeekMon1,
  getSemesterWeekForDate,
  isCourseActiveInWeek,
  normalizeToMondayYMD,
  timeToMinutes,
} from './timetable';
import { findExistingDuplicateCourse, getCourseWeeksSet } from './courseDedupe';
import { normalizeTagsList } from './tags';

export interface FreeSlotSuggestion {
  startPeriod: number;
  endPeriod: number;
  label: string;
  timeText: string;
}

export interface RescheduleConflictReport {
  hasConflict: boolean;
  courseConflicts: Array<{
    course: CourseItem;
    detail: string;
  }>;
  taskConflicts: Array<{
    task: TaskItem;
    detail: string;
  }>;
  freeSlots: FreeSlotSuggestion[];
}

export interface TaskConflictReport {
  hasConflict: boolean;
  items: string[];
}

function summarizeWeeks(weekNums: number[]): {
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
} {
  const sorted = Array.from(new Set(weekNums.filter((w) => w >= 1 && w <= 30))).sort(
    (a, b) => a - b,
  );
  if (sorted.length === 0) return { startWeek: 1, endWeek: 1, weekType: 'all', weeks: [] };
  const startWeek = sorted[0];
  const endWeek = sorted[sorted.length - 1];
  const cont: number[] = [];
  for (let w = startWeek; w <= endWeek; w++) cont.push(w);
  if (cont.length === sorted.length) {
    return { startWeek, endWeek, weekType: 'all' };
  }
  if (sorted.length >= 2) {
    const allOdd = sorted.every((w) => w % 2 === 1);
    if (allOdd && cont.filter((w) => w % 2 === 1).length === sorted.length) {
      return { startWeek, endWeek, weekType: 'odd' };
    }
    const allEven = sorted.every((w) => w % 2 === 0);
    if (allEven && cont.filter((w) => w % 2 === 0).length === sorted.length) {
      return { startWeek, endWeek, weekType: 'even' };
    }
  }
  return { startWeek, endWeek, weekType: 'all', weeks: sorted };
}

function getPeriodClockRange(
  startPeriod: number,
  endPeriod: number,
  settings: TimetableSettings,
): { start: string; end: string } {
  const periods = settings.periods.length > 0 ? settings.periods : DEFAULT_PERIODS;
  const sp = periods.find((p) => p.period === startPeriod) || periods[0];
  const ep =
    periods.find((p) => p.period === endPeriod) ||
    periods[Math.min(endPeriod - 1, periods.length - 1)] ||
    sp;
  return {
    start: sp?.start || '08:00',
    end: ep?.end || '09:40',
  };
}

/**
 * 找出目标某周某天里可容纳 span 节次的全部空闲时段（用于冲突时给用户一键改选）
 */
function findFreeSlotsOnDay(
  courses: CourseItem[],
  settings: TimetableSettings,
  dayOfWeek: number,
  weeksToCheck: number[],
  span: number,
  excludeCourseId?: string,
  excludeOriginalSlot?: { week?: number; day: number; sp: number; ep: number },
): FreeSlotSuggestion[] {
  const periods = settings.periods.length > 0 ? settings.periods : DEFAULT_PERIODS;
  const maxPeriod = Math.min(12, Math.max(periods.length, 10));
  const safeSpan = Math.max(1, Math.min(4, span));

  // Build standard candidate windows (e.g. for 12-period schedule and span=2: 1-2, 3-4, 5-6, 7-8, 9-10)
  const candidates: Array<{ sp: number; ep: number }> = [];
  if (maxPeriod >= 8 && safeSpan === 2) {
    for (let p = 1; p + 1 <= Math.min(10, maxPeriod); p += 2) {
      candidates.push({ sp: p, ep: p + 1 });
    }
  } else {
    for (let p = 1; p + safeSpan - 1 <= maxPeriod; p++) {
      candidates.push({ sp: p, ep: p + safeSpan - 1 });
    }
  }

  const free: FreeSlotSuggestion[] = [];
  for (const cand of candidates) {
    let blocked = false;
    for (const c of courses) {
      if (c.dayOfWeek !== dayOfWeek) continue;
      if (c.startPeriod > cand.ep || cand.sp > c.endPeriod) continue;
      for (const w of weeksToCheck) {
        if (!isCourseActiveInWeek(c, w)) continue;
        // Skip the course instance being moved away
        if (excludeCourseId && c.id === excludeCourseId) {
          if (!excludeOriginalSlot) continue;
          if (
            excludeOriginalSlot.week === w &&
            excludeOriginalSlot.day === c.dayOfWeek &&
            excludeOriginalSlot.sp === c.startPeriod &&
            excludeOriginalSlot.ep === c.endPeriod
          ) {
            continue;
          }
        }
        blocked = true;
        break;
      }
      if (blocked) break;
    }
    if (!blocked) {
      const clock = getPeriodClockRange(cand.sp, cand.ep, settings);
      free.push({
        startPeriod: cand.sp,
        endPeriod: cand.ep,
        label: cand.sp === cand.ep ? `第${cand.sp}节` : `第${cand.sp}-${cand.ep}节`,
        timeText: `${clock.start}-${clock.end}`,
      });
    }
  }

  return free;
}

/**
 * 100% 精确代码级冲突检测：检查调课目标时段是否与已有课程或考试/日程撞车，并计算空闲备选时段
 */
export function checkRescheduleConflicts(
  action: AiRescheduleCourseAction,
  data: AppDataSnapshot,
): RescheduleConflictReport {
  if (action.mode === 'cancel_occurrence') {
    return { hasConflict: false, courseConflicts: [], taskConflicts: [], freeSlots: [] };
  }

  const origCourse = data.courses.find((c) => c.id === action.courseId);
  const targetDay = action.targetDayOfWeek;
  const targetSp = action.targetStartPeriod;
  const targetEp = action.targetEndPeriod ?? targetSp;

  if (!targetDay || !targetSp || !targetEp) {
    return { hasConflict: false, courseConflicts: [], taskConflicts: [], freeSlots: [] };
  }

  const settings = data.timetableSettings;
  const courseConflicts: RescheduleConflictReport['courseConflicts'] = [];
  const taskConflicts: RescheduleConflictReport['taskConflicts'] = [];

  if (action.mode === 'single_occurrence') {
    const targetWeek =
      action.targetWeek ||
      (action.targetDate ? getSemesterWeekForDate(action.targetDate, settings) : 1);
    const targetYmd =
      action.targetDate || getDatesForWeek(targetWeek, settings)[targetDay - 1] || '';

    for (const c of data.courses) {
      if (c.dayOfWeek !== targetDay) continue;
      if (!isCourseActiveInWeek(c, targetWeek)) continue;
      if (c.startPeriod > targetEp || targetSp > c.endPeriod) continue;

      // Ignore the exact occurrence being moved out if it's on the exact same week & slot
      if (
        c.id === action.courseId &&
        action.sourceWeek === targetWeek &&
        c.dayOfWeek === action.sourceDayOfWeek &&
        c.startPeriod === action.sourceStartPeriod &&
        c.endPeriod === action.sourceEndPeriod
      ) {
        continue;
      }

      const range = getCourseTimeRange(c, settings);
      courseConflicts.push({
        course: c,
        detail: `《${c.name}》（第${c.startPeriod}-${c.endPeriod}节 ${range.start}-${range.end}${
          c.location ? ` · ${c.location}` : ''
        }）`,
      });
    }

    // Check exams or timed tasks on targetYmd overlapping the target clock range
    if (targetYmd) {
      const targetClock = getPeriodClockRange(targetSp, targetEp, settings);
      const tStartMin = timeToMinutes(targetClock.start);
      const tEndMin = timeToMinutes(targetClock.end);

      for (const t of data.tasks) {
        if (t.isCompleted || t.dueDate !== targetYmd) continue;
        const isExamTask = /考试|期末|期中|测验|答辩/.test(`${t.title} ${t.notes}`);
        if (t.dueTime) {
          const taskMin = timeToMinutes(t.dueTime);
          if (taskMin >= tStartMin - 15 && taskMin <= tEndMin) {
            taskConflicts.push({
              task: t,
              detail: `${t.dueTime} ${t.title}`,
            });
          }
        } else if (isExamTask) {
          taskConflicts.push({
            task: t,
            detail: `当天日程：${t.title}`,
          });
        }
      }
    }

    const freeSlots = findFreeSlotsOnDay(
      data.courses,
      settings,
      targetDay,
      [targetWeek],
      targetEp - targetSp + 1,
      action.courseId,
      {
        week: action.sourceWeek,
        day: action.sourceDayOfWeek,
        sp: action.sourceStartPeriod,
        ep: action.sourceEndPeriod,
      },
    );

    return {
      hasConflict: courseConflicts.length > 0 || taskConflicts.length > 0,
      courseConflicts,
      taskConflicts,
      freeSlots,
    };
  }

  // Permanent reschedule: check all active weeks of the original course
  const origWeeks = origCourse ? Array.from(getCourseWeeksSet(origCourse)) : [1];
  for (const c of data.courses) {
    if (c.id === action.courseId) continue;
    if (c.dayOfWeek !== targetDay) continue;
    if (c.startPeriod > targetEp || targetSp > c.endPeriod) continue;

    const overlapWeeks = origWeeks.filter((w) => isCourseActiveInWeek(c, w));
    if (overlapWeeks.length > 0) {
      const summary = summarizeWeeks(overlapWeeks);
      const wLabel =
        summary.weeks && summary.weeks.length > 0
          ? `第${summary.weeks.join(',')}周`
          : summary.startWeek === summary.endWeek
            ? `第${summary.startWeek}周`
            : `第${summary.startWeek}-${summary.endWeek}周`;
      courseConflicts.push({
        course: c,
        detail: `《${c.name}》（第${c.startPeriod}-${c.endPeriod}节，冲突于 ${wLabel}${
          c.location ? ` · ${c.location}` : ''
        }）`,
      });
    }
  }

  const freeSlots = findFreeSlotsOnDay(
    data.courses,
    settings,
    targetDay,
    origWeeks,
    targetEp - targetSp + 1,
    action.courseId,
  );

  return {
    hasConflict: courseConflicts.length > 0,
    courseConflicts,
    taskConflicts: [],
    freeSlots,
  };
}

/**
 * 检查新增考试或定时任务是否与当天课程/已有考试冲突
 */
export function checkCreateTaskConflicts(
  action: AiCreateTaskAction,
  data: AppDataSnapshot,
): TaskConflictReport {
  // Flexible open-window tasks/exams can be completed anytime in [startDate..dueDate], so no fixed-slot clash
  if (!action.dueDate || action.startDate) return { hasConflict: false, items: [] };

  const settings = data.timetableSettings;
  const items: string[] = [];
  const startMin = action.dueTime ? timeToMinutes(action.dueTime) : null;
  const endMin = action.endTime
    ? timeToMinutes(action.endTime)
    : startMin !== null
      ? startMin + (action.isExam ? 120 : 45)
      : null;

  // Check overlapping courses on that date
  if (startMin !== null && endMin !== null) {
    const weekNum = getSemesterWeekForDate(action.dueDate, settings);
    const dow = getDayOfWeekMon1(action.dueDate);
    if (weekNum >= 1 && weekNum <= settings.totalWeeks) {
      for (const c of data.courses) {
        if (c.dayOfWeek !== dow || !isCourseActiveInWeek(c, weekNum)) continue;
        const range = getCourseTimeRange(c, settings);
        const cs = timeToMinutes(range.start);
        const ce = timeToMinutes(range.end);
        if (cs < endMin && startMin < ce) {
          items.push(
            `与课程《${c.name}》（${range.start}-${range.end}${c.location ? ` · ${c.location}` : ''}）时间重叠`,
          );
        }
      }
    }
  }

  // Check overlapping existing tasks/exams on the same day
  for (const t of data.tasks) {
    if (t.isCompleted || t.dueDate !== action.dueDate) continue;
    if (startMin !== null && t.dueTime) {
      const tm = timeToMinutes(t.dueTime);
      if (Math.abs(tm - startMin) < 60) {
        items.push(`与已有日程「${t.title}」（${t.dueTime}）时间接近/重叠`);
      }
    }
  }

  return { hasConflict: items.length > 0, items };
}

export interface RescheduleMutationPlan {
  updatedCourse?: CourseItem;
  deletedCourseId?: string;
  addedCourse?: CourseItem;
  summary: string;
}

/**
 * 纯函数计算单次调课/永久调课/单次停课的精确课表数据变更（绝不破坏原课程其他周次）
 */
export function computeRescheduleCourseMutation(
  action: AiRescheduleCourseAction,
  courses: CourseItem[],
  settings: TimetableSettings,
): RescheduleMutationPlan | null {
  const orig = courses.find((c) => c.id === action.courseId);
  if (!orig) return null;
  const now = nowIso();

  if (action.mode === 'permanent') {
    const targetDay = action.targetDayOfWeek || orig.dayOfWeek;
    const targetSp = action.targetStartPeriod || orig.startPeriod;
    const targetEp = Math.max(targetSp, action.targetEndPeriod || targetSp);
    const updatedCourse: CourseItem = {
      ...orig,
      dayOfWeek: targetDay,
      startPeriod: targetSp,
      endPeriod: targetEp,
      startTime: undefined,
      endTime: undefined,
      location: action.newLocation?.trim() ? action.newLocation.trim() : orig.location,
      updatedAt: now,
    };
    return {
      updatedCourse,
      summary: `已将《${orig.name}》永久调至${WEEKDAY_NAMES_MON[targetDay - 1]}第${targetSp}-${targetEp}节`,
    };
  }

  const sourceWeek =
    action.sourceWeek ||
    (action.sourceDate ? getSemesterWeekForDate(action.sourceDate, settings) : null);
  const origWeeks = Array.from(getCourseWeeksSet(orig)).sort((a, b) => a - b);

  if (action.mode === 'cancel_occurrence') {
    if (!sourceWeek) return null;
    const remaining = origWeeks.filter((w) => w !== sourceWeek);
    if (remaining.length === 0) {
      return {
        deletedCourseId: orig.id,
        summary: `已取消第 ${sourceWeek} 周的《${orig.name}》`,
      };
    }
    const sum = summarizeWeeks(remaining);
    return {
      updatedCourse: {
        ...orig,
        startWeek: sum.startWeek,
        endWeek: sum.endWeek,
        weekType: sum.weekType,
        weeks: sum.weeks,
        updatedAt: now,
      },
      summary: `已取消第 ${sourceWeek} 周${WEEKDAY_NAMES_MON[orig.dayOfWeek - 1]}的《${orig.name}》（其他周次不受影响）`,
    };
  }

  // single_occurrence: remove sourceWeek from orig, add single-week makeup session at target
  const targetWeek =
    action.targetWeek ||
    (action.targetDate ? getSemesterWeekForDate(action.targetDate, settings) : sourceWeek || 1);
  const targetDay = action.targetDayOfWeek || orig.dayOfWeek;
  const targetSp = action.targetStartPeriod || orig.startPeriod;
  const targetEp = Math.max(targetSp, action.targetEndPeriod || targetSp);
  const targetLoc = action.newLocation?.trim() ? action.newLocation.trim() : orig.location;

  const remaining = sourceWeek ? origWeeks.filter((w) => w !== sourceWeek) : [];
  const rescheduleNote = [
    orig.notes,
    action.note?.trim() ||
      `调课：原第${sourceWeek || '?'}周${WEEKDAY_NAMES_MON[orig.dayOfWeek - 1]}第${orig.startPeriod}-${orig.endPeriod}节调至此`,
  ]
    .filter(Boolean)
    .join(' · ');

  // If the original course ONLY existed in sourceWeek, update it directly in-place
  if (remaining.length === 0) {
    const updatedCourse: CourseItem = {
      ...orig,
      dayOfWeek: targetDay,
      startPeriod: targetSp,
      endPeriod: targetEp,
      startTime: undefined,
      endTime: undefined,
      startWeek: targetWeek,
      endWeek: targetWeek,
      weekType: 'all',
      weeks: [targetWeek],
      location: targetLoc,
      notes: rescheduleNote,
      updatedAt: now,
    };
    return {
      updatedCourse,
      summary: `已将《${orig.name}》调至第 ${targetWeek} 周${WEEKDAY_NAMES_MON[targetDay - 1]}第${targetSp}-${targetEp}节`,
    };
  }

  const sum = summarizeWeeks(remaining);
  const updatedCourse: CourseItem = {
    ...orig,
    startWeek: sum.startWeek,
    endWeek: sum.endWeek,
    weekType: sum.weekType,
    weeks: sum.weeks,
    updatedAt: now,
  };

  const addedCourse: CourseItem = {
    id: generateId(),
    name: orig.name,
    teacher: orig.teacher,
    location: targetLoc,
    dayOfWeek: targetDay,
    startPeriod: targetSp,
    endPeriod: targetEp,
    startWeek: targetWeek,
    endWeek: targetWeek,
    weekType: 'all',
    weeks: [targetWeek],
    color: orig.color,
    notes: rescheduleNote,
    createdAt: now,
    updatedAt: now,
  };

  return {
    updatedCourse,
    addedCourse,
    summary: `已将第 ${sourceWeek} 周的《${orig.name}》单次调至第 ${targetWeek} 周${WEEKDAY_NAMES_MON[targetDay - 1]}第${targetSp}-${targetEp}节`,
  };
}

function normalizeLookupText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[【】[\]（）()《》*★·\s:：\-—_]/g, '')
    .trim();
}

function stripExamPrefixNoise(s: string): string {
  return normalizeLookupText(s).replace(/^(期末考试|期中考试|考前复习|在线考试|考试)/g, '').replace(/(期末考试|期中考试|在线考试|考试)$/g, '');
}

function findTaskByIdOrTitle(
  rawId: unknown,
  rawTitle: unknown,
  tasks: TaskItem[],
): TaskItem | undefined {
  const idStr = typeof rawId === 'string' ? rawId.trim() : '';
  if (idStr) {
    const exact = tasks.find((t) => t.id === idStr);
    if (exact) return exact;
  }
  const titleStr = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (!titleStr) return undefined;

  // Prefer incomplete tasks first when matching by name
  const ordered = [...tasks].sort((a, b) => Number(a.isCompleted) - Number(b.isCompleted));
  const normQuery = normalizeLookupText(titleStr);
  const coreQuery = stripExamPrefixNoise(titleStr);
  const wantsExam = /考试|期末|期中|考场/.test(titleStr);
  const wantsReview = /复习/.test(titleStr);

  // 1. Exact normalized title match
  const exactNorm = ordered.find((t) => normalizeLookupText(t.title) === normQuery);
  if (exactNorm) return exactNorm;

  // 2. Core subject match (respecting exam vs review intent)
  if (coreQuery.length >= 2) {
    const candidates = ordered.filter((t) => {
      const tNorm = normalizeLookupText(t.title);
      const tCore = stripExamPrefixNoise(t.title);
      return (
        tCore === coreQuery ||
        tNorm.includes(coreQuery) ||
        (tCore.length >= 2 && coreQuery.includes(tCore))
      );
    });
    if (candidates.length > 0) {
      if (wantsExam && !wantsReview) {
        const examOnly = candidates.find(
          (t) =>
            !t.title.includes('复习') &&
            ((t.tags || []).includes('考试') || /考试|期末|期中/.test(t.title)),
        );
        if (examOnly) return examOnly;
      }
      if (wantsReview) {
        const rev = candidates.find((t) => t.title.includes('复习'));
        if (rev) return rev;
      }
      return candidates[0];
    }
  }

  return ordered.find(
    (t) =>
      normalizeLookupText(t.title).includes(normQuery) ||
      normQuery.includes(normalizeLookupText(t.title)),
  );
}

function findCourseByIdOrName(
  rawId: unknown,
  rawName: unknown,
  courses: CourseItem[],
): CourseItem | undefined {
  const idStr = typeof rawId === 'string' ? rawId.trim() : '';
  if (idStr) {
    const exact = courses.find((c) => c.id === idStr);
    if (exact) return exact;
  }
  const nameStr = typeof rawName === 'string' ? rawName.trim() : '';
  if (!nameStr) return undefined;
  const norm = normalizeLookupText(nameStr);
  return (
    courses.find((c) => normalizeLookupText(c.name) === norm) ||
    courses.find(
      (c) => normalizeLookupText(c.name).includes(norm) || norm.includes(normalizeLookupText(c.name)),
    )
  );
}

function findListByIdOrName(
  rawId: unknown,
  rawName: unknown,
  lists: TaskList[],
): TaskList | undefined {
  const idStr = typeof rawId === 'string' ? rawId.trim() : '';
  if (idStr) {
    const exact = lists.find((l) => l.id === idStr);
    if (exact) return exact;
  }
  const nameStr = typeof rawName === 'string' ? rawName.trim() : '';
  if (!nameStr) return undefined;
  const norm = normalizeLookupText(nameStr);
  return (
    lists.find((l) => normalizeLookupText(l.name) === norm) ||
    lists.find((l) => normalizeLookupText(l.name).includes(norm) || norm.includes(normalizeLookupText(l.name)))
  );
}

function parseFlexibleDate(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s) return null;
  const dm = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!dm) return undefined;
  return `${dm[1]}-${String(Number(dm[2])).padStart(2, '0')}-${String(Number(dm[3])).padStart(2, '0')}`;
}

function parseFlexibleTime(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s) return null;
  const m = s.match(/(\d{1,2})[:：](\d{2})(?:[:：]\d{2})?/);
  if (!m) return undefined;
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
}

/**
 * 校验并补全 AI 返回的动作 JSON，将日期与周次双向精准补齐
 */
export function normalizeAiActions(
  rawList: unknown[],
  data: AppDataSnapshot,
): AiAssistantAction[] {
  const settings = data.timetableSettings;
  const out: AiAssistantAction[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const kind = String(raw.kind || '').trim();

    if (kind === 'reschedule_course') {
      const matchedCourse = findCourseByIdOrName(raw.courseId, raw.courseName, data.courses);

      if (!matchedCourse) continue;

      const modeRaw = String(raw.mode || 'single_occurrence');
      const mode: AiRescheduleCourseAction['mode'] =
        modeRaw === 'permanent' || modeRaw === 'cancel_occurrence'
          ? modeRaw
          : 'single_occurrence';

      let sourceDate =
        typeof raw.sourceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.sourceDate.trim())
          ? raw.sourceDate.trim()
          : undefined;
      let sourceWeek =
        typeof raw.sourceWeek === 'number' && raw.sourceWeek >= 1 && raw.sourceWeek <= 30
          ? Math.round(raw.sourceWeek)
          : undefined;

      if (!sourceWeek && sourceDate) {
        sourceWeek = getSemesterWeekForDate(sourceDate, settings);
      }
      if (!sourceDate && sourceWeek) {
        sourceDate = getDatesForWeek(sourceWeek, settings)[matchedCourse.dayOfWeek - 1];
      }

      let targetDate =
        typeof raw.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.targetDate.trim())
          ? raw.targetDate.trim()
          : undefined;
      let targetWeek =
        typeof raw.targetWeek === 'number' && raw.targetWeek >= 1 && raw.targetWeek <= 30
          ? Math.round(raw.targetWeek)
          : undefined;
      let targetDayOfWeek =
        typeof raw.targetDayOfWeek === 'number' && raw.targetDayOfWeek >= 1 && raw.targetDayOfWeek <= 7
          ? Math.round(raw.targetDayOfWeek)
          : undefined;

      if (targetDate) {
        if (!targetWeek) targetWeek = getSemesterWeekForDate(targetDate, settings);
        if (!targetDayOfWeek) targetDayOfWeek = getDayOfWeekMon1(targetDate);
      } else if (targetWeek && targetDayOfWeek) {
        targetDate = getDatesForWeek(targetWeek, settings)[targetDayOfWeek - 1];
      }

      const defaultSpan = matchedCourse.endPeriod - matchedCourse.startPeriod;
      const targetStartPeriod =
        typeof raw.targetStartPeriod === 'number' && raw.targetStartPeriod >= 1
          ? Math.min(14, Math.round(raw.targetStartPeriod))
          : undefined;
      const targetEndPeriod =
        typeof raw.targetEndPeriod === 'number' && targetStartPeriod
          ? Math.max(targetStartPeriod, Math.min(14, Math.round(raw.targetEndPeriod)))
          : targetStartPeriod
            ? Math.min(14, targetStartPeriod + defaultSpan)
            : undefined;

      out.push({
        id: generateId(),
        kind: 'reschedule_course',
        mode,
        courseId: matchedCourse.id,
        courseName: matchedCourse.name,
        sourceWeek,
        sourceDate,
        sourceDayOfWeek: matchedCourse.dayOfWeek,
        sourceStartPeriod: matchedCourse.startPeriod,
        sourceEndPeriod: matchedCourse.endPeriod,
        targetWeek,
        targetDate,
        targetDayOfWeek,
        targetStartPeriod,
        targetEndPeriod,
        newLocation: typeof raw.newLocation === 'string' ? raw.newLocation.trim() || undefined : undefined,
        note: typeof raw.note === 'string' ? raw.note.trim() || undefined : undefined,
        status: 'pending',
      });
    } else if (kind === 'create_task') {
      const title = String(raw.title || '').trim();
      if (!title) continue;
      const isExam = Boolean(raw.isExam) || /考试|期末|期中|考场|测验/.test(title);
      const validRepeats: RepeatRule[] = ['none', 'daily', 'weekdays', 'weekly', 'monthly'];
      const repeatRule = validRepeats.includes(raw.repeatRule as RepeatRule)
        ? (raw.repeatRule as RepeatRule)
        : 'none';

      const parseDateAndOptTime = (v: unknown): { date: string | null; time: string | null } => {
        if (typeof v !== 'string') return { date: null, time: null };
        const s = v.trim();
        const dm = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
        if (!dm) return { date: null, time: null };
        const date = `${dm[1]}-${String(Number(dm[2])).padStart(2, '0')}-${String(Number(dm[3])).padStart(2, '0')}`;
        const tm = s.match(/(\d{1,2})[:：](\d{2})(?:[:：]\d{2})?/);
        const time = tm ? `${String(Number(tm[1])).padStart(2, '0')}:${tm[2]}` : null;
        return { date, time };
      };

      const normTime = (v: unknown): string | null => {
        if (typeof v !== 'string') return null;
        const m = v.trim().match(/^(\d{1,2})[:：](\d{2})(?:[:：]\d{2})?$/);
        if (!m) return null;
        return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
      };

      const parsedStart = parseDateAndOptTime(raw.startDate);
      const parsedDue = parseDateAndOptTime(raw.dueDate);

      const startDate = parsedStart.date;
      let dueDate = parsedDue.date;

      // Support weekNumber + dayOfWeek fallback if AI supplied semester week instead of YYYY-MM-DD
      if (
        !dueDate &&
        typeof raw.weekNumber === 'number' &&
        typeof raw.dayOfWeek === 'number' &&
        raw.weekNumber >= 1 &&
        raw.dayOfWeek >= 1 &&
        raw.dayOfWeek <= 7
      ) {
        dueDate =
          getDatesForWeek(Math.round(raw.weekNumber), settings)[Math.round(raw.dayOfWeek) - 1] ||
          null;
      }

      const startTime = normTime(raw.startTime) || parsedStart.time;
      const dueTime = normTime(raw.dueTime) || parsedDue.time;
      const endTime = normTime(raw.endTime);

      const subtasks = Array.isArray(raw.subtasks)
        ? raw.subtasks.map((s) => String(s).trim()).filter(Boolean).slice(0, 8)
        : undefined;

      const addReviewDaysBefore =
        typeof raw.addReviewDaysBefore === 'number' && raw.addReviewDaysBefore > 0
          ? Math.min(14, Math.round(raw.addReviewDaysBefore))
          : isExam && (startDate || dueDate)
            ? 3
            : 0;

      // Single primary category tag (priority: explicit user/AI tag -> 考试 -> 限时任务 -> 作业)
      const explicitTags = Array.isArray(raw.tags) ? raw.tags.map(String) : [];
      const tags = normalizeTagsList([
        ...(isExam ? ['考试'] : []),
        ...explicitTags,
        ...(startDate && dueDate ? ['限时任务'] : []),
        ...(/作业|实验报告|论文|大作业/.test(title) ? ['作业'] : []),
      ]);

      out.push({
        id: generateId(),
        kind: 'create_task',
        isExam,
        title,
        notes: typeof raw.notes === 'string' ? raw.notes.trim() : '',
        startDate,
        startTime: startDate ? startTime : null,
        dueDate,
        dueTime,
        endTime,
        location: typeof raw.location === 'string' ? raw.location.trim() || undefined : undefined,
        tags: tags.length > 0 ? tags : undefined,
        repeatRule,
        isStarred: raw.isStarred !== undefined ? Boolean(raw.isStarred) : isExam,
        listNameHint:
          typeof raw.listNameHint === 'string' ? raw.listNameHint.trim() || undefined : undefined,
        subtasks: subtasks && subtasks.length > 0 ? subtasks : undefined,
        addReviewDaysBefore,
        status: 'pending',
      });
    } else if (kind === 'batch_import_courses') {
      const rawCourses = Array.isArray(raw.courses) ? raw.courses : [];
      const items: AiBatchCourseItem[] = [];
      for (const rc of rawCourses) {
        if (!rc || typeof rc !== 'object') continue;
        const c = rc as Record<string, unknown>;
        const name = String(c.name || c.courseName || '').trim();
        if (!name) continue;
        const rawDow = Number(c.dayOfWeek);
        if (!Number.isFinite(rawDow) || rawDow < 1 || rawDow > 7) continue;
        const dayOfWeek = Math.round(rawDow);
        const normHHMM = (v: unknown): string | undefined => {
          if (typeof v !== 'string') return undefined;
          const m = v.trim().match(/^(\d{1,2})[:：](\d{2})$/);
          if (!m) return undefined;
          return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
        };
        const startTime = normHHMM(c.startTime);
        const endTime = normHHMM(c.endTime);
        const rawSp = Number(c.startPeriod);
        if ((!Number.isFinite(rawSp) || rawSp < 1 || rawSp > 14) && !(startTime && endTime)) {
          continue;
        }
        const startPeriod = Math.max(1, Math.min(14, Math.round(rawSp || 1)));
        const endPeriod = Math.max(
          startPeriod,
          Math.min(14, Math.round(Number(c.endPeriod) || startPeriod)),
        );
        const loc = String(c.location || '').trim();
        if (
          !loc &&
          !(startTime && endTime) &&
          dayOfWeek === 1 &&
          startPeriod === 1 &&
          endPeriod === 1 &&
          /课程设计|综合实训|课设|实践/.test(name)
        ) {
          continue;
        }
        const startWeek = Math.max(1, Math.min(25, Math.round(Number(c.startWeek) || 1)));
        const endWeek = Math.max(startWeek, Math.min(25, Math.round(Number(c.endWeek) || 16)));
        const weekType: WeekParity =
          c.weekType === 'odd' || c.weekType === 'even' ? c.weekType : 'all';
        const weeks =
          Array.isArray(c.weeks) && c.weeks.length > 0
            ? Array.from(
                new Set(
                  c.weeks
                    .map((n) => Math.round(Number(n)))
                    .filter((n) => n >= 1 && n <= 25),
                ),
              ).sort((a, b) => a - b)
            : undefined;
        const cat =
          c.category === 'theory' || c.category === 'lab' || c.category === 'design'
            ? c.category
            : /课设|课程设计|实训/.test(name)
              ? 'design'
              : /实验|机房/.test(`${loc} ${c.notes || ''}`)
                ? 'lab'
                : 'theory';

        const candidate = {
          name,
          teacher: String(c.teacher || '').trim(),
          location: loc,
          dayOfWeek,
          startPeriod,
          endPeriod,
          startTime,
          endTime,
          startWeek,
          endWeek,
          weekType,
          weeks,
        };
        const dup = findExistingDuplicateCourse(candidate, data.courses);

        items.push({
          id: generateId(),
          ...candidate,
          category: cat,
          notes: String(c.notes || '').trim(),
          duplicateHint: dup ? `课表已有(${dup.location || '同课'})` : undefined,
          selected: !dup,
        });
      }

      if (items.length === 0) continue;

      const replaceAll = Boolean(raw.replaceAll);
      const allDup = items.every((it) => Boolean(it.duplicateHint));
      const finalReplace = replaceAll || (data.courses.length > 0 && allDup);
      if (finalReplace) {
        for (const it of items) it.selected = true;
      }

      const rawPeriods = Array.isArray(raw.periods) ? raw.periods : [];
      const detectedPeriods: PeriodTime[] = rawPeriods
        .filter(
          (p): p is { period?: unknown; start?: string; end?: string } =>
            Boolean(p && typeof p === 'object'),
        )
        .filter(
          (p) =>
            typeof p.start === 'string' &&
            typeof p.end === 'string' &&
            /^\d{1,2}[:：]\d{2}$/.test(p.start.trim()) &&
            /^\d{1,2}[:：]\d{2}$/.test(p.end.trim()),
        )
        .map((p, idx) => {
          const [sh, sm] = p.start!.trim().split(/[:：]/);
          const [eh, em] = p.end!.trim().split(/[:：]/);
          return {
            period: Math.max(1, Math.min(14, Math.round(Number(p.period) || idx + 1))),
            start: `${String(Number(sh)).padStart(2, '0')}:${sm}`,
            end: `${String(Number(eh)).padStart(2, '0')}:${em}`,
          };
        });

      out.push({
        id: generateId(),
        kind: 'batch_import_courses',
        label:
          typeof raw.label === 'string' && raw.label.trim()
            ? raw.label.trim()
            : `导入排课（共 ${items.length} 条）`,
        courses: items,
        detectedPeriods: detectedPeriods.length >= 2 ? detectedPeriods : undefined,
        replaceAll: finalReplace,
        status: 'pending',
      });
    } else if (kind === 'update_task') {
      const matched = findTaskByIdOrTitle(
        raw.taskId,
        raw.originalTitle || raw.taskTitle || raw.targetTitle || raw.title,
        data.tasks,
      );
      if (!matched) continue;

      const src =
        raw.patch && typeof raw.patch === 'object'
          ? (raw.patch as Record<string, unknown>)
          : raw;

      const patch: AiUpdateTaskAction['patch'] = {};
      const summaryLines: string[] = [];

      if (typeof src.title === 'string' && src.title.trim()) {
        const nextTitle = src.title.trim();
        // Avoid treating lookup title as a rename when flat format was used and nothing changed
        if (nextTitle !== matched.title && (raw.patch || src.newTitle || src.title !== raw.originalTitle)) {
          patch.title = nextTitle;
          summaryLines.push(`标题：${matched.title} → ${nextTitle}`);
        }
      }
      if (typeof src.newTitle === 'string' && src.newTitle.trim() && src.newTitle.trim() !== matched.title) {
        patch.title = src.newTitle.trim();
        summaryLines.push(`标题：${matched.title} → ${patch.title}`);
      }
      if (typeof src.location === 'string') {
        const nextLoc = src.location.trim();
        if (nextLoc !== (matched.location || '')) {
          patch.location = nextLoc;
          summaryLines.push(`地点/考场：${matched.location || '未填'} → ${nextLoc || '已清除'}`);
        }
      }
      if (typeof src.notes === 'string') {
        const nextNotes = src.notes.trim();
        if (nextNotes !== (matched.notes || '')) {
          patch.notes = nextNotes;
          summaryLines.push(`备注：${nextNotes ? nextNotes.slice(0, 60) : '已清空'}`);
        }
      }

      if ('startDate' in src) {
        const parsed = parseFlexibleDate(src.startDate);
        if (parsed !== undefined && parsed !== (matched.startDate || null)) {
          patch.startDate = parsed;
          summaryLines.push(`开放日期：${matched.startDate || '无'} → ${parsed || '清除'}`);
        }
      }
      if ('startTime' in src) {
        const parsed = parseFlexibleTime(src.startTime);
        if (parsed !== undefined && parsed !== (matched.startTime || null)) {
          patch.startTime = parsed;
          summaryLines.push(`开放时间：${matched.startTime || '无'} → ${parsed || '清除'}`);
        }
      }
      if ('dueDate' in src) {
        const parsed = parseFlexibleDate(src.dueDate);
        if (parsed !== undefined && parsed !== (matched.dueDate || null)) {
          patch.dueDate = parsed;
          summaryLines.push(`日期：${matched.dueDate || '未设'} → ${parsed || '清除'}`);
        }
      }
      if ('dueTime' in src) {
        const parsed = parseFlexibleTime(src.dueTime);
        if (parsed !== undefined && parsed !== (matched.dueTime || null)) {
          patch.dueTime = parsed;
          summaryLines.push(`时间：${matched.dueTime || '未设'} → ${parsed || '清除'}`);
        }
      }
      if (Array.isArray(src.tags)) {
        const nextTags = normalizeTagsList(src.tags.map(String));
        patch.tags = nextTags;
        summaryLines.push(`标签：${nextTags.length > 0 ? nextTags.join('、') : '清除标签'}`);
      }
      const validRepeats: RepeatRule[] = ['none', 'daily', 'weekdays', 'weekly', 'monthly'];
      if (typeof src.repeatRule === 'string' && validRepeats.includes(src.repeatRule as RepeatRule)) {
        const nextRep = src.repeatRule as RepeatRule;
        if (nextRep !== matched.repeatRule) {
          patch.repeatRule = nextRep;
          summaryLines.push(`重复：${REPEAT_LABELS[matched.repeatRule]} → ${REPEAT_LABELS[nextRep]}`);
        }
      }
      if (typeof src.isStarred === 'boolean' && src.isStarred !== matched.isStarred) {
        patch.isStarred = src.isStarred;
        summaryLines.push(`星标：${src.isStarred ? '加星标' : '取消星标'}`);
      }
      if (typeof src.isCompleted === 'boolean' && src.isCompleted !== matched.isCompleted) {
        patch.isCompleted = src.isCompleted;
        summaryLines.push(`状态：${src.isCompleted ? '标记为已完成' : '恢复为未完成'}`);
      }
      if (src.listId || src.listNameHint || src.listName) {
        const targetList = findListByIdOrName(src.listId, src.listNameHint || src.listName, data.lists);
        if (targetList && targetList.id !== matched.listId) {
          patch.listId = targetList.id;
          patch.listNameHint = targetList.name;
          summaryLines.push(`移动到列表：${targetList.name}`);
        }
      }

      const taskSubs = data.subtasks.filter((s) => s.taskId === matched.id);
      const addSubtasks = Array.isArray(raw.addSubtasks)
        ? raw.addSubtasks.map((s) => String(s).trim()).filter(Boolean).slice(0, 12)
        : undefined;
      if (addSubtasks && addSubtasks.length > 0) {
        summaryLines.push(`新增子任务：${addSubtasks.join('、')}`);
      }

      const toggleSubtasks: NonNullable<AiUpdateTaskAction['toggleSubtasks']> = [];
      if (Array.isArray(raw.toggleSubtasks)) {
        for (const ts of raw.toggleSubtasks) {
          if (!ts || typeof ts !== 'object') continue;
          const obj = ts as Record<string, unknown>;
          const sub =
            taskSubs.find((s) => s.id === String(obj.subtaskId || '').trim()) ||
            (typeof obj.title === 'string'
              ? taskSubs.find((s) =>
                  normalizeLookupText(s.title).includes(normalizeLookupText(String(obj.title))),
                )
              : undefined);
          if (sub && typeof obj.isCompleted === 'boolean') {
            toggleSubtasks.push({
              subtaskId: sub.id,
              title: sub.title,
              isCompleted: obj.isCompleted,
            });
            summaryLines.push(`子任务「${sub.title}」→ ${obj.isCompleted ? '已完成' : '未完成'}`);
          }
        }
      }

      const deleteSubtaskIds: string[] = [];
      if (Array.isArray(raw.deleteSubtaskIds)) {
        for (const idOrTitle of raw.deleteSubtaskIds) {
          const val = String(idOrTitle || '').trim();
          const sub =
            taskSubs.find((s) => s.id === val) ||
            taskSubs.find((s) => normalizeLookupText(s.title).includes(normalizeLookupText(val)));
          if (sub && !deleteSubtaskIds.includes(sub.id)) {
            deleteSubtaskIds.push(sub.id);
            summaryLines.push(`删除子任务：${sub.title}`);
          }
        }
      }

      if (
        Object.keys(patch).length === 0 &&
        (!addSubtasks || addSubtasks.length === 0) &&
        toggleSubtasks.length === 0 &&
        deleteSubtaskIds.length === 0
      ) {
        continue;
      }

      out.push({
        id: generateId(),
        kind: 'update_task',
        taskId: matched.id,
        originalTitle: matched.title,
        patch,
        addSubtasks: addSubtasks && addSubtasks.length > 0 ? addSubtasks : undefined,
        toggleSubtasks: toggleSubtasks.length > 0 ? toggleSubtasks : undefined,
        deleteSubtaskIds: deleteSubtaskIds.length > 0 ? deleteSubtaskIds : undefined,
        summaryLines,
        status: 'pending',
      });
    } else if (kind === 'delete_task') {
      const matched = findTaskByIdOrTitle(
        raw.taskId,
        raw.taskTitle || raw.title,
        data.tasks,
      );
      if (!matched) continue;
      const hintParts = [
        matched.dueDate ? `${matched.dueDate}${matched.dueTime ? ' ' + matched.dueTime : ''}` : '',
        matched.location || '',
      ].filter(Boolean);
      out.push({
        id: generateId(),
        kind: 'delete_task',
        taskId: matched.id,
        taskTitle: matched.title,
        detailHint: hintParts.join(' · ') || undefined,
        status: 'pending',
      });
    } else if (kind === 'update_course') {
      const matched = findCourseByIdOrName(
        raw.courseId,
        raw.originalName || raw.courseName || raw.name,
        data.courses,
      );
      if (!matched) continue;

      const src =
        raw.patch && typeof raw.patch === 'object'
          ? (raw.patch as Record<string, unknown>)
          : raw;
      const patch: AiUpdateCourseAction['patch'] = {};
      const summaryLines: string[] = [];

      if (typeof src.newName === 'string' && src.newName.trim() && src.newName.trim() !== matched.name) {
        patch.name = src.newName.trim();
        summaryLines.push(`课程名：${matched.name} → ${patch.name}`);
      } else if (
        raw.patch &&
        typeof src.name === 'string' &&
        src.name.trim() &&
        src.name.trim() !== matched.name
      ) {
        patch.name = src.name.trim();
        summaryLines.push(`课程名：${matched.name} → ${patch.name}`);
      }
      if (typeof src.location === 'string' && src.location.trim() !== matched.location) {
        patch.location = src.location.trim();
        summaryLines.push(`教室：${matched.location || '未填'} → ${patch.location || '清除'}`);
      }
      if (typeof src.teacher === 'string' && src.teacher.trim() !== matched.teacher) {
        patch.teacher = src.teacher.trim();
        summaryLines.push(`教师：${matched.teacher || '未填'} → ${patch.teacher || '清除'}`);
      }
      if (typeof src.dayOfWeek === 'number' && src.dayOfWeek >= 1 && src.dayOfWeek <= 7) {
        const dow = Math.round(src.dayOfWeek);
        if (dow !== matched.dayOfWeek) {
          patch.dayOfWeek = dow;
          summaryLines.push(`星期：${WEEKDAY_NAMES_MON[matched.dayOfWeek - 1]} → ${WEEKDAY_NAMES_MON[dow - 1]}`);
        }
      }
      if (typeof src.startPeriod === 'number' && src.startPeriod >= 1 && src.startPeriod <= 14) {
        patch.startPeriod = Math.round(src.startPeriod);
      }
      if (typeof src.endPeriod === 'number' && src.endPeriod >= 1 && src.endPeriod <= 14) {
        patch.endPeriod = Math.max(patch.startPeriod ?? matched.startPeriod, Math.round(src.endPeriod));
      }
      if (patch.startPeriod !== undefined || patch.endPeriod !== undefined) {
        const sp = patch.startPeriod ?? matched.startPeriod;
        const ep = patch.endPeriod ?? Math.max(sp, matched.endPeriod);
        summaryLines.push(`节次：第${matched.startPeriod}-${matched.endPeriod}节 → 第${sp}-${ep}节`);
      }
      if ('startTime' in src) {
        const t = parseFlexibleTime(src.startTime);
        if (t !== undefined) {
          patch.startTime = t || '';
          summaryLines.push(`上课时间：${t || '跟随节次'}`);
        }
      }
      if ('endTime' in src) {
        const t = parseFlexibleTime(src.endTime);
        if (t !== undefined) {
          patch.endTime = t || '';
          summaryLines.push(`下课时间：${t || '跟随节次'}`);
        }
      }
      if (typeof src.startWeek === 'number' && src.startWeek >= 1 && src.startWeek <= 25) {
        patch.startWeek = Math.round(src.startWeek);
      }
      if (typeof src.endWeek === 'number' && src.endWeek >= 1 && src.endWeek <= 25) {
        patch.endWeek = Math.max(patch.startWeek ?? matched.startWeek, Math.round(src.endWeek));
      }
      if (src.weekType === 'all' || src.weekType === 'odd' || src.weekType === 'even') {
        patch.weekType = src.weekType;
      }
      if (Array.isArray(src.weeks)) {
        const cleanWeeks = Array.from(
          new Set(src.weeks.map((n) => Math.round(Number(n))).filter((n) => n >= 1 && n <= 25)),
        ).sort((a, b) => a - b);
        patch.weeks = cleanWeeks;
        if (cleanWeeks.length > 0) {
          patch.startWeek = cleanWeeks[0];
          patch.endWeek = cleanWeeks[cleanWeeks.length - 1];
          summaryLines.push(`周次：第 ${cleanWeeks.join(', ')} 周`);
        }
      } else if (patch.startWeek !== undefined || patch.endWeek !== undefined || patch.weekType !== undefined) {
        const sw = patch.startWeek ?? matched.startWeek;
        const ew = patch.endWeek ?? Math.max(sw, matched.endWeek);
        const wt = patch.weekType ?? matched.weekType;
        summaryLines.push(`周次：第${sw}-${ew}周${wt === 'odd' ? '(单)' : wt === 'even' ? '(双)' : ''}`);
      }
      if (typeof src.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(src.color.trim())) {
        patch.color = src.color.trim();
        summaryLines.push(`色标：${patch.color}`);
      }
      if (typeof src.notes === 'string' && src.notes.trim() !== matched.notes) {
        patch.notes = src.notes.trim();
        summaryLines.push(`备注：${patch.notes || '已清空'}`);
      }

      if (Object.keys(patch).length === 0) continue;

      out.push({
        id: generateId(),
        kind: 'update_course',
        courseId: matched.id,
        originalName: matched.name,
        patch,
        summaryLines,
        status: 'pending',
      });
    } else if (kind === 'delete_course') {
      const matched = findCourseByIdOrName(raw.courseId, raw.courseName || raw.name, data.courses);
      if (!matched) continue;
      const removeWeeks = Array.isArray(raw.removeWeeks)
        ? Array.from(
            new Set(raw.removeWeeks.map((n) => Math.round(Number(n))).filter((n) => n >= 1 && n <= 25)),
          ).sort((a, b) => a - b)
        : undefined;
      const mode: 'delete_all' | 'remove_weeks' =
        raw.mode === 'remove_weeks' && removeWeeks && removeWeeks.length > 0
          ? 'remove_weeks'
          : 'delete_all';
      const wd = WEEKDAY_NAMES_MON[(matched.dayOfWeek - 1) % 7];
      out.push({
        id: generateId(),
        kind: 'delete_course',
        courseId: matched.id,
        courseName: matched.name,
        mode,
        removeWeeks: mode === 'remove_weeks' ? removeWeeks : undefined,
        detailHint: `${wd} 第${matched.startPeriod}-${matched.endPeriod}节 · ${formatCourseWeeksLabel(matched)}${
          matched.location ? ` · ${matched.location}` : ''
        }`,
        status: 'pending',
      });
    } else if (kind === 'manage_list') {
      const op = String(raw.operation || '').trim();
      if (op === 'create') {
        const name = String(raw.name || '').trim();
        if (!name) continue;
        const color =
          typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color.trim())
            ? raw.color.trim()
            : LIST_COLORS[0].value;
        out.push({
          id: generateId(),
          kind: 'manage_list',
          operation: 'create',
          name,
          color,
          status: 'pending',
        });
      } else if (op === 'update' || op === 'delete') {
        const matched = findListByIdOrName(raw.listId, raw.originalName || raw.name, data.lists);
        if (!matched) continue;
        if (op === 'delete' && data.lists.length <= 1) continue;
        const nextName =
          typeof raw.newName === 'string' && raw.newName.trim()
            ? raw.newName.trim()
            : typeof raw.name === 'string' && raw.name.trim() && raw.name.trim() !== matched.name
              ? raw.name.trim()
              : undefined;
        const nextColor =
          typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color.trim())
            ? raw.color.trim()
            : undefined;
        if (op === 'update' && !nextName && !nextColor) continue;
        out.push({
          id: generateId(),
          kind: 'manage_list',
          operation: op,
          listId: matched.id,
          originalName: matched.name,
          name: nextName || matched.name,
          color: nextColor,
          status: 'pending',
        });
      }
    } else if (kind === 'update_timetable_settings') {
      const summaryLines: string[] = [];
      const semesterName =
        typeof raw.semesterName === 'string' && raw.semesterName.trim()
          ? raw.semesterName.trim()
          : undefined;
      if (semesterName && semesterName !== settings.semesterName) {
        summaryLines.push(`学期名称：${settings.semesterName} → ${semesterName}`);
      }

      const currentWeekNumber =
        typeof raw.currentWeekNumber === 'number' && raw.currentWeekNumber >= 1 && raw.currentWeekNumber <= 25
          ? Math.round(raw.currentWeekNumber)
          : undefined;
      let semesterStartDate = parseFlexibleDate(raw.semesterStartDate) || undefined;
      if (!semesterStartDate && currentWeekNumber) {
        semesterStartDate = computeSemesterStartFromWeek(currentWeekNumber, getTodayYMD());
        summaryLines.push(`本周校准：设为第 ${currentWeekNumber} 周（第1周周一：${semesterStartDate}）`);
      } else if (semesterStartDate) {
        semesterStartDate = normalizeToMondayYMD(semesterStartDate);
        summaryLines.push(`第1周周一日期：${settings.semesterStartDate} → ${semesterStartDate}`);
      }

      const totalWeeks =
        typeof raw.totalWeeks === 'number' && raw.totalWeeks >= 1 && raw.totalWeeks <= 30
          ? Math.round(raw.totalWeeks)
          : undefined;
      if (totalWeeks && totalWeeks !== settings.totalWeeks) {
        summaryLines.push(`总周数：${settings.totalWeeks} 周 → ${totalWeeks} 周`);
      }

      let periods: PeriodTime[] | undefined;
      if (Array.isArray(raw.periods) && raw.periods.length > 0) {
        const parsedPeriods = raw.periods
          .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
          .map((p, idx) => ({
            period: Math.max(1, Math.min(14, Math.round(Number(p.period) || idx + 1))),
            start: parseFlexibleTime(p.start) || '',
            end: parseFlexibleTime(p.end) || '',
          }))
          .filter((p) => p.start && p.end);
        if (parsedPeriods.length > 0) {
          // Support partial patch (e.g. only updating period 1 & 2) by merging into existing periods
          const merged = (settings.periods.length > 0 ? settings.periods : DEFAULT_PERIODS).map((p) => ({
            ...p,
          }));
          for (const upd of parsedPeriods) {
            const idx = merged.findIndex((m) => m.period === upd.period);
            if (idx >= 0) merged[idx] = upd;
            else merged.push(upd);
          }
          merged.sort((a, b) => a.period - b.period);
          periods = merged;
          summaryLines.push(
            `作息时间更新：${parsedPeriods.map((p) => `第${p.period}节 ${p.start}-${p.end}`).join('、')}`,
          );
        }
      }

      if (summaryLines.length === 0) continue;

      out.push({
        id: generateId(),
        kind: 'update_timetable_settings',
        semesterName,
        semesterStartDate,
        currentWeekNumber,
        totalWeeks,
        periods,
        summaryLines,
        status: 'pending',
      });
    } else if (kind === 'update_app_preference') {
      const summaryLines: string[] = [];
      const theme = raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : undefined;
      if (theme) summaryLines.push(`主题外观：切换为${theme === 'dark' ? '深色模式' : '浅色模式'}`);

      const mobileDockMode =
        raw.mobileDockMode === 'split' ||
        raw.mobileDockMode === 'google-fab' ||
        raw.mobileDockMode === 'unified'
          ? raw.mobileDockMode
          : undefined;
      if (mobileDockMode) {
        const labelMap = {
          split: '分离双胶囊',
          'google-fab': 'Google 悬浮球',
          unified: '一体四格',
        };
        summaryLines.push(`手机底栏方案：${labelMap[mobileDockMode]}`);
      }

      const appIcon =
        raw.appIcon === 'porcelain' ||
        raw.appIcon === 'sapphire' ||
        raw.appIcon === 'midnight' ||
        raw.appIcon === 'acrylic'
          ? raw.appIcon
          : undefined;
      if (appIcon) {
        const iconMap = {
          porcelain: '02 悬浮磨砂白瓷',
          sapphire: '01 液态玻璃蓝宝石',
          midnight: '03 深空磨砂钛蓝',
          acrylic: '04 立体叠层卡片',
        };
        summaryLines.push(`应用图标：${iconMap[appIcon]}`);
      }

      const uiSoundEnabled =
        typeof raw.uiSoundEnabled === 'boolean' ? raw.uiSoundEnabled : undefined;
      if (uiSoundEnabled !== undefined) {
        summaryLines.push(`交互音效：${uiSoundEnabled ? '开启' : '静音'}`);
      }

      if (summaryLines.length === 0) continue;

      out.push({
        id: generateId(),
        kind: 'update_app_preference',
        theme,
        mobileDockMode,
        appIcon,
        uiSoundEnabled,
        summaryLines,
        status: 'pending',
      });
    }
  }

  void COURSE_COLORS;
  return out;
}

/**
 * 构建未来 14 天逐日精确排课表（含 courseId、第几周、日期、星期、节次、时间），供 AI 准确执行调课
 */
export function buildUpcomingCalendarContextForAi(
  data: AppDataSnapshot,
  now = new Date(),
): string {
  const settings = data.timetableSettings;
  const lines: string[] = [];
  const todayBase = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  lines.push('【未来 14 天逐日排课与日期对照（调课与添加日程请严格按此日期与 courseId）】');
  for (let offset = 0; offset < 14; offset++) {
    const d = new Date(todayBase.getFullYear(), todayBase.getMonth(), todayBase.getDate() + offset);
    const ymd = formatDateYMD(d);
    const dow = getDayOfWeekMon1(ymd);
    const wd = WEEKDAY_NAMES_MON[dow - 1];
    const weekNum = getSemesterWeekForDate(ymd, settings);
    const relTag = offset === 0 ? '今天' : offset === 1 ? '明天' : offset === 2 ? '后天' : '';

    const dayCourses = data.courses
      .filter((c) => c.dayOfWeek === dow && isCourseActiveInWeek(c, weekNum))
      .sort((a, b) => a.startPeriod - b.startPeriod);

    const courseStr =
      dayCourses.length === 0
        ? '无课'
        : dayCourses
            .map((c, idx) => {
              const range = getCourseTimeRange(c, settings);
              return `[当天第${idx + 1}门] courseId="${c.id}" 《${c.name}》 第${c.startPeriod}-${c.endPeriod}节(${range.start}-${range.end}, 教室:${c.location || '未填'})`;
            })
            .join(' | ');

    lines.push(
      `- ${ymd} ${wd}${relTag ? `(${relTag})` : ''} [第${weekNum}周]: ${courseStr}`,
    );
  }

  if (data.courses.length > 0) {
    lines.push('\n【全部课程索引（用于调课/修改课程/删课匹配 courseId）】');
    for (const c of data.courses) {
      const wd = WEEKDAY_NAMES_MON[(c.dayOfWeek - 1) % 7];
      const wLabel =
        c.weeks && c.weeks.length > 0
          ? `${c.weeks.join(',')}周`
          : `${c.startWeek}-${c.endWeek}周${c.weekType === 'odd' ? '(单)' : c.weekType === 'even' ? '(双)' : ''}`;
      const customClock = c.startTime && c.endTime ? ` | 自定义时间:${c.startTime}-${c.endTime}` : '';
      lines.push(
        `- courseId="${c.id}" | 《${c.name}》 | ${wd} 第${c.startPeriod}-${c.endPeriod}节 | ${wLabel} | 教室:"${c.location || ''}" | 老师:"${c.teacher || ''}"${customClock}${c.notes ? ` | 备注:"${c.notes.slice(0, 60)}"` : ''}`,
      );
    }
  }

  const listNameById = new Map(data.lists.map((l) => [l.id, l.name]));
  const subsByTask = new Map<string, typeof data.subtasks>();
  for (const s of data.subtasks) {
    const arr = subsByTask.get(s.taskId) || [];
    arr.push(s);
    subsByTask.set(s.taskId, arr);
  }

  const activeTasks = [...data.tasks]
    .filter((t) => !t.isCompleted)
    .sort((a, b) => (a.startDate || a.dueDate || '9999-99-99').localeCompare(b.startDate || b.dueDate || '9999-99-99'));
  const recentCompleted = [...data.tasks]
    .filter((t) => t.isCompleted)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, 30);

  const formatTaskIndexLine = (t: TaskItem): string => {
    const timeStr =
      t.startDate && t.dueDate
        ? `限时窗口 ${t.startDate}${t.startTime ? ' ' + t.startTime : ''} ~ ${t.dueDate}${t.dueTime ? ' ' + t.dueTime : ''}`
        : t.dueDate
          ? `${t.dueDate}${t.dueTime ? ' ' + t.dueTime : ''}`
          : '无日期';
    const subs = subsByTask.get(t.id) || [];
    const subStr =
      subs.length > 0
        ? ` | 子任务:[${subs.map((s) => `${s.isCompleted ? '✓' : '○'}"${s.title}"(id="${s.id}")`).join(', ')}]`
        : '';
    return `- taskId="${t.id}" | [${t.isCompleted ? '已完成' : '未完成'}${t.isStarred ? ',★' : ''}] 标题:"${t.title}" | 列表:"${listNameById.get(t.listId) || '默认'}"(listId="${t.listId}") | 时间:${timeStr} | 地点:"${t.location || ''}" | 标签:[${(t.tags || []).join(',')}] | 重复:${t.repeatRule}${t.notes ? ` | 备注:"${t.notes.slice(0, 80)}"` : ''}${subStr}`;
  };

  lines.push(`\n【全部未完成任务与考试完整索引（共 ${activeTasks.length} 条，包含远期考试与全部日程；修改/完成/删除必须复制真实 taskId）】`);
  if (activeTasks.length === 0) {
    lines.push('- 无未完成任务');
  } else {
    for (const t of activeTasks.slice(0, 150)) {
      lines.push(formatTaskIndexLine(t));
    }
  }

  if (recentCompleted.length > 0) {
    lines.push(`\n【最近已完成任务/考试索引（最近 ${recentCompleted.length} 条，可用于恢复未完成或修改信息）】`);
    for (const t of recentCompleted) {
      lines.push(formatTaskIndexLine(t));
    }
  }

  lines.push('\n【全部任务列表索引（listId）】');
  for (const l of data.lists) {
    lines.push(`- listId="${l.id}" | 名称:"${l.name}" | 颜色:${l.color}${l.isDefault ? ' (默认)' : ''}`);
  }

  const periodsStr = (settings.periods.length > 0 ? settings.periods : DEFAULT_PERIODS)
    .map((p) => `第${p.period}节(${p.start}-${p.end})`)
    .join(' ');
  lines.push(
    `\n【学期与作息配置】学期:"${settings.semesterName}" | 第1周周一:${settings.semesterStartDate} | 总周数:${settings.totalWeeks} | 作息:${periodsStr}`,
  );

  return lines.join('\n');
}
