import {
  WEEKDAY_NAMES_MON,
  type AiAssistantAction,
  type AiBatchCourseItem,
  type AiCreateTaskAction,
  type AiRescheduleCourseAction,
  type AppDataSnapshot,
  type CourseItem,
  type PeriodTime,
  type RepeatRule,
  type TaskItem,
  type TimetableSettings,
  type WeekParity,
} from '../types';
import { formatDateYMD } from './date';
import { generateId, nowIso } from './id';
import {
  DEFAULT_PERIODS,
  getCourseTimeRange,
  getDatesForWeek,
  getDayOfWeekMon1,
  getSemesterWeekForDate,
  isCourseActiveInWeek,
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
      const courseId = String(raw.courseId || '').trim();
      const matchedCourse =
        data.courses.find((c) => c.id === courseId) ||
        (typeof raw.courseName === 'string'
          ? data.courses.find(
              (c) =>
                c.name.includes(raw.courseName as string) ||
                (raw.courseName as string).includes(c.name),
            )
          : undefined);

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
    }
  }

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
    lines.push('\n【全部课程索引（用于跨周/永久调课匹配 courseId）】');
    for (const c of data.courses) {
      const wd = WEEKDAY_NAMES_MON[(c.dayOfWeek - 1) % 7];
      const wLabel =
        c.weeks && c.weeks.length > 0
          ? `${c.weeks.join(',')}周`
          : `${c.startWeek}-${c.endWeek}周${c.weekType === 'odd' ? '(单)' : c.weekType === 'even' ? '(双)' : ''}`;
      lines.push(
        `- courseId="${c.id}" | 《${c.name}》 | ${wd} 第${c.startPeriod}-${c.endPeriod}节 | ${wLabel} | 教室:${c.location || '未填'} | 老师:${c.teacher || '未填'}`,
      );
    }
  }

  lines.push(
    `\n【任务列表名称】${data.lists.map((l) => l.name).join('、')}（考试类会自动归入「考试安排」）`,
  );

  return lines.join('\n');
}
