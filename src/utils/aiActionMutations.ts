import {
  WEEKDAY_NAMES_MON,
  type AiRescheduleCourseAction,
  type CourseItem,
  type TimetableSettings,
  type WeekParity,
} from '../types/index.ts';
import { addDaysYMD } from './date.ts';
import { generateId, nowIso } from './id.ts';
import {
  getCourseActiveWeeks,
  getSemesterWeekForDate,
  pickCourseColor,
  summarizeCourseWeeks,
} from './timetable.ts';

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
  const origWeeks = getCourseActiveWeeks(orig);

  if (action.mode === 'cancel_occurrence') {
    if (!sourceWeek) return null;
    const remaining = origWeeks.filter((w) => w !== sourceWeek);
    if (remaining.length === 0) {
      return {
        deletedCourseId: orig.id,
        summary: `已取消第 ${sourceWeek} 周的《${orig.name}》`,
      };
    }
    const sum = summarizeCourseWeeks(remaining);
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

  const sum = summarizeCourseWeeks(remaining);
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

export interface ExamTaskDraftLike {
  courseName: string;
  weekNumber: number | null;
  dayOfWeek: number | null;
  startDate?: string | null;
  examDate: string | null;
  startTime: string | null;
  endTime: string | null;
  location: string;
  targetClass: string;
  notes: string;
  selected: boolean;
}

export interface GeneratedExamTaskInput {
  title: string;
  notes: string;
  location: string;
  listId: string;
  startDate?: string | null;
  startTime?: string | null;
  dueDate: string | null;
  dueTime: string | null;
  tags: string[];
  repeatRule: 'none';
  isStarred: boolean;
}

/**
 * 将选中的考试草稿批量转为任务输入（支持自动附加考前 N 天复习提醒）
 */
export function examsToTaskInputs(
  exams: ExamTaskDraftLike[],
  options: {
    listId: string;
    starExams: boolean;
    addReviewDaysBefore: number;
  },
): GeneratedExamTaskInput[] {
  const inputs: GeneratedExamTaskInput[] = [];

  for (const exam of exams) {
    if (!exam.selected || !exam.courseName.trim()) continue;

    const isOpenWindow = Boolean(exam.startDate && exam.examDate && exam.startDate <= exam.examDate);

    const metaParts: string[] = [];
    if (!isOpenWindow && exam.weekNumber) {
      const wd = exam.dayOfWeek ? ` ${WEEKDAY_NAMES_MON[exam.dayOfWeek - 1]}` : '';
      metaParts.push(`第${exam.weekNumber}周${wd}`);
    }
    if (!isOpenWindow && exam.startTime) {
      metaParts.push(exam.endTime ? `时间：${exam.startTime}-${exam.endTime}` : `时间：${exam.startTime}`);
    }
    if (exam.location) metaParts.push(`地点：${exam.location}`);
    if (exam.targetClass) metaParts.push(`对象：${exam.targetClass}`);
    if (exam.notes) metaParts.push(exam.notes);

    inputs.push({
      title: `【考试】${exam.courseName}`,
      notes: metaParts.join(' · '),
      location: exam.location || '',
      listId: options.listId,
      startDate: isOpenWindow ? exam.startDate : null,
      startTime: isOpenWindow ? exam.startTime || '00:00' : null,
      dueDate: exam.examDate,
      dueTime: isOpenWindow ? exam.endTime || '23:59' : exam.startTime,
      tags: ['考试'],
      repeatRule: 'none',
      isStarred: options.starExams,
    });

    const reviewAnchor = isOpenWindow ? exam.startDate : exam.examDate;
    if (options.addReviewDaysBefore > 0 && reviewAnchor) {
      const reviewDate = addDaysYMD(reviewAnchor, -options.addReviewDaysBefore);
      inputs.push({
        title: `【考前复习】${exam.courseName}`,
        notes: `距考试${isOpenWindow ? '开放' : ''}（${reviewAnchor}${exam.startTime ? ' ' + exam.startTime : ''}${
          exam.location ? ' · ' + exam.location : ''
        }）还有 ${options.addReviewDaysBefore} 天，整理重点与历年题。`,
        location: exam.location || '',
        listId: options.listId,
        dueDate: reviewDate,
        dueTime: null,
        tags: ['考试'],
        repeatRule: 'none',
        isStarred: false,
      });
    }
  }

  return inputs;
}

export interface CollegeCourseEntryLike {
  name: string;
  teacher: string;
  location: string;
  dayOfWeek: number;
  startPeriod: number;
  endPeriod: number;
  startTime?: string;
  endTime?: string;
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
  category: 'theory' | 'lab' | 'design' | 'other';
  notes: string;
  sourceSheet?: string;
}

/**
 * 将查课表结果转换为正式 CourseItem（用于一键追加/替换到我的课程表）
 */
export function collegeEntriesToCourseItems(entries: CollegeCourseEntryLike[]): CourseItem[] {
  const now = nowIso();
  return entries.map((e, idx) => {
    const prefixNote = [
      e.category === 'design' ? '课程设计' : e.category === 'lab' ? '实验课' : '',
      e.notes,
      e.sourceSheet ? `来源:${e.sourceSheet}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    return {
      id: generateId(),
      name: e.name,
      teacher: e.teacher,
      location: e.location,
      dayOfWeek: e.dayOfWeek,
      startPeriod: e.startPeriod,
      endPeriod: Math.max(e.startPeriod, e.endPeriod),
      startTime: e.startTime,
      endTime: e.endTime,
      startWeek: e.startWeek,
      endWeek: Math.max(e.startWeek, e.endWeek),
      weekType: e.weekType,
      weeks: e.weeks && e.weeks.length > 0 ? e.weeks : undefined,
      color: pickCourseColor(e.name, idx),
      notes: prefixNote,
      createdAt: now,
      updatedAt: now,
    };
  });
}
