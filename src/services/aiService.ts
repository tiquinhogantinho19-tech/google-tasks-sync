import {
  WEEKDAY_NAMES_MON,
  type AiAssistantAction,
  type AiBatchCourseItem,
  type AiBatchExamItem,
  type AiChatMessage,
  type AiConfig,
  type AiNextPlan,
  type AiPlanStep,
  type AppDataSnapshot,
} from '../types';
import {
  addDaysYMD,
  formatDateYMD,
  formatFullDateCN,
  getTaskWindowInfo,
  isOverdue,
} from '../utils/date';
import {
  findNextCourseStatus,
  formatCourseSlotLabel,
  formatCourseWeeksLabel,
  getCoursesForDateSorted,
  getDayOfWeekMon1,
  getSemesterWeekForDate,
} from '../utils/timetable';
import type { ParsedCourseDraft } from '../utils/timetableParser';
import {
  autoParseTimetable,
  buildDynamicPeriodsFromCourses,
  parseHtmlTimetable,
  parseSectionedTimetableText,
} from '../utils/timetableParser';
import {
  isStructuredExamWorkbook,
  parseStructuredExamWorkbook,
  prefilterLargeExamText,
  resolveExamDateFields,
  type ExamDraft,
} from '../utils/examParser';
import {
  extractSearchTokens,
  formatEntriesForAiContext,
  parseCollegeSourceDocument,
  prefilterGenericScheduleText,
  queryStructuredCollegeSources,
  type CollegeCourseEntry,
  type ParsedSourceSummary,
  type UnscheduledCourseHint,
} from '../utils/collegeScheduleParser';
import {
  buildLocalDedupeDecisions,
  findExistingDuplicateCourse,
  formatDuplicateGroupsForAi,
  type DedupeDecision,
  type DuplicateCourseGroup,
} from '../utils/courseDedupe';
import {
  buildUpcomingCalendarContextForAi,
  checkRescheduleConflicts,
  normalizeAiActions,
} from '../utils/aiActions';
import {
  formatAiRequestError,
  isAbortLikeError,
  isInstantLocalScheduleQuery,
  isNetworkFetchError,
  needsActionSchemaPrompt,
  parseOpenAiSseLine,
  stripStreamingActionTag,
} from '../utils/aiStream';
import type { ExtractedDocument } from '../utils/documentExtractor';
import { readFileAsDataUrl } from '../utils/documentExtractor';
import {
  compactImageDataUrlForRelay,
  detectImageQualityWarning,
  estimateDataUrlBytes,
  formatImageByteSize,
  isUltraTallImage,
  prepareVisionImagesForAi,
  type PreparedVisionImage,
} from '../utils/imageVision';
import { generateId } from '../utils/id';
import type { CourseItem, PeriodTime, TimetableSettings } from '../types';
import {
  AI_PROVIDER_PRESETS,
  clearLegacyUnscopedAiConfig,
  createDefaultAiConfig,
  hasAiApiKey,
  hasGlmOcrReady,
  isLikelyTextOnlyModel,
  loadAiConfig,
  loadCachedAiPlan,
  saveAiConfig,
  saveCachedAiPlan,
  type AiModelOption,
  type AiProviderPreset,
} from './aiConfigStore';

export {
  AI_PROVIDER_PRESETS,
  clearLegacyUnscopedAiConfig,
  createDefaultAiConfig,
  hasAiApiKey,
  loadAiConfig,
  loadCachedAiPlan,
  saveAiConfig,
  saveCachedAiPlan,
  type AiModelOption,
  type AiProviderPreset,
};

export { formatAiRequestError, isAbortLikeError };

export interface AiChatRequestOptions {
  signal?: AbortSignal;
  onStreamToken?: (visibleText: string) => void;
  onStreamReasoning?: () => void;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new DOMException('已停止生成', 'AbortError');
  }
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (externalSignal?.aborted) {
      throw new DOMException('已停止生成', 'AbortError');
    }
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error(`请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或切换更快的模型`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * 调用 OpenAI 兼容的 GET /models 实时拉取该接口可用模型列表
 */
export async function fetchAvailableAiModels(config: AiConfig): Promise<string[]> {
  if (!config.baseUrl.trim() || !config.apiKey.trim()) {
    throw new Error('请先填写接口地址 (Base URL) 和 API Key');
  }
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/models`;
  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
    },
    15_000,
  );
  if (!resp.ok) {
    throw new Error(`无法拉取模型列表（HTTP ${resp.status}），可直接在下方手动输入模型名`);
  }
  const json = (await resp.json()) as { data?: Array<{ id?: string }> };
  const list = Array.isArray(json.data)
    ? json.data
        .map((m) => (typeof m?.id === 'string' ? m.id.trim() : ''))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b))
    : [];
  if (list.length === 0) {
    throw new Error('接口返回的模型列表为空，可手动输入模型名称');
  }
  return list;
}

function formatDurationCN(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h < 24) return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh > 0 ? `${d} 天 ${rh} 小时` : `${d} 天`;
}

/**
 * 构建精准的当前时间 + 课表 + 日程待办上下文，供 AI 直接准确回答
 */
export function buildScheduleContext(data: AppDataSnapshot, now = new Date()): string {
  const todayYmd = formatDateYMD(now);
  const tomorrowYmd = addDaysYMD(todayYmd, 1);
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const dow = getDayOfWeekMon1(todayYmd);
  const wdName = WEEKDAY_NAMES_MON[dow - 1];
  const weekNum = getSemesterWeekForDate(todayYmd, data.timetableSettings);

  const nextStatus = findNextCourseStatus(data.courses, data.timetableSettings, now);
  const todayCourses = getCoursesForDateSorted(todayYmd, data.courses, data.timetableSettings);
  const tomorrowCourses = getCoursesForDateSorted(tomorrowYmd, data.courses, data.timetableSettings);

  const listMap = new Map(data.lists.map((l) => [l.id, l.name]));
  const activeTasks = data.tasks.filter((t) => !t.isCompleted);
  const overdueTasks = activeTasks.filter((t) => isOverdue(t.dueDate, t.dueTime));
  const todayTasks = activeTasks.filter((t) => t.dueDate === todayYmd && !isOverdue(t.dueDate, t.dueTime));
  const upcomingTasks = activeTasks
    .filter((t) => t.dueDate && t.dueDate > todayYmd && t.dueDate <= addDaysYMD(todayYmd, 7))
    .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
  const laterTasks = activeTasks
    .filter((t) => t.dueDate && t.dueDate > addDaysYMD(todayYmd, 7))
    .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
  const unscheduledStarred = activeTasks.filter((t) => !t.dueDate && t.isStarred);

  const lines: string[] = [
    `【当前时间】${todayYmd} (${wdName}) ${hh}:${mm}，本学期第 ${weekNum} 周（${data.timetableSettings.semesterName}）`,
  ];

  if (nextStatus.ongoing) {
    const c = nextStatus.ongoing.course;
    lines.push(
      `【正在上课】${c.name}（${nextStatus.ongoing.startTime}-${nextStatus.ongoing.endTime}，教室：${c.location || '未填写'}，教师：${c.teacher || '未填写'}）`,
    );
  }
  if (nextStatus.next) {
    const c = nextStatus.next.course;
    const dayTag =
      nextStatus.daysUntilNext === 0
        ? '今天'
        : nextStatus.daysUntilNext === 1
          ? '明天'
          : formatFullDateCN(nextStatus.next.ymd);
    lines.push(
      `【下一节课】${dayTag} ${nextStatus.next.startTime}-${nextStatus.next.endTime}（第${c.startPeriod}-${c.endPeriod}节）《${c.name}》，教室：${c.location || '未填写'}，教师：${c.teacher || '未填写'}，距开课还有 ${formatDurationCN(nextStatus.minutesUntilNext || 0)}`,
    );
  } else {
    lines.push('【下一节课】未来 14 天内暂无排课');
  }

  lines.push(
    `【今日课程 (${todayCourses.length} 节)】${
      todayCourses.length === 0
        ? '今日无课'
        : todayCourses
            .map(
              (s) =>
                `${s.startTime}-${s.endTime} 第${s.course.startPeriod}-${s.course.endPeriod}节《${s.course.name}》教室:${s.course.location || '未填'} 老师:${s.course.teacher || '未填'}`,
            )
            .join('；')
    }`,
  );

  lines.push(
    `【明日课程 (${tomorrowCourses.length} 节)】${
      tomorrowCourses.length === 0
        ? '明日无课'
        : tomorrowCourses
            .map(
              (s) =>
                `${s.startTime}-${s.endTime}《${s.course.name}》教室:${s.course.location || '未填'}`,
            )
            .join('；')
    }`,
  );

  if (data.courses.length > 0) {
    lines.push(
      `【完整课表概览】${data.courses
        .map(
          (c) =>
            `${formatCourseSlotLabel(c)}《${c.name}》(${formatCourseWeeksLabel(c)}, 教室:${c.location || '未填'}, 老师:${c.teacher || '未填'})`,
        )
        .join('；')}`,
    );
  }

  const openWindowTasks = activeTasks
    .map((t) => ({ task: t, win: getTaskWindowInfo(t, now) }))
    .filter((item) => item.win.isWindow && (item.win.phase === 'open' || item.win.phase === 'ending_soon'))
    .sort((a, b) => (a.win.remainingMinutes ?? 999999) - (b.win.remainingMinutes ?? 999999));

  const fmtTask = (t: (typeof activeTasks)[number]) => {
    const w = getTaskWindowInfo(t, now);
    const timeDesc = w.isWindow
      ? `, 限时开放:${w.rangeLabel}(${w.badgeText})`
      : t.dueDate
        ? `, 截止:${t.dueDate}${t.dueTime ? ' ' + t.dueTime : ''}`
        : '';
    const locDesc = t.location ? `, 地点:${t.location}` : '';
    return `${t.isStarred ? '★' : ''}${t.title}[${listMap.get(t.listId) || '任务'}${timeDesc}${locDesc}]`;
  };

  if (openWindowTasks.length > 0) {
    lines.push(
      `【当前限时开放中（区间内任意时间完成即可）(${openWindowTasks.length})】${openWindowTasks
        .slice(0, 8)
        .map((x) => fmtTask(x.task))
        .join('；')}`,
    );
  }
  lines.push(
    `【已逾期待办 (${overdueTasks.length})】${overdueTasks.length ? overdueTasks.slice(0, 8).map(fmtTask).join('；') : '无'}`,
  );
  lines.push(
    `【今日待办 (${todayTasks.length})】${todayTasks.length ? todayTasks.slice(0, 10).map(fmtTask).join('；') : '无'}`,
  );
  lines.push(
    `【未来7天待办 (${upcomingTasks.length})】${upcomingTasks.length ? upcomingTasks.slice(0, 12).map(fmtTask).join('；') : '无'}`,
  );
  if (laterTasks.length > 0) {
    lines.push(
      `【7天以后已排期任务与考试 (${laterTasks.length})】${laterTasks.slice(0, 30).map(fmtTask).join('；')}`,
    );
  }
  if (unscheduledStarred.length > 0) {
    lines.push(`【重要星标无日期任务】${unscheduledStarred.slice(0, 5).map(fmtTask).join('；')}`);
  }

  return lines.join('\n');
}

/**
 * 本地零密钥智能分析兜底：未配置 API Key 时也能实时准确提醒「接下来要干什么」
 */
export function buildLocalNextPlan(data: AppDataSnapshot, now = new Date()): AiNextPlan {
  const todayYmd = formatDateYMD(now);
  const nextStatus = findNextCourseStatus(data.courses, data.timetableSettings, now);
  const activeTasks = data.tasks.filter((t) => !t.isCompleted);
  const overdueTasks = activeTasks.filter((t) => isOverdue(t.dueDate, t.dueTime));
  const todayTasks = activeTasks
    .filter((t) => t.dueDate === todayYmd && !isOverdue(t.dueDate, t.dueTime))
    .sort((a, b) => {
      if (a.isStarred !== b.isStarred) return a.isStarred ? -1 : 1;
      return (a.dueTime || '23:59').localeCompare(b.dueTime || '23:59');
    });

  const openWindows = activeTasks
    .map((t) => ({ task: t, win: getTaskWindowInfo(t, now) }))
    .filter((x) => x.win.isWindow && (x.win.phase === 'open' || x.win.phase === 'ending_soon'))
    .sort((a, b) => (a.win.remainingMinutes ?? 999999) - (b.win.remainingMinutes ?? 999999));
  const urgentWindow = openWindows.find((x) => x.win.phase === 'ending_soon');

  const steps: AiPlanStep[] = [];
  let headline = '今天安排清爽，自由推进学习或休息';
  let urgencyNote: string | undefined;

  if (nextStatus.ongoing) {
    const c = nextStatus.ongoing.course;
    headline = `正在上《${c.name}》· 至 ${nextStatus.ongoing.endTime}${c.location ? ` · ${c.location}` : ''}`;
    steps.push({
      timeLabel: `至 ${nextStatus.ongoing.endTime}`,
      title: `《${c.name}》`,
      detail: `${c.location || ''}${c.teacher ? ` · ${c.teacher}` : ''}`.replace(/^ · /, '') || undefined,
      kind: 'course',
    });
  } else if (nextStatus.next && nextStatus.daysUntilNext === 0 && (nextStatus.minutesUntilNext ?? 999) <= 120) {
    const c = nextStatus.next.course;
    const mins = nextStatus.minutesUntilNext ?? 0;
    headline = `${formatDurationCN(mins)}后上《${c.name}》· ${nextStatus.next.startTime}${c.location ? ` · ${c.location}` : ''}`;
    steps.push({
      timeLabel: `${nextStatus.next.startTime}-${nextStatus.next.endTime}`,
      title: `《${c.name}》`,
      detail: `${c.location || ''}${c.teacher ? ` · ${c.teacher}` : ''}`.replace(/^ · /, '') || undefined,
      kind: 'course',
    });
  } else if (urgentWindow) {
    headline = `限时任务即将截止：「${urgentWindow.task.title}」${urgentWindow.win.badgeText}`;
  } else if (overdueTasks.length > 0) {
    headline = `有 ${overdueTasks.length} 项逾期 · 优先处理「${overdueTasks[0].title}」`;
  } else if (todayTasks.length > 0) {
    headline = `优先处理「${todayTasks[0].title}」${
      todayTasks[0].dueTime ? `（${todayTasks[0].dueTime}前）` : ''
    }`;
  } else if (openWindows.length > 0) {
    headline = `开放中：「${openWindows[0].task.title}」（${openWindows[0].win.badgeText}）`;
  } else if (nextStatus.next) {
    const c = nextStatus.next.course;
    const dayTag = nextStatus.daysUntilNext === 1 ? '明天' : formatFullDateCN(nextStatus.next.ymd);
    headline = `今日无待办 · 下节课 ${dayTag} ${nextStatus.next.startTime}《${c.name}》`;
  }

  if (urgentWindow && !urgencyNote) {
    urgencyNote = `「${urgentWindow.task.title}」${urgentWindow.win.badgeText}`;
  }
  for (const ow of openWindows) {
    if (steps.length >= 3) break;
    steps.push({
      timeLabel: ow.win.badgeText,
      title: ow.task.title,
      detail: ow.win.rangeLabel,
      kind: 'task',
    });
  }

  if (overdueTasks.length > 0) {
    urgencyNote = `注意：有 ${overdueTasks.length} 项已逾期待办尚未处理。`;
    steps.push({
      timeLabel: '优先处理 · 已逾期',
      title: overdueTasks[0].title,
      detail: overdueTasks[0].notes ? overdueTasks[0].notes.slice(0, 40) : undefined,
      kind: 'task',
    });
  }

  for (const t of todayTasks) {
    if (steps.length >= 3) break;
    steps.push({
      timeLabel: t.dueTime ? `今天 ${t.dueTime} 前` : '今天待办',
      title: t.title,
      detail: t.isStarred ? '星标重要' : undefined,
      kind: 'task',
    });
  }

  if (steps.length < 3 && nextStatus.next && !steps.some((s) => s.kind === 'course' && s.title.includes(nextStatus.next!.course.name))) {
    const c = nextStatus.next.course;
    const dayTag =
      nextStatus.daysUntilNext === 0
        ? `今天 ${nextStatus.next.startTime}`
        : nextStatus.daysUntilNext === 1
          ? `明天 ${nextStatus.next.startTime}`
          : `${nextStatus.next.ymd.slice(5)} ${nextStatus.next.startTime}`;
    steps.push({
      timeLabel: dayTag,
      title: `下一节课：《${c.name}》`,
      detail: `${c.location || '教室未填'}${c.teacher ? ` · ${c.teacher}` : ''}`,
      kind: 'course',
    });
  }

  return {
    headline,
    urgencyNote,
    steps: steps.slice(0, 3),
    generatedAt: now.toISOString(),
    source: 'local',
  };
}

/**
 * 本地零密钥快捷问答兜底：针对「下一节课」「教室」「今天有什么课」「接下来干什么」精准秒答
 */
export function answerQuestionLocally(
  question: string,
  data: AppDataSnapshot,
  now = new Date(),
): string {
  const q = question.trim();
  const todayYmd = formatDateYMD(now);
  const tomorrowYmd = addDaysYMD(todayYmd, 1);
  const nextStatus = findNextCourseStatus(data.courses, data.timetableSettings, now);

  if (/考试|考场|期末|期中|重修/.test(q)) {
    const exams = data.tasks
      .filter(
        (t) =>
          !t.isCompleted &&
          ((t.tags || []).includes('考试') || /考试|期末|期中|考场/.test(`${t.title} ${t.notes}`)),
      )
      .sort((a, b) => (a.startDate || a.dueDate || '9999-99-99').localeCompare(b.startDate || b.dueDate || '9999-99-99'));
    if (exams.length === 0) {
      return '目前待办里还没有未完成的考试日程。你可以直接把考试表或在线考试截图贴给我，一键导入。';
    }
    return (
      `你目前共有 **${exams.length} 场** 未完成考试：\n` +
      exams
        .slice(0, 10)
        .map((e) => {
          const win = getTaskWindowInfo(e, now);
          if (win.isWindow) {
            return `• **${e.title}** — 限时开放 ${win.rangeLabel}（${win.badgeText}）${
              e.notes ? `\n  ${e.notes}` : ''
            }`;
          }
          const wk = e.dueDate
            ? `第${getSemesterWeekForDate(e.dueDate, data.timetableSettings)}周 `
            : '';
          const loc = e.location ? ` · 考场：${e.location}` : '';
          return `• **${e.title}** — ${wk}${e.dueDate || '待定'}${e.dueTime ? ' ' + e.dueTime : ''}${loc}${
            e.notes ? `\n  ${e.notes}` : ''
          }`;
        })
        .join('\n')
    );
  }

  if (/未来\s*7\s*天|这周.*任务|本周.*任务|本周待办|未来一周/.test(q)) {
    const weekEnd = addDaysYMD(todayYmd, 7);
    const list = data.tasks
      .filter((t) => {
        if (t.isCompleted || !t.dueDate) return false;
        const win = getTaskWindowInfo(t, now);
        if (win.isWindow && (win.phase === 'open' || win.phase === 'ending_soon')) return true;
        const anchor = win.isWindow && t.startDate ? t.startDate : t.dueDate;
        return anchor >= todayYmd && anchor <= weekEnd;
      })
      .sort((a, b) => (a.startDate || a.dueDate || '').localeCompare(b.startDate || b.dueDate || ''));
    if (list.length === 0) {
      return '未来 7 天暂时没有排期任务或限时考试，安排很轻松。';
    }
    return (
      `未来 7 天共有 **${list.length} 项**待办：\n` +
      list
        .slice(0, 12)
        .map((t) => {
          const win = getTaskWindowInfo(t, now);
          const timeDesc = win.isWindow
            ? `${win.rangeLabel}（${win.badgeText}）`
            : `${t.dueDate}${t.dueTime ? ' ' + t.dueTime : ''}`;
          return `• **${t.title}** — ${timeDesc}`;
        })
        .join('\n')
    );
  }

  if (/下一节|下节|教室|在哪上|几点上课|什么时候上课/.test(q)) {
    const parts: string[] = [];
    if (nextStatus.ongoing) {
      const c = nextStatus.ongoing.course;
      parts.push(
        `你现在正在上 **《${c.name}》**（${nextStatus.ongoing.startTime}-${nextStatus.ongoing.endTime}，教室：**${c.location || '未填写'}**）。`,
      );
    }
    if (nextStatus.next) {
      const c = nextStatus.next.course;
      const dayLabel =
        nextStatus.daysUntilNext === 0
          ? '今天'
          : nextStatus.daysUntilNext === 1
            ? '明天'
            : formatFullDateCN(nextStatus.next.ymd);
      parts.push(
        `下一节课是 **${dayLabel} ${nextStatus.next.startTime}-${nextStatus.next.endTime}**（第${c.startPeriod}-${c.endPeriod}节）的 **《${c.name}》**：\n• 教室：**${c.location || '未填写'}**\n• 教师：${c.teacher || '未填写'}\n• 距离开课还有 **${formatDurationCN(nextStatus.minutesUntilNext || 0)}**`,
      );
    } else {
      parts.push('未来两周课表里暂时没有排课，可以先去「课表」页导入你的学校课表。');
    }
    return parts.join('\n\n');
  }

  if (/明天.*课|明日.*课/.test(q)) {
    const list = getCoursesForDateSorted(tomorrowYmd, data.courses, data.timetableSettings);
    if (list.length === 0) return '明天没有排课，可以自由安排学习或休息。';
    return (
      `明天共有 ${list.length} 节课：\n` +
      list
        .map(
          (s) =>
            `• ${s.startTime}-${s.endTime}（第${s.course.startPeriod}-${s.course.endPeriod}节）《${s.course.name}》 · 教室：${s.course.location || '未填'}`,
        )
        .join('\n')
    );
  }

  if (/今天.*课|今日.*课|有什么课/.test(q)) {
    const list = getCoursesForDateSorted(todayYmd, data.courses, data.timetableSettings);
    if (list.length === 0) return '今天没有排课。';
    return (
      `今天共有 ${list.length} 节课：\n` +
      list
        .map(
          (s) =>
            `• ${s.startTime}-${s.endTime}（第${s.course.startPeriod}-${s.course.endPeriod}节）《${s.course.name}》 · 教室：${s.course.location || '未填'}`,
        )
        .join('\n')
    );
  }

  const plan = buildLocalNextPlan(data, now);
  const stepLines = plan.steps
    .map((s, idx) => `${idx + 1}. [${s.timeLabel}] ${s.title}${s.detail ? `（${s.detail}）` : ''}`)
    .join('\n');
  return `${plan.headline}\n${stepLines ? '\n' + stepLines : ''}\n\n（当前为本地快速分析；在上方「API 配置」填入 DeepSeek / 通义千问 / OpenAI 等密钥即可解锁完整自由对话与深度规划。）`;
}

async function callOpenAiCompatible(
  config: AiConfig,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>,
  temperature = 0.3,
  maxTokens?: number,
  timeoutMs = 90_000,
  signal?: AbortSignal,
): Promise<string> {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const bodyPayload: Record<string, unknown> = {
    model: config.model.trim(),
    messages,
    temperature,
  };
  if (maxTokens) {
    bodyPayload.max_tokens = maxTokens;
  }
  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify(bodyPayload),
    },
    timeoutMs,
    signal,
  );

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    if (resp.status === 401) throw new Error('API Key 无效或已过期（HTTP 401）');
    if (resp.status === 404) throw new Error('接口地址或模型名称不正确（HTTP 404）');
    if (resp.status === 413) throw new Error('上传内容过大（HTTP 413），中转站拒绝接收');
    if (resp.status === 429) throw new Error('请求过于频繁或额度不足（HTTP 429）');
    if (resp.status === 400 && /image|vision|multimodal|content/i.test(errText)) {
      throw new Error(
        `当前模型「${config.model}」不支持图片识别，请在 AI 助手里切换到支持识图的模型（如 qwen-vl-plus / glm-4v-flash / gpt-4o-mini / gemini-2.5-flash）。`,
      );
    }
    throw new Error(`AI 接口返回错误（HTTP ${resp.status}）：${errText.slice(0, 140)}`);
  }

  const json = (await resp.json()) as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null;
        reasoning_content?: string | null;
      };
    }>;
  };
  const choice = json.choices?.[0];
  const rawContent = choice?.message?.content;
  let content = '';
  if (typeof rawContent === 'string') {
    content = rawContent.trim();
  } else if (Array.isArray(rawContent)) {
    content = rawContent
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }

  if (!content) {
    const reasoning = choice?.message?.reasoning_content?.trim() || '';
    if (reasoning && reasoning.includes('{') && reasoning.includes('}')) {
      return reasoning;
    }
    if (choice?.finish_reason === 'length') {
      throw new Error(
        `模型「${config.model}」思考输出达到长度上限，未生成最终正文；可切换普通快答模型（如 deepseek-chat / deepseek-flash）再试。`,
      );
    }
    throw new Error(`模型「${config.model}」返回了空内容（finish_reason: ${choice?.finish_reason || 'unknown'}）`);
  }
  return content;
}

async function callOpenAiCompatibleStream(
  config: AiConfig,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>,
  temperature = 0.2,
  timeoutMs = 45_000,
  options?: AiChatRequestOptions,
): Promise<string> {
  const externalSignal = options?.signal;
  if (externalSignal?.aborted) {
    throw new DOMException('已停止生成', 'AbortError');
  }
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  let timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const bumpWatchdog = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };

  let emittedAny = false;
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: config.model.trim(),
        messages,
        temperature,
        stream: true,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      // Some legacy relays reject stream:true with HTTP 400/405/501 -> fall back cleanly
      if (
        (resp.status === 400 && /stream/i.test(errText)) ||
        resp.status === 405 ||
        resp.status === 501
      ) {
        window.clearTimeout(timer);
        externalSignal?.removeEventListener('abort', onExternalAbort);
        return callOpenAiCompatible(config, messages, temperature, undefined, timeoutMs, externalSignal);
      }
      if (resp.status === 401) throw new Error('API Key 无效或已过期（HTTP 401）');
      if (resp.status === 404) throw new Error('接口地址或模型名称不正确（HTTP 404）');
      if (resp.status === 429) throw new Error('请求过于频繁或额度不足（HTTP 429）');
      throw new Error(`AI 接口返回错误（HTTP ${resp.status}）：${errText.slice(0, 140)}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream') || !resp.body) {
      // Gateway returned either normal JSON or SSE with a non-standard Content-Type (e.g. text/plain)
      const bodyText = await resp.text();
      if (/^\s*data:/m.test(bodyText)) {
        let sseContent = '';
        let sseReasoning = '';
        for (const line of bodyText.split(/\r?\n/)) {
          const parsed = parseOpenAiSseLine(line);
          if (!parsed) continue;
          if (parsed.done) break;
          if (parsed.reasoning) sseReasoning += parsed.reasoning;
          if (parsed.content) sseContent += parsed.content;
        }
        const trimmedSse = sseContent.trim();
        if (trimmedSse) {
          options?.onStreamToken?.(stripStreamingActionTag(trimmedSse));
          return trimmedSse;
        }
        if (sseReasoning.trim() && sseReasoning.includes('{') && sseReasoning.includes('}')) {
          return sseReasoning.trim();
        }
      }
      const json = JSON.parse(bodyText) as {
        choices?: Array<{
          message?: { content?: string | Array<{ type?: string; text?: string }> | null };
        }>;
      };
      const raw = json.choices?.[0]?.message?.content;
      const text = typeof raw === 'string'
        ? raw.trim()
        : Array.isArray(raw)
          ? raw.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('').trim()
          : '';
      if (!text) throw new Error(`模型「${config.model}」返回了空内容`);
      options?.onStreamToken?.(stripStreamingActionTag(text));
      return text;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    let reasoning = '';
    let lastEmitted = '';
    let notifiedReasoning = false;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bumpWatchdog();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const parsed = parseOpenAiSseLine(line);
          if (!parsed) continue;
          if (parsed.done) break;
          if (parsed.reasoning) {
            emittedAny = true;
            reasoning += parsed.reasoning;
            if (!notifiedReasoning && !content) {
              notifiedReasoning = true;
              options?.onStreamReasoning?.();
            }
          }
          if (parsed.content) {
            emittedAny = true;
            content += parsed.content;
            const visible = stripStreamingActionTag(content);
            if (visible !== lastEmitted) {
              lastEmitted = visible;
              options?.onStreamToken?.(visible);
            }
          }
        }
      }
      if (buffer.trim()) {
        const tail = parseOpenAiSseLine(buffer);
        if (tail?.content) {
          emittedAny = true;
          content += tail.content;
          const visible = stripStreamingActionTag(content);
          if (visible !== lastEmitted) {
            options?.onStreamToken?.(visible);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    const trimmed = content.trim();
    if (trimmed) return trimmed;
    if (reasoning.trim() && reasoning.includes('{') && reasoning.includes('}')) {
      return reasoning.trim();
    }
    throw new Error(`模型「${config.model}」返回了空内容`);
  } catch (err) {
    if (externalSignal?.aborted) {
      throw new DOMException('已停止生成', 'AbortError');
    }
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error(`请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或切换更快的模型`);
    }
    // Some relays drop SSE streams over HTTP/2 or CORS before any token is sent -> fall back once to standard POST
    if (!emittedAny && isNetworkFetchError(err)) {
      window.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      const fallbackText = await callOpenAiCompatible(
        config,
        messages,
        temperature,
        undefined,
        timeoutMs,
        externalSignal,
      );
      options?.onStreamToken?.(stripStreamingActionTag(fallbackText));
      return fallbackText;
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function testAiConnection(config: AiConfig): Promise<string> {
  if (!hasAiApiKey(config)) {
    throw new Error('请先完整填写接口地址、模型名和 API Key');
  }
  const reply = await callOpenAiCompatible(
    config,
    [{ role: 'user', content: '请只回复两个字：连接成功' }],
    0,
    undefined,
    15_000,
  );
  return reply;
}

function extractJsonBlock(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) return raw.slice(start, end + 1);
  return raw.trim();
}

/**
 * 调用用户配置的 AI 生成简洁的「接下来要干什么」结构化提醒
 */
export async function generateAiNextPlan(
  config: AiConfig,
  data: AppDataSnapshot,
): Promise<AiNextPlan> {
  const now = new Date();
  if (!hasAiApiKey(config)) {
    return buildLocalNextPlan(data, now);
  }

  const context = buildScheduleContext(data, now);
  const systemPrompt = `你是一个极简高效的个人日程与课程助理。
根据用户当前时间、课表和待办，给出高度凝练、一眼看懂的提醒，杜绝废话和重复。
必须严格返回纯 JSON，不要任何多余解释，格式如下：
{
  "headline": "超简短一句话（30字以内，直接给重点，如：今晚无课 · 准备后天14:00篮球考试）",
  "urgencyNote": "仅当有逾期或24小时内临近截止时写1句极短提醒（18字内），否则留空字符串",
  "steps": [
    {
      "timeLabel": "简短时间标签，如 今晚 / 周三 10:00",
      "title": "具体课程或待办（12字内）",
      "detail": "教室或关键点（12字内，可留空）",
      "kind": "course 或 task 或 suggestion"
    }
  ]
}
注意：steps 最多 3 条，不要重复废话，严格依据真实数据。`;

  const raw = await callOpenAiCompatible(
    config,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: context },
    ],
    0.25,
  );

  const parsed = JSON.parse(extractJsonBlock(raw)) as Partial<AiNextPlan>;
  const fallback = buildLocalNextPlan(data, now);
  const steps: AiPlanStep[] = Array.isArray(parsed.steps)
    ? parsed.steps
        .slice(0, 3)
        .map((s): AiPlanStep => ({
          timeLabel: String(s.timeLabel || '接下来'),
          title: String(s.title || ''),
          detail: s.detail ? String(s.detail) : undefined,
          kind: s.kind === 'course' || s.kind === 'task' ? s.kind : 'suggestion',
        }))
        .filter((s) => s.title)
    : fallback.steps;

  const plan: AiNextPlan = {
    headline: parsed.headline?.trim() || fallback.headline,
    urgencyNote: parsed.urgencyNote?.trim() || undefined,
    steps,
    generatedAt: now.toISOString(),
    source: 'ai',
  };
  saveCachedAiPlan(plan);
  return plan;
}

function extractActionsFromReply(
  rawReply: string,
  data: AppDataSnapshot,
): { cleanContent: string; actions: AiAssistantAction[] } {
  const match = rawReply.match(/<ACTIONS_JSON>\s*([\s\S]*?)\s*<\/ACTIONS_JSON>/i);
  if (!match) {
    return { cleanContent: rawReply.trim(), actions: [] };
  }

  const cleanContent = rawReply.replace(/<ACTIONS_JSON>[\s\S]*?<\/ACTIONS_JSON>/gi, '').trim();
  try {
    const jsonStr = match[1]
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(jsonStr);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const actions = normalizeAiActions(list, data);
    return { cleanContent, actions };
  } catch {
    return { cleanContent, actions: [] };
  }
}

/**
 * 自由向 AI 提问或直接下达指令（调课+自动冲突检查、添加任务、添加考试）
 */
export async function askAiAssistant(
  config: AiConfig,
  data: AppDataSnapshot,
  history: AiChatMessage[],
  question: string,
  options?: AiChatRequestOptions,
): Promise<{ content: string; source: 'ai' | 'local'; actions?: AiAssistantAction[] }> {
  const now = new Date();
  // Deterministic read-only schedule/exam queries answer in 0ms locally without waiting on network.
  if (isInstantLocalScheduleQuery(question)) {
    return { content: answerQuestionLocally(question, data, now), source: 'local' };
  }
  if (!hasAiApiKey(config)) {
    const isActionIntent = needsActionSchemaPrompt(question);
    if (isActionIntent) {
      return {
        content:
          '用对话直接帮你修改任务/考试、调课、改课表、管理列表与外观设置需要调用 AI 模型。请先点右上角 ⚙ 填好 API Key，之后软件里能点的任何操作都可以直接一句话让我帮你搞定！',
        source: 'local',
      };
    }
    return { content: answerQuestionLocally(question, data, now), source: 'local' };
  }

  const context = buildScheduleContext(data, now);
  const recentHistory = history.slice(-6);
  const includeActionSchema = needsActionSchemaPrompt(
    question,
    recentHistory.map((m) => m.content),
  );
  const calendarContext = includeActionSchema ? buildUpcomingCalendarContextForAi(data, now) : '';
  const systemPrompt = includeActionSchema
    ? `你是本「日程清单」软件的全能私人 AI 助手。回答要直接、自然、说人话，先给结论再补充要点。
你可以执行用户在软件里能做的**任何操作**：
- 查看/新建/修改/完成/恢复/删除任意任务或考试（包括改考场地点 location、改日期时间、改限时开放窗口、改备注/标签/星标/重复/所属列表、增删勾选子任务）；
- 单次调课/永久调课/单次停课（带冲突检测）、修改课程任意信息（教室/老师/节次/自定义时间/周次/色标/备注）、删整门课或删单周、批量导入课表；
- 新建/重命名/改色/删除任务列表；
- 修改学期名称、校准开学第 1 周（或直接指定本周是第几周）、修改总周数与每节课作息时间；
- 切换深色/浅色主题、切换手机底栏样式、切换 4 款 3D 应用图标、开关交互音效。

以下是用户此刻**完整真实**的课表、全部未完成任务与考试（含远期考试的 taskId/地点/时间/子任务）、最近已完成任务、列表和作息配置。
⚠️ 动手前必须先仔细核对下方【全部未完成任务与考试完整索引】和【全部课程索引】，严禁漏看已有记录或编造不存在的 ID！

${context}

${calendarContext}

【何时生成可执行动作卡片】
- 纯查询/问答（如“明天有哪些课”“线性代数什么时候考”）：直接用自然中文回答，不要输出 <ACTIONS_JSON>。
- 只要用户要求对日程/考试/课表/列表/作息/设置做任何**新增、修改、完成、删除、切换**，请：
  1. 先用简短自然的中文说明你将执行的改动（若找不到对应任务/课程或有歧义再追问，找到就直接出卡片！）；
  2. 在回复最末尾把合法的 JSON 数组包在 <ACTIONS_JSON>...</ACTIONS_JSON> 中（可一次放多个动作对象，系统支持一键全部执行）。

<ACTIONS_JSON> 支持的全部动作格式（共 10 种）：

1) 修改已有任务或考试 (kind = "update_task") —— **改考场/地点、改时间、改标题/备注/标签/星标/完成状态/移动列表/操作子任务全用它！不要新建重复项！**
{
  "kind": "update_task",
  "taskId": "必须从【全部未完成/已完成任务索引】复制真实 taskId",
  "originalTitle": "原任务标题",
  "patch": {
    "title": "可选新标题",
    "location": "可选新地点或考场，如 毓泰B106（空字符串表示清除）",
    "notes": "可选新备注",
    "startDate": "可选 YYYY-MM-DD 或 null",
    "startTime": "可选 HH:mm 或 null",
    "dueDate": "可选 YYYY-MM-DD 或 null",
    "dueTime": "可选 HH:mm 或 null",
    "tags": ["可选新标签数组"],
    "repeatRule": "可选 none/daily/weekdays/weekly/monthly",
    "isStarred": true,
    "isCompleted": false,
    "listNameHint": "可选目标列表名"
  },
  "addSubtasks": ["可选：要新增的子任务标题"],
  "toggleSubtasks": [{ "subtaskId": "子任务id", "title": "子任务名", "isCompleted": true }],
  "deleteSubtaskIds": ["可选：要删除的子任务id"]
}
（patch 里只填需要修改的字段即可，不改的字段不要放进去！）

2) 删除任务或考试 (kind = "delete_task")：
{
  "kind": "delete_task",
  "taskId": "真实 taskId",
  "taskTitle": "原任务标题"
}

3) 新建任务或考试 (kind = "create_task")：
{
  "kind": "create_task",
  "isExam": false,
  "title": "清晰的任务或考试标题",
  "notes": "补充说明",
  "startDate": "YYYY-MM-DD 或 null（仅跨天/限时开放窗口任务填写）",
  "startTime": "HH:mm 或 null",
  "dueDate": "YYYY-MM-DD 或 null（结合第1周周一 ${data.timetableSettings.semesterStartDate} 精确换算）",
  "dueTime": "HH:mm 或 null",
  "endTime": "HH:mm 或 null（固定场次考试的结束时间）",
  "location": "考场或地点，如 毓泰B106 / 学习通",
  "tags": ["考试 / 作业 / 限时任务 / 课程 或自定义标签"],
  "repeatRule": "none/daily/weekdays/weekly/monthly",
  "isStarred": false,
  "listNameHint": "可选列表名（考试填 考试安排）",
  "subtasks": ["可选子任务"],
  "addReviewDaysBefore": 0
}
（普通任务 addReviewDaysBefore 填 0；新建考试可填 3；区分固定场次与限时开放窗口。）

4) 单次调课 / 永久调课 / 单次停课 (kind = "reschedule_course")：
{
  "kind": "reschedule_course",
  "mode": "single_occurrence 或 permanent 或 cancel_occurrence",
  "courseId": "真实 courseId",
  "courseName": "原课程名",
  "sourceWeek": 16,
  "sourceDate": "YYYY-MM-DD",
  "targetWeek": 17,
  "targetDate": "YYYY-MM-DD",
  "targetDayOfWeek": 4,
  "targetStartPeriod": 1,
  "targetEndPeriod": 2,
  "newLocation": "可选新教室",
  "note": "可选备注"
}
（临时把某天一节课改到另一天用 single_occurrence；整门课永久调时间用 permanent；单次停课用 cancel_occurrence。）

5) 修改已有课程任意信息 (kind = "update_course") —— **改教室、换老师、改课程名、改周次/自定义起止时间/色标/备注！**
{
  "kind": "update_course",
  "courseId": "真实 courseId",
  "originalName": "原课程名",
  "patch": {
    "name": "可选新课名",
    "location": "可选新教室",
    "teacher": "可选新老师",
    "dayOfWeek": 1,
    "startPeriod": 1,
    "endPeriod": 2,
    "startTime": "可选自定义 HH:mm",
    "endTime": "可选自定义 HH:mm",
    "startWeek": 1,
    "endWeek": 16,
    "weekType": "all/odd/even",
    "weeks": [],
    "color": "#1A73E8",
    "notes": "可选新备注"
  }
}

6) 删除课程 (kind = "delete_course")：
{
  "kind": "delete_course",
  "courseId": "真实 courseId",
  "courseName": "原课程名",
  "mode": "delete_all 或 remove_weeks",
  "removeWeeks": [16]
}

7) 新增或批量导入课程到课表 (kind = "batch_import_courses")：
{
  "kind": "batch_import_courses",
  "label": "添加/导入课程标题",
  "replaceAll": false,
  "periods": [],
  "courses": [
    {
      "name": "课程名",
      "teacher": "",
      "location": "",
      "dayOfWeek": 1,
      "startPeriod": 1,
      "endPeriod": 2,
      "startTime": "",
      "endTime": "",
      "startWeek": 1,
      "endWeek": 16,
      "weekType": "all",
      "weeks": [],
      "category": "theory",
      "notes": ""
    }
  ]
}
（加一门或多门固定课表课程请用 batch_import_courses，不要伪装成 create_task！）

8) 管理任务列表 (kind = "manage_list")：
{
  "kind": "manage_list",
  "operation": "create 或 update 或 delete",
  "listId": "update/delete 时填真实 listId",
  "originalName": "原列表名",
  "name": "新建或改名后的列表名",
  "color": "#1A73E8"
}

9) 修改学期与课表作息设置 (kind = "update_timetable_settings")：
{
  "kind": "update_timetable_settings",
  "semesterName": "可选新学期名",
  "currentWeekNumber": 16,
  "semesterStartDate": "可选第1周周一 YYYY-MM-DD",
  "totalWeeks": 20,
  "periods": [{ "period": 1, "start": "08:30", "end": "09:15" }]
}

10) 修改应用外观与偏好 (kind = "update_app_preference")：
{
  "kind": "update_app_preference",
  "theme": "light 或 dark",
  "mobileDockMode": "split（独立）或 google-fab（悬浮）或 unified（一体）",
  "appIcon": "porcelain（02白瓷）或 sapphire（01蓝宝石）或 midnight（03深空钛蓝）或 acrylic（04立体叠层）",
  "uiSoundEnabled": true
}`
    : `你是「日程清单」的私人日程与课表助手。回答简短直接、说人话，先给结论再补充要点，严禁编造不存在的课程或任务。

${context}`;

  const trimmedQ = question.trim();
  const baseHistory =
    recentHistory.length > 0 &&
    recentHistory[recentHistory.length - 1].role === 'user' &&
    recentHistory[recentHistory.length - 1].content.trim() === trimmedQ
      ? recentHistory.slice(0, -1)
      : recentHistory;
  const recent = baseHistory.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const rawContent = await callOpenAiCompatibleStream(
    config,
    [
      { role: 'system', content: systemPrompt },
      ...recent,
      { role: 'user', content: question },
    ],
    0.2,
    includeActionSchema ? 60_000 : 45_000,
    options,
  );

  const { cleanContent, actions } = extractActionsFromReply(rawContent, data);

  // Double-check reschedule conflicts deterministically in code and append note if AI forgot to mention a real conflict
  let finalContent = cleanContent;
  const rescheduleActions = actions.filter(
    (a): a is Extract<AiAssistantAction, { kind: 'reschedule_course' }> =>
      a.kind === 'reschedule_course',
  );
  if (rescheduleActions.length > 0 && !finalContent) {
    finalContent = '我已经整理好调课方案并完成了冲突检查，请确认下方卡片后执行：';
  } else if (actions.length > 0 && !finalContent) {
    finalContent = '已经为你准备好操作卡片，核对信息无误后点一下确认即可添加：';
  }

  for (const act of rescheduleActions) {
    const report = checkRescheduleConflicts(act, data);
    if (report.hasConflict && !/冲突|重叠|撞课|已有/.test(finalContent)) {
      const conflictSummary = [
        ...report.courseConflicts.map((c) => c.detail),
        ...report.taskConflicts.map((t) => t.detail),
      ].join('、');
      finalContent += `\n\n⚠️ **冲突提醒**：系统核查发现目标时段已有 ${conflictSummary}，可在下方卡片直接切换当天其他空闲时段。`;
    }
  }

  return {
    content: finalContent,
    source: 'ai',
    actions: actions.length > 0 ? actions : undefined,
  };
}

/**
 * 在发给 AI 前裁剪教务课表里的无关噪声（教学班组成、学分、选课备注等），
 * 严格保留制表符 \t、Markdown 表格竖线与【结构化课表坐标】，绝不破坏列对齐！
 */
function compactTimetableTextForAi(raw: string): { cleaned: string; slotBlockCount: number } {
  const isStructuredOrTable =
    raw.includes('【结构化课表坐标') ||
    raw.includes('\t') ||
    /^\|.+\|$/m.test(raw);

  let cleaned = raw
    .replace(/【其他与实践课程】[\s\S]*$/g, '')
    .replace(/\r?\n([:：/])/g, '$1')
    .replace(/\/\s*(?:教学班组成|课程学时组成|选课备注|周学时|总学时|学分|考核方式|校区)\s*[:：][^/\n【|]*/g, '')
    .replace(/\/\s*教学班\s*[:：][^/\n【|]*/g, '');

  // Never collapse \t when tabular column alignment exists; only collapse redundant ASCII spaces
  cleaned = isStructuredOrTable
    ? cleaned.replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    : cleaned.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  const parenSlots = cleaned.match(/[（(]\s*\d{1,2}\s*[-~至]\s*\d{1,2}\s*节\s*[）)]/g)?.length || 0;
  const coordSlots = cleaned.match(/^- \[第\d{1,2}(?:-\d{1,2})?节/gm)?.length || 0;
  return {
    cleaned,
    slotBlockCount: Math.max(parenSlots, coordSlots),
  };
}

function buildVisionContentParts(
  leadText: string,
  preparedImages: PreparedVisionImage[],
): Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail: 'high' } }> {
  const parts: Array<
    { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail: 'high' } }
  > = [{ type: 'text', text: leadText }];

  preparedImages.forEach((img, idx) => {
    if (preparedImages.length > 1 || img.label) {
      parts.push({ type: 'text', text: `[图片 ${idx + 1}/${preparedImages.length}] ${img.label}` });
    }
    parts.push({
      type: 'image_url',
      image_url: { url: img.dataUrl, detail: 'high' },
    });
  });
  return parts;
}

function parseAiTimetableJson(raw: string): {
  courses: ParsedCourseDraft[];
  detectedPeriods: PeriodTime[];
  auditNotes?: string[];
} {
  const parsed = JSON.parse(extractJsonBlock(raw)) as {
    periods?: Array<{ period?: number; start?: string; end?: string }>;
    courses?: Partial<ParsedCourseDraft>[];
    auditNotes?: unknown[];
  };
  if (!Array.isArray(parsed.courses)) {
    throw new Error('AI 返回的数据中缺少 courses 列表');
  }

  const explicitPeriods: PeriodTime[] = Array.isArray(parsed.periods)
    ? parsed.periods
        .filter((p) => p && typeof p.start === 'string' && typeof p.end === 'string')
        .map((p, idx) => ({
          period: Number(p.period) || idx + 1,
          start: p.start!.trim(),
          end: p.end!.trim(),
        }))
    : [];

  const rawDrafts: ParsedCourseDraft[] = parsed.courses
    .filter((c) => {
      if (!c || typeof c.name !== 'string' || !c.name.trim()) return false;
      const dow = Number(c.dayOfWeek);
      if (!Number.isFinite(dow) || dow < 1 || dow > 7) return false;
      const sp = Number(c.startPeriod);
      const hasClock =
        typeof c.startTime === 'string' &&
        c.startTime.includes(':') &&
        typeof c.endTime === 'string' &&
        c.endTime.includes(':');
      if ((!Number.isFinite(sp) || sp < 1 || sp > 14) && !hasClock) return false;
      const ep = Number(c.endPeriod) || sp;
      const loc = String(c.location || '').trim();
      if (
        !loc &&
        !hasClock &&
        Math.round(dow) === 1 &&
        Math.round(sp) === 1 &&
        Math.round(ep) === 1 &&
        /课程设计|综合实训|课设|实践/.test(c.name)
      ) {
        return false;
      }
      return true;
    })
    .map((c) => {
      const startPeriod = Math.max(1, Math.min(14, Math.round(Number(c.startPeriod) || 1)));
      const endPeriod = Math.max(startPeriod, Math.min(14, Math.round(Number(c.endPeriod) || startPeriod)));
      const startWeek = Math.max(1, Math.min(25, Math.round(Number(c.startWeek) || 1)));
      const endWeek = Math.max(startWeek, Math.min(25, Math.round(Number(c.endWeek) || 16)));
      return {
        name: String(c.name).trim(),
        teacher: String(c.teacher || '').trim(),
        location: String(c.location || '').trim(),
        dayOfWeek: Math.max(1, Math.min(7, Math.round(Number(c.dayOfWeek)))),
        startPeriod,
        endPeriod,
        startTime: typeof c.startTime === 'string' && c.startTime.includes(':') ? c.startTime.trim() : undefined,
        endTime: typeof c.endTime === 'string' && c.endTime.includes(':') ? c.endTime.trim() : undefined,
        hasExplicitPeriod: explicitPeriods.length > 0 || Boolean(c.startPeriod),
        startWeek,
        endWeek,
        weekType: c.weekType === 'odd' || c.weekType === 'even' ? c.weekType : 'all',
        weeks:
          Array.isArray(c.weeks) && c.weeks.length > 0
            ? c.weeks.map((n) => Number(n)).filter((n) => n >= 1 && n <= 25)
            : undefined,
      };
    });

  const built = buildDynamicPeriodsFromCourses(rawDrafts, explicitPeriods);
  const auditNotes = Array.isArray(parsed.auditNotes)
    ? parsed.auditNotes.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
    : undefined;

  return { ...built, auditNotes };
}

function normalizeCourseKeyName(name: string): string {
  return name.toLowerCase().replace(/[\s()（）【】[\]·\-_★*]/g, '');
}

function dedupeParsedCourseDrafts(drafts: ParsedCourseDraft[]): ParsedCourseDraft[] {
  const map = new Map<string, ParsedCourseDraft>();
  for (const c of drafts) {
    const weeksKey =
      c.weeks && c.weeks.length > 0
        ? [...c.weeks].sort((a, b) => a - b).join(',')
        : `${c.startWeek}-${c.endWeek}:${c.weekType}`;
    const key = [
      normalizeCourseKeyName(c.name),
      c.dayOfWeek,
      c.startPeriod,
      c.endPeriod,
      weeksKey,
      (c.location || '').replace(/\s+/g, '').toLowerCase(),
    ].join('|');
    const prev = map.get(key);
    if (!prev) {
      map.set(key, c);
    } else {
      // Keep the richer entry when overlapping scroll slices detect the same course twice
      map.set(key, {
        ...prev,
        teacher: prev.teacher || c.teacher,
        location: prev.location || c.location,
        startTime: prev.startTime || c.startTime,
        endTime: prev.endTime || c.endTime,
      });
    }
  }
  return Array.from(map.values());
}

function looksLikeVisionFailureReply(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  return /(?:无法读取|无法查看|看不到|不能识别|无法加载|未能成功加载|不支持(?:图片|该)?格式|没有看到图片|cannot\s+(?:view|read|see|load)\s+(?:the\s+)?image)/i.test(
    s,
  );
}

function buildVisionFailureHint(
  modelName: string,
  metas: Array<{ width: number; height: number; byteSize: number } | undefined>,
): string {
  const tips: string[] = [];
  if (isLikelyTextOnlyModel(modelName)) {
    tips.push(
      `当前所选模型「**${modelName}**」大概率是**纯文本模型**（部分中转接口不会直接报 HTTP 400，而是忽略图片导致模型回复“无法读取”）。请点顶部下拉框切换到明确支持识图的多模态模型（如 \`qwen-vl-plus\`、\`gemini-2.5-flash\`、\`gpt-4o-mini\`、\`glm-4v-flash\`）。`,
    );
  } else {
    tips.push(
      `当前模型「**${modelName}**」未能读入图片内容，请确认该接口下的这个模型确实开启了多模态识图能力（如 \`qwen-vl-plus\` / \`gemini-2.5-flash\` / \`gpt-4o-mini\`）。`,
    );
  }

  for (const m of metas) {
    if (!m) continue;
    const warn = detectImageQualityWarning(m.width, m.height, m.byteSize);
    if (warn) {
      tips.push(warn);
      break;
    }
  }

  return `\n\n---\n💡 **排查建议**：\n${tips.map((t, i) => `${i + 1}. ${t}`).join('\n')}`;
}

const VISIBLE_SCHEDULE_RULE =
  '分享海报可能只显示部分课程。忽略昵称、奖品、活动文案、分享按钮和二维码。只提取图中能确认课名、星期和起止节次的课程，不得推测被遮挡、截断或未展示的课。';

/**
 * 使用 AI 高精度分析结构化课表坐标、表格文本或无损原图/高清切片，同时提取课程列表与动态作息时间表
 */
export async function parseTimetableWithAi(
  config: AiConfig,
  input: {
    text?: string;
    structuredText?: string;
    imageDataUrl?: string;
    imageDataUrls?: string[];
    highResTiling?: boolean;
  },
): Promise<{
  courses: ParsedCourseDraft[];
  detectedPeriods: PeriodTime[];
  usedTileCount: number;
  usedStructuredTable: boolean;
  usedScrollBatches?: number;
}> {
  if (!hasAiApiKey(config)) {
    throw new Error('请先在「AI 助手 → 模型与 API 密钥」中填入你的 API 密钥');
  }

  const rawTextSource = input.structuredText?.trim() || input.text?.trim() || '';
  const usedStructuredTable = Boolean(
    input.structuredText?.trim() &&
      (input.structuredText.includes('【结构化课表坐标') || /^\|.+\|$/m.test(input.structuredText)),
  );
  const compacted = rawTextSource
    ? compactTimetableTextForAi(rawTextSource)
    : { cleaned: '', slotBlockCount: 0 };

  const allRawImages = Array.from(
    new Set([
      ...(input.imageDataUrls || []),
      ...(input.imageDataUrl ? [input.imageDataUrl] : []),
    ].filter(Boolean)),
  );
  const { images: preparedImages, tileCount, isScrollChunked } = await prepareVisionImagesForAi(
    allRawImages,
    {
      enableHighResTiling: input.highResTiling ?? true,
    },
  );

  const countHint =
    compacted.slotBlockCount > 0
      ? `\n- 原文中已检测到至少 ${compacted.slotBlockCount} 个独立课程时段块（含同一星期同一节次内前后半学期换课、单双周、不同老师周次），你的 courses 数组必须逐条完整输出，绝不能少于或合并这些时段！`
      : '';

  const tileHint = isScrollChunked
    ? `\n9. 【超长截屏分段识图规则】：用户上传的是纵向超长课表截屏（常见于「分享课表」列表页，每条卡片独立标有课程名、周几、节次、教师、教室与周次），系统已将其无损切分为多张单屏分段图（相邻分段有少量上下重叠）。请逐条完整提取当前分段内的每一门课，重叠卡片不要重复输出！`
    : tileCount > 0
      ? `\n9. 【多图与高清切片对齐规则】：图1是完整原图（用于核对全局星期列与节次行对齐），后续图片是 100% 原始像素的局部高清放大切片（顶部或左侧已拼接原表头）。请结合切片读取清晰的小字（如周次、教室、同格第二门课），但重叠区域的同一门课绝不要重复输出！`
      : allRawImages.length > 1
        ? `\n9. 【多张课表图去重规则】：用户上传了 ${allRawImages.length} 张原图（可能为上下分页或局部放大截图），请合并提取全部课程，并自动去除重叠区域的重复条目。`
        : '';

  const instruction = `你是一个零容错的高校课表高精度结构化提取引擎。你同时擅长解析「7列网格周课表」与「App 分享课表纵向卡片列表」（例如每张卡片写有课程名、周一 1-2节、教师、教室、1-16周）。请严格只返回纯 JSON，不要任何解释文字。
JSON 格式：
{
  "periods": [
    { "period": 1, "start": "08:00", "end": "08:45" }
  ],
  "courses": [
    {
      "name": "课程名称（去掉★*等符号）",
      "teacher": "教师姓名，没有则空字符串",
      "location": "上课教室/地点，没有则空字符串",
      "dayOfWeek": 1,
      "startPeriod": 3,
      "endPeriod": 4,
      "startTime": "",
      "endTime": "",
      "startWeek": 1,
      "endWeek": 8,
      "weekType": "all",
      "weeks": []
    }
  ]
}
${VISIBLE_SCHEDULE_RULE}
核心铁律（务必严格遵守）：
1. 【同格换课与列表多条排课绝对不可合并或丢弃】：同一门课在不同周次/不同星期/不同节次或同一格子内接力换课（前半学期/后半学期/单双周/换老师），每一种都必须拆成独立的 course 对象全部输出，严禁覆盖或省略！${countHint}
2. 【严禁串列与错行】：若提供了【结构化课表坐标】或 Markdown 表格，严格按标注的星期和节次坐标填入 dayOfWeek / startPeriod / endPeriod；若为网格图片，务必向上对齐星期表头、向左对齐节次行；若为纵向卡片列表图片，严格读取每张卡片内标明的「周几 + 节次 + 教师 + 教室 + 周次」；
3. 如果课表里标明了每节课的具体时钟时间（如 08:00-08:45 或 08:30-10:30），务必完整填在 periods 中（24小时制 HH:mm）；若每门课本身还有特殊时间可填 startTime/endTime，否则留空字符串以跟随 periods；
4. dayOfWeek 为 1(周一) 到 7(周日) 的整数；startPeriod/endPeriod 对应 periods 的节次序号（1~14）；
5. weekType 只能是 "all"、"odd"(单周) 或 "even"(双周)；
6. 不连续周次（如 1-6周,8-11周 或 2,4,7,9周）必须在 weeks 里填完整具体周次数组，同时 startWeek 填最小值、endWeek 填最大值；连续周次则 weeks 留空 []；务必仔细辨认数字 6/8/9、教室楼栋字母与门牌号；
7. 同一门课若一周上多次（如周一和周四），拆成多条记录；
8. 【未排具体节次的实践/课设不可编造时间】：课表底部「其他与实践课程」或标注「不排课」的课程设计没有明确星期几和具体节次时，直接忽略不输出到 courses。${tileHint}`;

  // Ultra-tall scrolling screenshot: run in compact batches of 2 slices per request so
  // API gateways never reject oversized payloads and 50+ course JSON never gets truncated!
  if (isScrollChunked && preparedImages.length > 2) {
    const batchSize = 2;
    const allCourses: ParsedCourseDraft[] = [];
    let mergedPeriods: PeriodTime[] = [];
    let batchCount = 0;

    for (let offset = 0; offset < preparedImages.length; offset += batchSize) {
      const batch = preparedImages.slice(offset, offset + batchSize);
      batchCount += 1;
      const batchLead = `这是同一张超长课表截屏的第 ${batchCount}/${Math.ceil(preparedImages.length / batchSize)} 批高清分段（共 ${preparedImages.length} 段）。请把当前分段图中出现的每一条课程全部准确提取为 JSON（不要省略列表里的任何一门课）：`;
      const raw = await callOpenAiCompatible(
        config,
        [
          { role: 'system', content: instruction },
          { role: 'user', content: buildVisionContentParts(batchLead, batch) },
        ],
        0,
        undefined,
        120_000,
      );
      if (looksLikeVisionFailureReply(raw)) {
        throw new Error(
          `模型「${config.model}」无法读取图片（回复：${raw.slice(0, 60)}…）。请切换到支持识图的多模态模型（如 qwen-vl-plus / gemini-2.5-flash / gpt-4o-mini）重试。`,
        );
      }
      try {
        const built = parseAiTimetableJson(raw);
        allCourses.push(...built.courses);
        if (built.detectedPeriods.length > mergedPeriods.length) {
          mergedPeriods = built.detectedPeriods;
        }
      } catch (err) {
        if (batchCount === 1 && allCourses.length === 0) throw err;
      }
    }

    const deduped = dedupeParsedCourseDrafts(allCourses);
    const rebuilt = buildDynamicPeriodsFromCourses(deduped, mergedPeriods);
    return {
      courses: rebuilt.courses,
      detectedPeriods: rebuilt.detectedPeriods,
      usedTileCount: tileCount,
      usedStructuredTable,
      usedScrollBatches: batchCount,
    };
  }

  const userContent =
    preparedImages.length > 0
      ? buildVisionContentParts(
          compacted.cleaned
            ? `附带表格/文字参考：\n${compacted.cleaned.slice(0, 18000)}\n\n请对照下方高清原图逐列/逐条完整提取所有课程与作息时间，注意同格内上下叠放的多门换课全部输出：`
            : '请仔细识别下方高清课表原图中的所有课程（网格课表按周一→周日、第1节→末节扫描；列表课表逐条卡片提取）与上下课时间：',
          preparedImages,
        )
      : `请按「周一→周日」逐列完整解析以下课表及作息时间（严格遵循标注坐标与合并跨度，保留同格内不同周次的全部换课）：\n\n${compacted.cleaned.slice(0, 32000)}`;

  const raw = await callOpenAiCompatible(
    config,
    [
      { role: 'system', content: instruction },
      { role: 'user', content: userContent },
    ],
    0,
    undefined,
    preparedImages.length > 0 ? 120_000 : 90_000,
  );

  if (preparedImages.length > 0 && looksLikeVisionFailureReply(raw)) {
    throw new Error(
      `模型「${config.model}」未能读取图片内容（请切换支持识图的多模态模型如 qwen-vl-plus / gemini-2.5-flash / gpt-4o-mini，或点击「导入原图」上传清晰原文件）。`,
    );
  }

  const built = parseAiTimetableJson(raw);
  return {
    courses: dedupeParsedCourseDrafts(built.courses),
    detectedPeriods: built.detectedPeriods,
    usedTileCount: tileCount,
    usedStructuredTable,
  };
}

/**
 * AI 二次复核查漏引擎：
 * 把初版识别结果 JSON 与原始无损图片（含高清切片）或结构化表格再次交给模型做逐格交叉审计，
 * 专门纠出漏掉的同格换课、星期串列、节次偏移和周次/教室误识。
 */
export async function verifyTimetableWithAi(
  config: AiConfig,
  input: {
    drafts: ParsedCourseDraft[];
    detectedPeriods: PeriodTime[];
    text?: string;
    structuredText?: string;
    imageDataUrl?: string;
    imageDataUrls?: string[];
    highResTiling?: boolean;
  },
): Promise<{
  courses: ParsedCourseDraft[];
  detectedPeriods: PeriodTime[];
  auditNotes: string[];
}> {
  if (!hasAiApiKey(config)) {
    throw new Error('请先在「AI 助手 → 模型与 API 密钥」中填入你的 API 密钥');
  }

  const rawTextSource = input.structuredText?.trim() || input.text?.trim() || '';
  const compacted = rawTextSource ? compactTimetableTextForAi(rawTextSource) : { cleaned: '' };

  const allRawImages = Array.from(
    new Set([
      ...(input.imageDataUrls || []),
      ...(input.imageDataUrl ? [input.imageDataUrl] : []),
    ].filter(Boolean)),
  );
  const { images: preparedImages, isScrollChunked } = await prepareVisionImagesForAi(allRawImages, {
    enableHighResTiling: input.highResTiling ?? true,
  });

  if (isScrollChunked && preparedImages.length > 4) {
    return {
      courses: dedupeParsedCourseDrafts(input.drafts),
      detectedPeriods: input.detectedPeriods,
      auditNotes: ['超长截屏已完成自动分段无损识别与重叠去重，建议对照预览清单微调即可。'],
    };
  }

  const currentPayload = JSON.stringify(
    {
      periods: input.detectedPeriods,
      courses: input.drafts.map((c) => ({
        name: c.name,
        teacher: c.teacher,
        location: c.location,
        dayOfWeek: c.dayOfWeek,
        startPeriod: c.startPeriod,
        endPeriod: c.endPeriod,
        startTime: c.startTime || '',
        endTime: c.endTime || '',
        startWeek: c.startWeek,
        endWeek: c.endWeek,
        weekType: c.weekType,
        weeks: c.weeks || [],
      })),
    },
    null,
    2,
  );

  const systemPrompt = `你是高校课表质量审计专家。下面会给你【原始课表数据/高清原图】和【第一轮已识别的 JSON 结果】。
${VISIBLE_SCHEDULE_RULE}
请你逐列（周一1→周日7）、逐节（1→14）对照原始材料进行严格复核查漏，重点检查 4 类高频错误：
1. 【漏课】：同一格子里上下排了 2~3 门不同周次的课（前后半学期/单双周/分周次换老师），或漏了晚课、周末课；
2. 【串列 / 串行】：某个课程的 dayOfWeek 偏了一天（比如周三写成了周二/周四），或 startPeriod/endPeriod 少算/多算了节次；
3. 【周次与单双周误读】：把 1-8周 看成 1-6周、漏掉单/双周标记、漏掉不连续周次数组 weeks；
4. 【教室/教师 OCR 错字或误合并重复项】：如字母 B/8、O/0 混写，或切片重叠导致的重复课程。

请输出修正后的**完整最终 JSON**（不是只输出差异！），并在 auditNotes 里用简短中文列出你发现并修复的具体问题（若完全准确无误，auditNotes 返回空数组 []）。
严格只返回纯 JSON，不要任何解释文字：
{
  "auditNotes": ["补全周三第3-4节后半学期《xxx》", "修正周五《yyy》周次为1-16周(双)"],
  "periods": [{ "period": 1, "start": "08:00", "end": "08:45" }],
  "courses": [
    {
      "name": "",
      "teacher": "",
      "location": "",
      "dayOfWeek": 1,
      "startPeriod": 1,
      "endPeriod": 2,
      "startTime": "",
      "endTime": "",
      "startWeek": 1,
      "endWeek": 16,
      "weekType": "all",
      "weeks": []
    }
  ]
}`;

  const leadText = `【第一轮识别结果（共 ${input.drafts.length} 条）】\n${currentPayload}\n\n${
    compacted.cleaned
      ? `【原始课表文本/坐标】\n${compacted.cleaned.slice(0, 26000)}\n\n`
      : ''
  }请逐格核对以上结果与原始课表，补全遗漏、修正错位和错字，返回完整最终 JSON：`;

  const userContent =
    preparedImages.length > 0
      ? buildVisionContentParts(leadText, preparedImages)
      : leadText;

  const raw = await callOpenAiCompatible(
    config,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    0,
    undefined,
    120_000,
  );

  const built = parseAiTimetableJson(raw);
  return {
    courses: built.courses,
    detectedPeriods: built.detectedPeriods.length > 0 ? built.detectedPeriods : input.detectedPeriods,
    auditNotes: built.auditNotes || [],
  };
}

/**
 * 使用 AI 自动分析学院/学校考试安排表（PDF/Excel/Word/截图/文本），识别每场考试在第几周、日期、时间与考场
 */
export async function parseExamsWithAi(
  config: AiConfig,
  input: {
    text?: string;
    structuredText?: string;
    structuredCandidates?: ExamDraft[];
    imageDataUrl?: string;
    imageDataUrls?: string[];
    filterKeyword?: string;
    onlyMatchMyCourses?: boolean;
    myCourses: CourseItem[];
    settings: TimetableSettings;
  },
): Promise<{ exams: ExamDraft[]; wasPrefiltered: boolean; usedStructuredWorkbook?: boolean }> {
  if (!hasAiApiKey(config)) {
    throw new Error('请先在「AI 助手 → 模型与 API 密钥」中填入你的 API 密钥');
  }

  const myCourseSummary =
    input.myCourses.length > 0
      ? Array.from(new Set(input.myCourses.map((c) => c.name))).join('、')
      : '暂无已导入课表';

  // Fast-track structured multi-sheet exam workbooks: every candidate already has exact
  // unmerged dates, weekdays, times, venues, and public-course sheet entries, so AI only
  // performs semantic filtering & rescheduled-exam selection without ever losing exam times.
  if (input.structuredCandidates && input.structuredCandidates.length > 0) {
    const candidates = input.structuredCandidates.slice(0, 180);
    const candidateLines = candidates
      .map((e, idx) => {
        const wd = e.dayOfWeek ? WEEKDAY_NAMES_MON[e.dayOfWeek - 1] : '';
        return `[#${idx}] 《${e.courseName}》 | 日期:${e.examDate || '未知'}(第${e.weekNumber || '?'}周 ${wd}) | 时间:${e.startTime || '待定'}${e.endTime ? '-' + e.endTime : ''} | 考场:${e.location || '待定'} | 班级:${e.targetClass} | 来源:${e.sourceSheet || '未知'} | 备注:${e.notes}`;
      })
      .join('\n');

    const rules: string[] = [];
    if (input.filterKeyword?.trim()) {
      rules.push(`- 筛选条件：保留与「${input.filterKeyword.trim()}」相关的全部考试（含公共课统考）。`);
    }
    if (input.onlyMatchMyCourses && input.myCourses.length > 0) {
      rules.push(`- 优先匹配用户课表课程：${myCourseSummary}。`);
    }
    if (rules.length === 0) {
      rules.push('- 未限定筛选条件，请保留全部候选考试。');
    }

    const structInstruction = `你是高校考试安排表精准甄别助手。系统已从多工作表 Excel 中 100% 精准解析出每场考试的日期、周次、具体时间、考场和班级（编号 [#0]..[#N]）。
${rules.join('\n')}
如果同一门课在不同周次重复出现（疑似改期），把两条都放进 includeIndices，但在 selectedIndices 中优先勾选较晚/更新的那场。
严格只返回纯 JSON，不要任何解释文字：
{
  "includeIndices": [0, 1, 2],
  "selectedIndices": [0, 1, 2]
}`;

    const raw = await callOpenAiCompatible(
      config,
      [
        { role: 'system', content: structInstruction },
        { role: 'user', content: `【已精准解析出的候选考试（共 ${candidates.length} 场）】\n${candidateLines}` },
      ],
      0,
      undefined,
      60_000,
    );

    let parsedIndices: { includeIndices?: unknown[]; selectedIndices?: unknown[] } = {};
    try {
      parsedIndices = JSON.parse(extractJsonBlock(raw)) as {
        includeIndices?: unknown[];
        selectedIndices?: unknown[];
      };
    } catch {
      parsedIndices = {};
    }

    const hasExplicitIncludeArray = Array.isArray(parsedIndices.includeIndices);
    const validInclude = hasExplicitIncludeArray
      ? Array.from(
          new Set(
            parsedIndices.includeIndices!
              .map(Number)
              .filter((n) => Number.isInteger(n) && n >= 0 && n < candidates.length),
          ),
        )
      : [];

    const finalIndices = hasExplicitIncludeArray
      ? validInclude
      : candidates.map((_, i) => i);
    const selectedSet = Array.isArray(parsedIndices.selectedIndices)
      ? new Set(
          parsedIndices.selectedIndices
            .map(Number)
            .filter((n) => Number.isInteger(n) && n >= 0 && n < candidates.length),
        )
      : new Set(finalIndices);

    return {
      exams: finalIndices.map((idx) => ({
        ...candidates[idx],
        selected: selectedSet.size > 0 ? selectedSet.has(idx) : true,
      })),
      wasPrefiltered: false,
      usedStructuredWorkbook: true,
    };
  }

  const rawSourceText = input.structuredText?.trim() || input.text?.trim() || '';
  const pre = rawSourceText
    ? prefilterLargeExamText(
        rawSourceText,
        input.filterKeyword || '',
        input.myCourses,
        Boolean(input.onlyMatchMyCourses),
      )
    : { text: '', wasPrefiltered: false };

  const allImages = Array.from(
    new Set([
      ...(input.imageDataUrls || []),
      ...(input.imageDataUrl ? [input.imageDataUrl] : []),
    ].filter(Boolean)),
  );
  const { images: preparedImages } = await prepareVisionImagesForAi(allImages, {
    enableHighResTiling: false,
  });

  const filterRules: string[] = [];
  if (input.filterKeyword?.trim()) {
    filterRules.push(`- 重点筛选条件：只提取与「${input.filterKeyword.trim()}」相关的考试记录。`);
  }
  if (input.onlyMatchMyCourses && input.myCourses.length > 0) {
    filterRules.push(`- 优先只保留与用户当前已修课表课程匹配的考试（用户课表课程：${myCourseSummary}）。`);
  }
  if (filterRules.length === 0) {
    filterRules.push('- 没有限定班级筛选，请把表中出现的所有考试安排全部提取出来。');
  }

  const instruction = `你是一个专业的高校教务考试安排表解析助手。请从用户提供的考试安排表（文本、Excel/PDF 提取内容或截图）中提取考试日程，严格只返回纯 JSON，不要任何解释文字。

已知本学期信息：
- 学期名称：${input.settings.semesterName}
- 第 1 周周一日期：${input.settings.semesterStartDate}（请据此将「第N周 星期X」准确换算为 YYYY-MM-DD，或将具体日期反算出 weekNumber 与 dayOfWeek）
${filterRules.join('\n')}

必须返回的 JSON 格式：
{
  "exams": [
    {
      "courseName": "考试课程名称",
      "weekNumber": 18,
      "dayOfWeek": 2,
      "startDate": null,
      "examDate": "2027-01-05",
      "startTime": "09:00",
      "endTime": "11:00",
      "location": "考场/教室或线上平台，没有则空字符串",
      "targetClass": "适用学院/专业/班级，没有则空字符串",
      "notes": "考试形式（闭卷/开卷/在线考试）、考试时长、题量或补充说明，没有则空字符串"
    }
  ]
}
规则：
- 若为「开放时间 ~ 截止时间」的跨天线上限时考试（例如 开放时间 2027-01-04 00:00:00，截止时间 2027-01-10 23:59:59）：请把开放日期填到 startDate ("2027-01-04")、开放时间填到 startTime ("00:00")、截止日期填到 examDate ("2027-01-10")、截止时间填到 endTime ("23:59")，并把考试时长/题目数量/总分写进 notes；
- 若为固定场次线下/机考：startDate 填 null，examDate 填当天 YYYY-MM-DD，startTime/endTime 填起止时刻；
- weekNumber 为 1~30 的整数（第几周），实在无法推算时返回 null；
- dayOfWeek 为 1(周一)~7(周日) 的整数，无法推算时返回 null；
- startTime / endTime 为 24 小时制 HH:mm（去掉秒数），没有则 null；
- 严格基于提供的内容提取，绝不编造不存在的考试或考场。`;

  const userContent =
    preparedImages.length > 0
      ? buildVisionContentParts(
          pre.text
            ? `补充文本：\n${pre.text}\n\n请结合高清原图完整提取考试安排表：`
            : '请仔细识别下方高清考试安排表原图中的所有考试记录（课程名、第几周、星期、日期、时间、考场、班级）：',
          preparedImages,
        )
      : `以下是考试安排表内容，请解析并提取考试日程：\n\n${pre.text}`;

  const raw = await callOpenAiCompatible(
    config,
    [
      { role: 'system', content: instruction },
      { role: 'user', content: userContent },
    ],
    0,
    undefined,
    preparedImages.length > 0 ? 120_000 : 90_000,
  );

  const parsed = JSON.parse(extractJsonBlock(raw)) as {
    exams?: Array<Partial<ExamDraft>>;
  };

  if (!Array.isArray(parsed.exams)) {
    throw new Error('AI 返回的数据中缺少 exams 列表');
  }

  const resolved = parsed.exams
    .filter((e) => e && typeof e.courseName === 'string' && e.courseName.trim())
    .map((e, idx) => {
      const wkNum = Number(e.weekNumber);
      const dowNum = Number(e.dayOfWeek);
      return resolveExamDateFields(
        {
          courseName: String(e.courseName).trim(),
          weekNumber: Number.isFinite(wkNum) && wkNum >= 1 && wkNum <= 30 ? wkNum : null,
          dayOfWeek: Number.isFinite(dowNum) && dowNum >= 1 && dowNum <= 7 ? dowNum : null,
          startDate: typeof e.startDate === 'string' ? e.startDate.trim() : null,
          examDate: typeof e.examDate === 'string' ? e.examDate.trim() : null,
          startTime: typeof e.startTime === 'string' ? e.startTime.trim() : null,
          endTime: typeof e.endTime === 'string' ? e.endTime.trim() : null,
          location: String(e.location || '').trim(),
          targetClass: String(e.targetClass || '').trim(),
          notes: String(e.notes || '').trim(),
        },
        input.settings,
        idx,
      );
    });

  return { exams: resolved, wasPrefiltered: pre.wasPrefiltered };
}

export interface SmartScheduleAiResult {
  entries: CollegeCourseEntry[];
  summary: string;
  tips: string[];
  mode: 'structured-ai' | 'generic-ai';
}

/**
 * 智能查课表 AI 识别：
 * - 若已上传结构化学院总表/多Sheet实验室矩阵表：基于高精度结构化候选让 AI 按用户自然语言条件精准甄别并生成总结（零周次/教室幻觉）
 * - 若为非标 Excel / PDF / Word / 截图 / 粘贴文本：让 AI 直接按用户输入信息提取全部匹配课程
 */
export async function smartQueryScheduleWithAi(
  config: AiConfig,
  input: {
    userQuery: string;
    extraFilter?: string;
    weekFilter?: number | null;
    sources: ParsedSourceSummary[];
    candidateEntries: CollegeCourseEntry[];
    candidateUnscheduled: UnscheduledCourseHint[];
    pastedText?: string;
  },
): Promise<SmartScheduleAiResult> {
  if (!hasAiApiKey(config)) {
    throw new Error('请先在「AI 助手 → 模型与 API 密钥」中填入你的 API 密钥');
  }

  const userDemand = [
    `用户输入信息：${input.userQuery.trim() || '查看全部排课'}`,
    input.extraFilter?.trim() ? `附加筛选条件：${input.extraFilter.trim()}` : '',
    input.weekFilter ? `限定周次：第 ${input.weekFilter} 周` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const hasStructuredCandidates = input.candidateEntries.length > 0;
  const genericSources = input.sources.filter(
    (s) => s.detectedKind === 'generic-doc' || s.detectedKind === 'image',
  );
  const hasGenericOrImage =
    genericSources.length > 0 || Boolean(input.pastedText?.trim());

  // Path A: High-precision structured candidates (lab matrix / wide academic table)
  if (hasStructuredCandidates && !hasGenericOrImage) {
    const context = formatEntriesForAiContext(
      input.candidateEntries,
      input.candidateUnscheduled,
    );

    const instruction = `你是一个精准的高校课表与实验排课智能助手。
下方提供的是系统已经从学院《实验教学安排表》或《排课总表》中 100% 精确解析出的候选排课明细（每条都有 [#索引]）。
请结合用户的自然语言需求（如班级号、专业方向、教师名、课程名、实验室名、特定周次等），完成两件事：
1. 精准选出真正符合用户条件的排课索引 matchedIndices（如果全部候选都已经符合用户条件，务必全部保留，绝对不要漏掉任何一节理论课、实验课或课程设计！）；
2. 用简洁口语化的中文写一段 summary（60~140字）和 1~3 条 tips（例如：哪几周有实验换教室、哪一周有集中课程设计、总表未排课项目是否已在实验表补全等）。

严格只返回纯 JSON，格式如下：
{
  "matchedIndices": [0, 1, 2],
  "summary": "一句清晰的总结",
  "tips": ["重点提醒1", "重点提醒2"]
}`;

    const raw = await callOpenAiCompatible(
      config,
      [
        { role: 'system', content: instruction },
        { role: 'user', content: `${userDemand}\n\n${context}` },
      ],
      0.1,
    );

    const parsed = JSON.parse(extractJsonBlock(raw)) as {
      matchedIndices?: unknown[];
      summary?: string;
      tips?: unknown[];
    };

    const validIndices = Array.isArray(parsed.matchedIndices)
      ? Array.from(
          new Set(
            parsed.matchedIndices
              .map((n) => Number(n))
              .filter(
                (n) =>
                  Number.isInteger(n) && n >= 0 && n < input.candidateEntries.length,
              ),
          ),
        )
      : [];

    const filteredEntries =
      validIndices.length > 0
        ? validIndices.map((idx) => ({ ...input.candidateEntries[idx], selected: true }))
        : input.candidateEntries.map((e) => ({ ...e, selected: true }));

    return {
      entries: filteredEntries,
      summary:
        typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary.trim()
          : `已为你筛选出 ${filteredEntries.length} 条匹配排课。`,
      tips: Array.isArray(parsed.tips)
        ? parsed.tips.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
        : [],
      mode: 'structured-ai',
    };
  }

  // Path B: Generic Excel / PDF / Word / Image / Pasted text (or hybrid)
  const genericImages = genericSources
    .map((s) => s.imageDataUrl)
    .filter((u): u is string => Boolean(u));
  const { images: preparedGenericImages } = await prepareVisionImagesForAi(genericImages, {
    enableHighResTiling: genericImages.length === 1,
  });
  const combinedGenericText = [
    ...genericSources.map((s) =>
      s.rawText ? `=== 文件：${s.fileName} ===\n${prefilterGenericScheduleText(s.rawText, `${input.userQuery} ${input.extraFilter || ''}`)}` : '',
    ),
    input.pastedText?.trim()
      ? `=== 粘贴文本 ===\n${prefilterGenericScheduleText(input.pastedText, `${input.userQuery} ${input.extraFilter || ''}`)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 28000);

  const instruction = `你是一个专业的高校智能查课表助手。
请根据用户输入的个人信息（如班级、专业方向、教师、课程或实验室），从提供的课表文档/排课表/截图中精准识别所有匹配的课程排课。
严格只返回纯 JSON，不要任何解释文字：
{
  "summary": "60~120字简明总结（共找到几门课、关键机房/周次提醒）",
  "tips": ["重点提醒1", "重点提醒2"],
  "courses": [
    {
      "name": "课程名称",
      "teacher": "教师姓名，无则空字符串",
      "location": "教室/实验室，无则空字符串",
      "dayOfWeek": 1,
      "startPeriod": 1,
      "endPeriod": 2,
      "startWeek": 1,
      "endWeek": 16,
      "weekType": "all",
      "weeks": [],
      "classes": "匹配到的班级信息",
      "category": "theory 或 lab 或 design 或 other",
      "notes": "补充说明（如实验学时/理论学时/批次）"
    }
  ]
}
规则：
1. 只提取符合用户查询条件的课程；如果用户未填任何筛选条件，提取表中全部课程；
2. 同一门课一周上多次、或不同周次换教室/换节次，务必拆成多条记录；
3. dayOfWeek 为 1(周一)~7(周日)，startPeriod/endPeriod 为 1~14；
4. 不连续周次在 weeks 填完整数组，连续周次留空 []；
5. 标注「不排课」或没有具体星期/节次的实践课程/课程设计不要编造 dayOfWeek=1、startPeriod=1，写在 tips 里提醒用户即可；
6. 严格依据提供的内容提取，严禁编造不存在的课程或教室。`;

  const userContent =
    preparedGenericImages.length > 0
      ? buildVisionContentParts(
          `${userDemand}\n\n${combinedGenericText ? `附加文档内容：\n${combinedGenericText}\n\n` : ''}请结合高清原图精准识别匹配的课程安排：`,
          preparedGenericImages,
        )
      : `${userDemand}\n\n以下是课表文档内容，请精准识别匹配的课程安排：\n\n${combinedGenericText}`;

  const raw = await callOpenAiCompatible(
    config,
    [
      { role: 'system', content: instruction },
      { role: 'user', content: userContent },
    ],
    0,
    undefined,
    preparedGenericImages.length > 0 ? 120_000 : 90_000,
  );

  const parsed = JSON.parse(extractJsonBlock(raw)) as {
    summary?: string;
    tips?: unknown[];
    courses?: Array<Partial<CollegeCourseEntry>>;
  };

  const aiCourses: CollegeCourseEntry[] = (Array.isArray(parsed.courses) ? parsed.courses : [])
    .filter((c) => {
      if (!c || typeof c.name !== 'string' || !c.name.trim()) return false;
      const dow = Number(c.dayOfWeek);
      const sp = Number(c.startPeriod);
      if (!Number.isFinite(dow) || dow < 1 || dow > 7) return false;
      if (!Number.isFinite(sp) || sp < 1 || sp > 14) return false;
      const ep = Number(c.endPeriod) || sp;
      const loc = String(c.location || '').trim();
      if (
        !loc &&
        Math.round(dow) === 1 &&
        Math.round(sp) === 1 &&
        Math.round(ep) === 1 &&
        /课程设计|综合实训|课设|实践/.test(c.name)
      ) {
        return false;
      }
      return true;
    })
    .map((c, idx) => {
      const startPeriod = Math.max(1, Math.min(14, Math.round(Number(c.startPeriod))));
      const endPeriod = Math.max(startPeriod, Math.min(14, Math.round(Number(c.endPeriod) || startPeriod)));
      const startWeek = Math.max(1, Math.min(25, Math.round(Number(c.startWeek) || 1)));
      const endWeek = Math.max(startWeek, Math.min(25, Math.round(Number(c.endWeek) || 16)));
      const cat =
        c.category === 'theory' || c.category === 'lab' || c.category === 'design'
          ? c.category
          : /课设|课程设计|实训/.test(String(c.name))
            ? 'design'
            : /实验|机房/.test(`${c.location || ''} ${c.notes || ''}`)
              ? 'lab'
              : 'other';

      return {
        id: `ai-query-${Date.now()}-${idx}`,
        name: String(c.name).trim(),
        teacher: String(c.teacher || '').trim(),
        location: String(c.location || '').trim(),
        dayOfWeek: Math.max(1, Math.min(7, Math.round(Number(c.dayOfWeek)))),
        startPeriod,
        endPeriod,
        startWeek,
        endWeek,
        weekType: c.weekType === 'odd' || c.weekType === 'even' ? c.weekType : 'all',
        weeks:
          Array.isArray(c.weeks) && c.weeks.length > 0
            ? c.weeks.map((n) => Number(n)).filter((n) => n >= 1 && n <= 25)
            : undefined,
        classes: String(c.classes || '').trim(),
        category: cat,
        sourceFile: genericSources[0]?.fileName || '粘贴文本',
        notes: String(c.notes || '').trim(),
        selected: true,
      };
    });

  // Merge with any structured entries if user uploaded both structured & generic files together
  const mergedEntries = [...input.candidateEntries, ...aiCourses];

  return {
    entries: mergedEntries,
    summary:
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : `AI 共识别出 ${mergedEntries.length} 条匹配排课。`,
    tips: Array.isArray(parsed.tips)
      ? parsed.tips.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
      : [],
    mode: 'generic-ai',
  };
}

/**
 * 在智能查课表结果中，向 AI 自由追问关于已查询课表的任何细节
 */
export async function askAboutQueriedScheduleWithAi(
  config: AiConfig,
  input: {
    question: string;
    queryLabel: string;
    entries: CollegeCourseEntry[];
    unscheduled: UnscheduledCourseHint[];
  },
): Promise<string> {
  if (!hasAiApiKey(config)) {
    throw new Error('请先配置 AI API 密钥再进行自由追问');
  }
  const context = formatEntriesForAiContext(input.entries, input.unscheduled);
  const systemPrompt = `你是高校课表智能查询助手。请严格基于下方已提取出的真实排课数据，直接、简明、说人话地回答用户的追问，不要编造未出现的课程、周次或机房。\n\n查询对象：${input.queryLabel || '当前筛选课表'}\n\n${context}`;
  return callOpenAiCompatible(
    config,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: input.question },
    ],
    0.2,
  );
}

/**
 * AI 一键智能课表去重分析：
 * 对每一组同星期同节次同周次重叠的课程，精准判断该保留哪一条、删除哪一条，并给出说人话的理由。
 */
export async function analyzeDuplicateCoursesWithAi(
  config: AiConfig,
  groups: DuplicateCourseGroup[],
): Promise<{ decisions: DedupeDecision[]; overallSummary: string; source: 'ai' | 'local' }> {
  const localFallback = buildLocalDedupeDecisions(groups);
  if (groups.length === 0) {
    return { decisions: [], overallSummary: '当前课表很干净，没有检测到重复或冲突课程。', source: 'local' };
  }
  if (!hasAiApiKey(config)) {
    const rmCount = localFallback.reduce((s, d) => s + d.removeIds.length, 0);
    return {
      decisions: localFallback,
      overallSummary: `本地规则已检测出 ${groups.length} 组重叠课程，推荐清理 ${rmCount} 条重复项（配置 AI 密钥后可由大模型结合上下文语义判断）。`,
      source: 'local',
    };
  }

  const context = formatDuplicateGroupsForAi(groups);
  const instruction = `你是一个细心可靠的高校课表整理专家。用户的课表里因为多次导入（例如先导了最新个人教务课表，又追加导入了学院 6 月旧总表或实验教学安排表），出现了几组「同星期、同节次、同周次重叠」的课程。
请你逐组分析，判断哪些是重复条目应该删除、哪条应该保留！

核心判断原则：
1. 【个人最新课表 vs 学院旧总表】：如果同课名、同周次、同节次，一条是早先导入的个人教务课表（备注里通常没有“来源:sheet1_2 / 教学班0002 / 讲课·必修”），另一条是后追加的学院排课总表（例如教室楼名从“福临”改成了“毓泰”，或一旧一新），**优先保留早先导入的个人教务课表（最新权威教室）**，删除后追加的旧总表重复项！
2. 【信息完整度优先】：如果一条教室为空或模糊，另一条有具体实验室/机房全称（如“天工楼205-软件架构与建模实验室”）和老师名，**保留信息更完整的那条**。
3. 【不同课程慎删】：如果两组课程确实是不同课程名（并非同一门课的别称/带星号版），除非明显是其中一条错误导入，否则优先都保留并在理由里提醒用户人工确认。
4. 每组至少保留 1 条课程，keepIds 与 removeIds 必须覆盖该组内所有课程 id，且不能编造不存在的 id。

严格只返回纯 JSON，不要任何解释文字：
{
  "overallSummary": "一句话总结共发现几组重复、建议删除几条（50字以内）",
  "decisions": [
    {
      "groupId": "原样填该组的 groupId",
      "keepIds": ["保留的课程id"],
      "removeIds": ["建议删除的课程id"],
      "reason": "一句大白话说明为什么保留这条、删掉那条（不超过60字）"
    }
  ]
}`;

  const raw = await callOpenAiCompatible(
    config,
    [
      { role: 'system', content: instruction },
      { role: 'user', content: `请分析以下课表重复/冲突组并给出保留与删除建议：\n\n${context}` },
    ],
    0.1,
  );

  const parsed = JSON.parse(extractJsonBlock(raw)) as {
    overallSummary?: string;
    decisions?: Array<{
      groupId?: string;
      keepIds?: unknown[];
      removeIds?: unknown[];
      reason?: string;
    }>;
  };

  const aiMap = new Map(
    (Array.isArray(parsed.decisions) ? parsed.decisions : [])
      .filter((d) => d && typeof d.groupId === 'string')
      .map((d) => [d.groupId!, d]),
  );

  const finalDecisions: DedupeDecision[] = groups.map((g, idx) => {
    const validIds = new Set(g.courses.map((c) => c.id));
    const fallback = localFallback[idx];
    const hit = aiMap.get(g.groupId);
    if (!hit) return fallback;

    const aiKeep = Array.isArray(hit.keepIds)
      ? hit.keepIds.map(String).filter((id) => validIds.has(id))
      : [];
    const aiRemove = Array.isArray(hit.removeIds)
      ? hit.removeIds.map(String).filter((id) => validIds.has(id) && !aiKeep.includes(id))
      : [];

    // Ensure every course in the group is accounted for, and at least 1 is kept
    const missing = g.courses
      .map((c) => c.id)
      .filter((id) => !aiKeep.includes(id) && !aiRemove.includes(id));
    const keepIds = [...aiKeep, ...missing];
    if (keepIds.length === 0 && aiRemove.length > 0) {
      keepIds.push(aiRemove.shift()!);
    }

    return {
      groupId: g.groupId,
      keepIds,
      removeIds: aiRemove,
      reason:
        typeof hit.reason === 'string' && hit.reason.trim()
          ? hit.reason.trim()
          : fallback.reason,
      source: 'ai',
    };
  });

  const totalRemove = finalDecisions.reduce((s, d) => s + d.removeIds.length, 0);
  return {
    decisions: finalDecisions,
    overallSummary:
      typeof parsed.overallSummary === 'string' && parsed.overallSummary.trim()
        ? parsed.overallSummary.trim()
        : `AI 分析了 ${groups.length} 组重叠课程，建议清理 ${totalRemove} 条重复项。`,
    source: 'ai',
  };
}

export interface ChatFileAttachment {
  id: string;
  fileName: string;
  formatLabel: string;
  detectedRole: 'exam-workbook' | 'schedule-workbook' | 'personal-timetable' | 'generic-doc' | 'image';
  summaryBadge: string;
  doc: ExtractedDocument;
  parsedScheduleSource?: ParsedSourceSummary;
}

export function buildChatFileAttachment(
  fileName: string,
  doc: ExtractedDocument,
): ChatFileAttachment {
  if (doc.kind === 'image' && doc.imageDataUrl) {
    const meta = doc.imageMeta;
    const w = meta?.width || 0;
    const h = meta?.height || 0;
    const sizeText = meta?.byteSize ? formatImageByteSize(meta.byteSize) : '';
    const qualityWarn = meta ? detectImageQualityWarning(w, h, meta.byteSize) : null;
    let summaryBadge = '原图（支持 AI 识图）';
    if (qualityWarn && w > 0 && h > 0) {
      summaryBadge = `⚠ 疑似压缩图 ${w}×${h}${sizeText ? ` · ${sizeText}` : ''}`;
    } else if (w > 0 && h > 0 && isUltraTallImage(w, h)) {
      summaryBadge = `超长原图 ${w}×${h}${sizeText ? ` · ${sizeText}` : ''} · 自动安全分块`;
    } else if (w > 0 && h > 0) {
      summaryBadge = `原图 ${w}×${h}${sizeText ? ` · ${sizeText}` : ''}`;
    } else if (sizeText) {
      summaryBadge = `原图 ${sizeText}`;
    }
    return {
      id: generateId(),
      fileName,
      formatLabel: doc.formatLabel,
      detectedRole: 'image',
      summaryBadge,
      doc,
    };
  }

  if (doc.excelSheets && doc.excelSheets.length > 0) {
    if (isStructuredExamWorkbook(doc.excelSheets)) {
      return {
        id: generateId(),
        fileName,
        formatLabel: doc.formatLabel,
        detectedRole: 'exam-workbook',
        summaryBadge: `多周考试安排表（${doc.excelSheets.length} 个工作表）`,
        doc,
      };
    }

    const parsedSchedule = parseCollegeSourceDocument(fileName, doc);
    if (parsedSchedule.detectedKind === 'lab-matrix' || parsedSchedule.detectedKind === 'wide-academic') {
      return {
        id: generateId(),
        fileName,
        formatLabel: parsedSchedule.formatLabel,
        detectedRole: 'schedule-workbook',
        summaryBadge: `${parsedSchedule.formatLabel} · ${parsedSchedule.parsedEntryCount} 条排课`,
        doc,
        parsedScheduleSource: parsedSchedule,
      };
    }
  }

  const lowerName = fileName.toLowerCase();
  if (doc.formatLabel.includes('教务课表') || /【(节次作息时间|周[一二三四五六日])】/.test(doc.text)) {
    const parsedPdf = parseSectionedTimetableText(doc.text);
    if (parsedPdf.courses.length > 0) {
      return {
        id: generateId(),
        fileName,
        formatLabel: doc.formatLabel,
        detectedRole: 'personal-timetable',
        summaryBadge: `教务课表 PDF · 已识别 ${parsedPdf.courses.length} 条排课`,
        doc,
      };
    }
  }

  if (lowerName.endsWith('.ics') || doc.text.includes('BEGIN:VEVENT')) {
    return {
      id: generateId(),
      fileName,
      formatLabel: doc.formatLabel,
      detectedRole: 'personal-timetable',
      summaryBadge: 'iCalendar 课表 (.ics · 支持一键导入)',
      doc,
    };
  }

  if (doc.html && /(?:星期|周)[一二三四五六日]/.test(doc.text)) {
    const parsedHtml = parseHtmlTimetable(doc.html);
    if (parsedHtml.courses.length > 0) {
      return {
        id: generateId(),
        fileName,
        formatLabel: doc.formatLabel,
        detectedRole: 'personal-timetable',
        summaryBadge: `网页课表 · 已识别 ${parsedHtml.courses.length} 条排课`,
        doc,
      };
    }
  }

  return {
    id: generateId(),
    fileName,
    formatLabel: doc.formatLabel,
    detectedRole: 'generic-doc',
    summaryBadge: `${doc.formatLabel}（${doc.text.length} 字）`,
    doc,
  };
}

function draftsToBatchCourseItems(
  drafts: ParsedCourseDraft[],
  existingCourses: CourseItem[],
  forceReplace: boolean,
): {
  items: AiBatchCourseItem[];
  replaceAll: boolean;
  dupCount: number;
  newCount: number;
} {
  let dupCount = 0;
  const rawItems: AiBatchCourseItem[] = drafts.map((d) => {
    const dup = findExistingDuplicateCourse(d, existingCourses);
    if (dup) dupCount += 1;
    const cat: AiBatchCourseItem['category'] = /课设|课程设计|实训/.test(d.name)
      ? 'design'
      : /实验|机房/.test(`${d.location} ${d.notes || ''}`)
        ? 'lab'
        : 'theory';
    return {
      id: generateId(),
      name: d.name,
      teacher: d.teacher,
      location: d.location,
      dayOfWeek: d.dayOfWeek,
      startPeriod: d.startPeriod,
      endPeriod: d.endPeriod,
      startTime: d.startTime,
      endTime: d.endTime,
      startWeek: d.startWeek,
      endWeek: d.endWeek,
      weekType: d.weekType,
      weeks: d.weeks,
      category: cat,
      notes: d.notes || '',
      duplicateHint: dup ? `课表已有(${dup.location || '同课'})` : undefined,
      selected: !dup,
    };
  });

  const newCount = rawItems.length - dupCount;
  const replaceAll =
    forceReplace || (existingCourses.length > 0 && rawItems.length > 0 && newCount === 0);
  const items = replaceAll ? rawItems.map((it) => ({ ...it, selected: true })) : rawItems;

  return { items, replaceAll, dupCount, newCount };
}

/**
 * AI 助手原生带文件对话：
 * 在聊天窗口直接上传《考试安排表.xlsx》《实验教学安排表.xlsx》、PDF、Word 或截图，
 * 一句话自动智能识别对应班级的考试或排课，并生成聊天内「一键批量导入确认卡」！
 */
export async function askAiAssistantWithAttachments(
  config: AiConfig,
  data: AppDataSnapshot,
  history: AiChatMessage[],
  question: string,
  attachments: ChatFileAttachment[],
  options?: AiChatRequestOptions,
): Promise<{ content: string; source: 'ai' | 'local'; actions?: AiAssistantAction[] }> {
  if (attachments.length === 0) {
    return askAiAssistant(config, data, history, question, options);
  }

  const userTypedQuestion = question.trim();
  const hasExplicitQuestion = userTypedQuestion.length > 0;
  const examAttachments = attachments.filter((a) => a.detectedRole === 'exam-workbook');
  const scheduleAttachments = attachments.filter((a) => a.detectedRole === 'schedule-workbook');
  const isPersonalTimetableAtt = (a: ChatFileAttachment): boolean => {
    if (a.detectedRole === 'personal-timetable') return true;
    if (a.detectedRole !== 'generic-doc') return false;
    const lower = a.fileName.toLowerCase();
    return (
      a.doc.formatLabel.includes('教务课表') ||
      /【(节次作息时间|周[一二三四五六日])】/.test(a.doc.text) ||
      lower.endsWith('.ics') ||
      a.doc.text.includes('BEGIN:VEVENT')
    );
  };
  const personalTimetableAttachments = attachments.filter(isPersonalTimetableAtt);
  const genericOrImage = attachments.filter(
    (a) =>
      (a.detectedRole === 'generic-doc' && !isPersonalTimetableAtt(a)) ||
      a.detectedRole === 'image',
  );

  const q =
    userTypedQuestion ||
    (examAttachments.length > 0 && scheduleAttachments.length === 0
      ? '请帮我识别这份考试安排'
      : scheduleAttachments.length > 0 || personalTimetableAttachments.length > 0
        ? '请帮我识别并导入这份课表'
        : '请帮我智能识别这份文件中的安排');

  const wantsExam =
    examAttachments.length > 0 ||
    (hasExplicitQuestion &&
      /考试|考场|期末|期中|补考|监考|考试周/.test(userTypedQuestion) &&
      scheduleAttachments.length === 0 &&
      personalTimetableAttachments.length === 0);
  const wantsSchedule =
    scheduleAttachments.length > 0 &&
    !(hasExplicitQuestion && /考试|考场|期末|期中/.test(userTypedQuestion) && examAttachments.length > 0);
  const wantsReplace =
    hasExplicitQuestion && /覆盖|替换|重导|重新导入|清空.*导/.test(userTypedQuestion);
  const explicitCourseImportIntent =
    hasExplicitQuestion &&
    !wantsExam &&
    (/(?:导入|添加|录入|同步|覆盖|替换|解析|识别).*(?:课表|排课|全部课|课程)|(?:课表|排课|全部课|课程).*(?:导入|添加|录入|同步|覆盖|替换)/.test(
      userTypedQuestion,
    ) ||
      /^(?:测试[,，、\s]*)?(?:全部课|整学期课|课表)?导入$/i.test(userTypedQuestion));
  const explicitPureQuestion =
    hasExplicitQuestion &&
    !explicitCourseImportIntent &&
    /[？?]|有什么课|哪几节|在哪上|什么教室|几点|哪个老师|几周/.test(userTypedQuestion);

  // =========================================================================
  // Route 1: Structured Multi-Sheet Exam Workbook (e.g. 第8周..第19周 + 课程公共课)
  // =========================================================================
  if (examAttachments.length > 0 && wantsExam) {
    const allSheets = examAttachments.flatMap((a) => a.doc.excelSheets || []);
    const onlyCoursesHint = /只看我课表|匹配我课表|我的课表里的|按我课表|按课表/.test(q);

    // If current prompt didn't repeat the class code, check recent user turns for a remembered class code
    let effectiveFilter = q;
    const directTokens = extractSearchTokens(q);
    if (directTokens.tokens.length === 0 && !onlyCoursesHint) {
      const recentUserText = [...history]
        .reverse()
        .filter((m) => m.role === 'user')
        .slice(0, 6)
        .map((m) => m.content)
        .join(' ');
      const histTokens = extractSearchTokens(recentUserText);
      if (histTokens.classCodes.length > 0) {
        effectiveFilter = histTokens.classCodes[0];
      }
    }

    const parsed = parseStructuredExamWorkbook(allSheets, data.timetableSettings, {
      filterKeyword: effectiveFilter,
      onlyMatchMyCourses: onlyCoursesHint,
      myCourses: data.courses,
    });

    // Guard against unfiltered whole-college dump (e.g. user uploaded 271-exam workbook with empty prompt)
    const effectiveTokens = extractSearchTokens(effectiveFilter);
    if (
      parsed.totalBeforeFilter > 35 &&
      parsed.exams.length > 35 &&
      effectiveTokens.tokens.length === 0 &&
      !onlyCoursesHint
    ) {
      return {
        content: `已读取这份学院考试总表 **${examAttachments[0].fileName}**，共扫描 **${parsed.examSheetsScanned} 个分周考试表**${
          parsed.publicCourseSheetUsed ? ' + 「课程」页公共课统考' : ''
        }，合计 **${parsed.totalBeforeFilter} 条全院考试记录**。\n\n因为表里包含多个年级和班级，直接回复你的**班级号**（例如：` + '`我是软件工程2521804班，帮我把考试都导进去`' + ` 或 ` + '`2421815 大数据`' + `），我立刻帮你把专业课 + 第19周公共课考试精准挑出来一键导入！（文件已保留在下方，不用重新上传）`,
        source: 'local',
      };
    }

    if (parsed.exams.length === 0) {
      return {
        content: `我已扫描了 **${parsed.examSheetsScanned} 个考试工作表**（共解析出 ${parsed.totalBeforeFilter} 条全院考试记录），但按「${q}」没有匹配到考试。\n\n你可以直接告诉我你的**班级号**（例如：` + '`2521804`' + ` 或 ` + '`2421804 大数据`' + `），我立刻帮你把所有专业课和公共课考试精准挑出来并导入！`,
        source: 'local',
      };
    }

    const toBatchItems = (
      exams: ExamDraft[],
      selectedIdxSet?: Set<number>,
    ): AiBatchExamItem[] =>
      exams.map((e, idx) => ({
        id: e.id,
        courseName: e.courseName,
        weekNumber: e.weekNumber,
        dayOfWeek: e.dayOfWeek,
        examDate: e.examDate,
        startTime: e.startTime,
        endTime: e.endTime,
        location: e.location,
        targetClass: e.targetClass,
        notes: e.notes,
        sourceSheet: e.sourceSheet,
        selected: selectedIdxSet ? selectedIdxSet.has(idx) : true,
      }));

    // If no AI key configured, return accurate structured local result immediately
    if (!hasAiApiKey(config)) {
      const items = toBatchItems(parsed.exams);
      const label = `从 ${examAttachments[0].fileName} 识别到 ${items.length} 场考试`;
      return {
        content: `已从 **${examAttachments[0].fileName}**（扫描 ${parsed.examSheetsScanned} 个分周考试表${
          parsed.publicCourseSheetUsed ? ' + 课程页公共课' : ''
        }）为你精准找出 **${items.length} 场考试**。\n\n请核对下方清单，点 **「一键导入考试」** 即可全部写入「考试安排」和月历（配置 AI 密钥后还会帮你自动识别重复改期场次并做智能解读）：`,
        source: 'local',
        actions: [
          {
            id: generateId(),
            kind: 'batch_import_exams',
            label,
            exams: items,
            addReviewDaysBefore: 3,
            starExams: true,
            status: 'pending',
          },
        ],
      };
    }

    // With AI key: feed exact parsed candidates to AI for semantic filtering, duplicate/rescheduled-exam detection & friendly reply
    const candidateLines = parsed.exams
      .slice(0, 80)
      .map((e, idx) => {
        const wd = e.dayOfWeek ? WEEKDAY_NAMES_MON[e.dayOfWeek - 1] : '';
        return `[#${idx}] 《${e.courseName}》 | 日期:${e.examDate || '未知'}(第${e.weekNumber || '?'}周 ${wd}) | 时间:${e.startTime || '待定'}${e.endTime ? '-' + e.endTime : ''} | 考场:${e.location || '待定'} | 班级:${e.targetClass} | 来源:${e.sourceSheet || '未知'} | 备注:${e.notes}`;
      })
      .join('\n');

    const myCoursesBrief =
      data.courses.length > 0
        ? Array.from(new Set(data.courses.map((c) => c.name))).join('、')
        : '暂无';

    const instruction = `你是用户的私人课表与考试小助手。系统已经从用户上传的学院多工作表《考试安排总表》Excel 中 100% 精准提取出候选考试记录（已处理合并单元格、粘连班级号、区间缩写和公共课统考时间）。
请结合用户的话和以下候选考试记录，完成：
1. 用自然、简洁、说人话的中文回复用户：列出关键考试概览，如果发现**同一门课在不同周次表里重复出现**（例如《经济学基础》同时出现在第8周表和第16周表，往往后面周次是改期后的正式考试），务必明确提醒用户！同时顺带提一句是否有从「课程」表补出的第19周公共课考试；
2. 决定是否需要提供「一键批量导入」卡片（如果用户只是问单一问题如“谁监考”则 shouldOfferImport 填 false；如果是查找自己班级的考试或明确要导入则填 true）；
3. 返回默认勾选的索引 selectedIndices（如果同一门课出现早晚两场疑似改期，默认勾选较晚/更新的那场，但把全部相关候选索引都放在 includeIndices 里让用户可以自由手动勾选！）。

严格只返回纯 JSON：
{
  "reply": "给用户的自然中文回复（可适当用 **加粗** 突出重点）",
  "shouldOfferImport": true,
  "includeIndices": [0, 1, 2],
  "selectedIndices": [1, 2]
}`;

    try {
      const raw = await callOpenAiCompatible(
        config,
        [
          { role: 'system', content: instruction },
          {
            role: 'user',
            content: `用户说：${q}\n用户当前课表课程：${myCoursesBrief}\n\n【已精准解析出的候选考试（共 ${parsed.exams.length} 场）】\n${candidateLines}`,
          },
        ],
        0.15,
      );

      const aiJson = JSON.parse(extractJsonBlock(raw)) as {
        reply?: string;
        shouldOfferImport?: boolean;
        includeIndices?: unknown[];
        selectedIndices?: unknown[];
      };

      const validInclude = Array.isArray(aiJson.includeIndices)
        ? Array.from(
            new Set(
              aiJson.includeIndices
                .map(Number)
                .filter((n) => Number.isInteger(n) && n >= 0 && n < parsed.exams.length),
            ),
          )
        : parsed.exams.map((_, i) => i);

      const finalIndices = validInclude.length > 0 ? validInclude : parsed.exams.map((_, i) => i);
      const selectedSet = Array.isArray(aiJson.selectedIndices)
        ? new Set(
            aiJson.selectedIndices
              .map(Number)
              .filter((n) => Number.isInteger(n) && n >= 0 && n < parsed.exams.length),
          )
        : new Set(finalIndices);

      const finalItems: AiBatchExamItem[] = finalIndices.map((origIdx) => {
        const e = parsed.exams[origIdx];
        return {
          id: e.id,
          courseName: e.courseName,
          weekNumber: e.weekNumber,
          dayOfWeek: e.dayOfWeek,
          examDate: e.examDate,
          startTime: e.startTime,
          endTime: e.endTime,
          location: e.location,
          targetClass: e.targetClass,
          notes: e.notes,
          sourceSheet: e.sourceSheet,
          selected: selectedSet.has(origIdx),
        };
      });

      const offerImport = aiJson.shouldOfferImport !== false && finalItems.length > 0;

      return {
        content:
          typeof aiJson.reply === 'string' && aiJson.reply.trim()
            ? aiJson.reply.trim()
            : `已为你智能识别出 **${finalItems.length} 场考试**，确认下方卡片即可一键导入到「考试安排」和月历。`,
        source: 'ai',
        actions: offerImport
          ? [
              {
                id: generateId(),
                kind: 'batch_import_exams',
                label: `AI 识别考试（共 ${finalItems.length} 场）`,
                exams: finalItems,
                addReviewDaysBefore: 3,
                starExams: true,
                status: 'pending',
              },
            ]
          : undefined,
      };
    } catch {
      const items = toBatchItems(parsed.exams);
      return {
        content: `已为你从 **${examAttachments[0].fileName}** 精准提取出 **${items.length} 场考试**（AI 摘要暂时不可用，已直接使用本地高精度结果），核对下方卡片即可一键导入：`,
        source: 'local',
        actions: [
          {
            id: generateId(),
            kind: 'batch_import_exams',
            label: `识别到 ${items.length} 场考试`,
            exams: items,
            addReviewDaysBefore: 3,
            starExams: true,
            status: 'pending',
          },
        ],
      };
    }
  }

  // =========================================================================
  // Route 2: Structured College / Lab Schedule Workbook
  // =========================================================================
  if (scheduleAttachments.length > 0 && wantsSchedule) {
    const sources = scheduleAttachments
      .map((a) => a.parsedScheduleSource)
      .filter((s): s is ParsedSourceSummary => Boolean(s));

    let effectiveSchedQuery = q;
    const directSchedTokens = extractSearchTokens(q);
    if (directSchedTokens.tokens.length === 0) {
      const recentUserText = [...history]
        .reverse()
        .filter((m) => m.role === 'user')
        .slice(0, 6)
        .map((m) => m.content)
        .join(' ');
      const histTokens = extractSearchTokens(recentUserText);
      if (histTokens.classCodes.length > 0) {
        effectiveSchedQuery = histTokens.classCodes[0];
      }
    }

    const localRes = queryStructuredCollegeSources(sources, { queryText: effectiveSchedQuery });
    const totalSched = sources.reduce((acc, s) => acc + s.parsedEntryCount, 0);

    if (
      totalSched > 50 &&
      localRes.entries.length > 50 &&
      localRes.tokensUsed.length === 0
    ) {
      return {
        content: `已解析上传的排课总表（共 **${totalSched} 条全院排课**）。因为包含多个班级和方向，直接回复你的**班级号**（如 ` + '`我是软件工程2521804班`' + `），我立刻帮你把所有理论课 + 实验机房课精准挑出来一键导入！（文件已保留在下方）`,
        source: 'local',
      };
    }

    if (localRes.entries.length === 0) {
      return {
        content: `已解析上传的排课表，但按「${q}」暂未匹配到课程。你可以直接告诉我你的**班级号**（如 ` + '`2521804`' + `）或老师/实验室名称。`,
        source: 'local',
      };
    }

    let finalEntries = localRes.entries;
    let replyText = `已从上传的排课表中为你精准找出 **${finalEntries.length} 条排课**（已自动核对你现有课表，已有的课程默认取消勾选防重），点下方即可一键追加导入：`;
    let usedSource: 'ai' | 'local' = 'local';

    if (hasAiApiKey(config)) {
      try {
        const aiRes = await smartQueryScheduleWithAi(config, {
          userQuery: q,
          sources,
          candidateEntries: localRes.entries,
          candidateUnscheduled: localRes.unscheduledHints,
        });
        finalEntries = aiRes.entries;
        replyText =
          aiRes.summary +
          (aiRes.tips.length > 0 ? `\n\n${aiRes.tips.map((t) => `- ${t}`).join('\n')}` : '');
        usedSource = 'ai';
      } catch {
        // keep exact local result
      }
    }

    const rawBatchCourses: AiBatchCourseItem[] = finalEntries.map((e) => {
      const dup = findExistingDuplicateCourse(e, data.courses);
      return {
        id: e.id,
        name: e.name,
        teacher: e.teacher,
        location: e.location,
        dayOfWeek: e.dayOfWeek,
        startPeriod: e.startPeriod,
        endPeriod: e.endPeriod,
        startTime: e.startTime,
        endTime: e.endTime,
        startWeek: e.startWeek,
        endWeek: e.endWeek,
        weekType: e.weekType,
        weeks: e.weeks,
        category: e.category,
        notes: e.notes,
        duplicateHint: dup ? `课表已有(${dup.location || '同课'})` : undefined,
        sourceSheet: e.sourceSheet,
        selected: !dup,
      };
    });

    const allDup =
      rawBatchCourses.length > 0 && rawBatchCourses.every((c) => Boolean(c.duplicateHint));
    const finalReplace = wantsReplace || (data.courses.length > 0 && allDup);
    const batchCourses = finalReplace
      ? rawBatchCourses.map((c) => ({ ...c, selected: true }))
      : rawBatchCourses;

    return {
      content: replyText,
      source: usedSource,
      actions: [
        {
          id: generateId(),
          kind: 'batch_import_courses',
          label: `识别到 ${batchCourses.length} 条排课`,
          courses: batchCourses,
          replaceAll: finalReplace,
          status: 'pending',
        },
      ],
    };
  }

  // =========================================================================
  // Route 2B: Personal Timetable Document (教务 PDF / ICS / HTML / CSV / Word / 通用课表文件)
  // =========================================================================
  const nonImageGenericDocs = genericOrImage.filter((a) => !a.doc.imageDataUrl);
  const personalImportDocs =
    personalTimetableAttachments.length > 0 && !wantsExam && !explicitPureQuestion
      ? [...personalTimetableAttachments, ...nonImageGenericDocs]
      : explicitCourseImportIntent && nonImageGenericDocs.length > 0
        ? nonImageGenericDocs
        : [];

  if (personalImportDocs.length > 0) {
    let parsedDrafts: ParsedCourseDraft[] = [];
    let detectedPeriods: PeriodTime[] = [];
    let usedSource: 'ai' | 'local' = 'local';

    for (const att of personalImportDocs) {
      const res = autoParseTimetable(
        att.doc.html || att.doc.text,
        att.fileName,
        data.timetableSettings,
      );
      if (res.courses.length > 0) {
        parsedDrafts.push(...res.courses);
        if (detectedPeriods.length === 0 && res.detectedPeriods.length > 0) {
          detectedPeriods = res.detectedPeriods;
        }
      }
    }

    if (parsedDrafts.length === 0 && hasAiApiKey(config)) {
      const combinedStructured = personalImportDocs
        .map((a) => `=== 文件：${a.fileName} ===\n${a.doc.aiStructuredText || a.doc.text}`)
        .join('\n\n');
      try {
        const aiRes = await parseTimetableWithAi(config, {
          structuredText: combinedStructured.slice(0, 32000),
        });
        parsedDrafts = aiRes.courses;
        detectedPeriods = aiRes.detectedPeriods;
        usedSource = 'ai';
      } catch {
        // fall through to empty handling
      }
    }

    if (parsedDrafts.length === 0) {
      return {
        content: hasAiApiKey(config)
          ? `已读取 **${personalImportDocs[0].fileName}**，但未能从中识别出有效排课，请确认文件内容清晰完整或试试「课表 → 导入课表」。`
          : `已读取 **${personalImportDocs[0].fileName}**，本地规则暂未识别到标准课表格式。配置 AI 密钥后再发给我，即可用 AI 自动解析任意版式课表。`,
        source: usedSource,
      };
    }

    // Optional subset filter if user explicitly asks e.g. "只导入周三的课" / "不要体育课"
    const asksSubsetFilter =
      hasExplicitQuestion &&
      /(?:只|仅|不要|除了|排除)/.test(userTypedQuestion) &&
      !/全部|整学期|所有/.test(userTypedQuestion);

    if (asksSubsetFilter && hasAiApiKey(config)) {
      const candidateLines = parsedDrafts
        .map((c, idx) => {
          const wd = WEEKDAY_NAMES_MON[(c.dayOfWeek - 1) % 7];
          const wLabel =
            c.weeks && c.weeks.length > 0
              ? `${c.weeks.join(',')}周`
              : `${c.startWeek}-${c.endWeek}周${c.weekType === 'odd' ? '(单)' : c.weekType === 'even' ? '(双)' : ''}`;
          return `[#${idx}] 《${c.name}》 | ${wd} 第${c.startPeriod}-${c.endPeriod}节 | ${wLabel} | 教室:${c.location || '未填'} | 老师:${c.teacher || '未填'}`;
        })
        .join('\n');
      try {
        const rawFilter = await callOpenAiCompatible(
          config,
          [
            {
              role: 'system',
              content:
                '根据用户筛选要求，从已精准解析出的课表候选条目中选出符合条件的索引数组。严格只返回纯 JSON：{"matchedIndices":[0,1]}',
            },
            {
              role: 'user',
              content: `用户要求：${userTypedQuestion}\n\n候选排课：\n${candidateLines}`,
            },
          ],
          0.1,
        );
        const parsedFilter = JSON.parse(extractJsonBlock(rawFilter)) as {
          matchedIndices?: unknown[];
        };
        if (Array.isArray(parsedFilter.matchedIndices)) {
          const picked = Array.from(
            new Set(
              parsedFilter.matchedIndices
                .map(Number)
                .filter((n) => Number.isInteger(n) && n >= 0 && n < parsedDrafts.length),
            ),
          );
          if (picked.length > 0) {
            parsedDrafts = picked.map((i) => parsedDrafts[i]);
            usedSource = 'ai';
          }
        }
      } catch {
        // fallback to full parsedDrafts
      }
    }

    const { items, replaceAll, dupCount, newCount } = draftsToBatchCourseItems(
      parsedDrafts,
      data.courses,
      wantsReplace,
    );
    const uniqueCourseNames = new Set(items.map((c) => c.name)).size;
    const periodNote =
      detectedPeriods.length > 0
        ? `，并同步识别出学校作息时间（共 **${detectedPeriods.length} 节**，第 1 节 ${detectedPeriods[0].start}-${detectedPeriods[0].end}）`
        : '';

    let dupNote = '';
    if (data.courses.length > 0) {
      if (newCount === 0) {
        dupNote = '\n\n检测到这些课程均已在当前课表中，已为你默认勾选 **「替换现有课表」** 方便覆盖重导（取消勾选可改为追加）。';
      } else if (dupCount > 0 && !replaceAll) {
        dupNote = `\n\n已自动对比现有课表：**${newCount} 条新排课**默认勾选，${dupCount} 条已有课程默认取消勾选以防重（如需整学期覆盖可勾选下方「替换现有课表」）。`;
      }
    }

    const fileLabel = personalImportDocs.map((a) => a.fileName).join('、');
    return {
      content: `已从 **${fileLabel}** 精准解析出 **${items.length} 条排课**（涵盖 ${uniqueCourseNames} 门课程）${periodNote}。${dupNote}\n\n核对下方清单后，点一下 **「${replaceAll ? '覆盖导入' : '一键导入'}」** 即可全部写入课表：`,
      source: usedSource,
      actions: [
        {
          id: generateId(),
          kind: 'batch_import_courses',
          label: `整学期课表（共 ${items.length} 条排课）`,
          courses: items,
          detectedPeriods: detectedPeriods.length > 0 ? detectedPeriods : undefined,
          replaceAll,
          status: 'pending',
        },
      ],
    };
  }

  // =========================================================================
  // Route 3: Multimodal Photo / Screenshot Recognition (Online Open-Window Exams, Notices, Tasks)
  // =========================================================================
  if (!hasAiApiKey(config)) {
    return {
      content:
        '已读取你上传的文件/图片，智能识别图片和文档需要调用 AI 模型。请先点右上角 ⚙ 填好支持识图的 API Key（如通义千问 `qwen-vl-plus`、智谱 `glm-4v-flash`、Gemini 或 OpenAI），再发给我即可自动提取并生成一键添加卡片！',
      source: 'local',
    };
  }

  const imageAtts = genericOrImage.filter((a) => Boolean(a.doc.imageDataUrl || a.doc.imageDataUrls?.length)).slice(0, 6);
  const allChatImageUrls = imageAtts.flatMap((a) =>
    a.doc.imageDataUrls && a.doc.imageDataUrls.length > 0
      ? a.doc.imageDataUrls
      : a.doc.imageDataUrl
        ? [a.doc.imageDataUrl]
        : [],
  );
  const combinedText = [...personalTimetableAttachments, ...genericOrImage]
    .map((a) => {
      const body = a.doc.aiStructuredText || a.doc.text;
      return body ? `=== 文件：${a.fileName} ===\n${body}` : '';
    })
    .filter(Boolean)
    .join('\n\n');

  if (allChatImageUrls.length > 0) {
    const rawImageMetas = imageAtts.map((a) => a.doc.imageMeta);
    const hasUltraTallScroll = rawImageMetas.some(
      (m) => Boolean(m && isUltraTallImage(m.width, m.height)),
    );

    // If user enabled智谱 GLM-OCR, run layout_parsing first so EVEN pure-text models (like DeepSeek)
    // can accurately parse screenshots, ultra-tall lists, and scanned PDFs without vision errors!
    if (hasGlmOcrReady(config)) {
      try {
        const { parseBatchWithGlmOcr } = await import('./glmOcrService');
        const ocrRes = await parseBatchWithGlmOcr(config, allChatImageUrls);
        if (ocrRes.aiStructuredText.trim()) {
          if (wantsExam) {
            const examRes = await parseExamsWithAi(config, {
              text: ocrRes.plainText,
              structuredText: ocrRes.aiStructuredText,
              filterKeyword: q,
              onlyMatchMyCourses: /匹配我课表|我的课表/.test(q),
              myCourses: data.courses,
              settings: data.timetableSettings,
            });
            if (examRes.exams.length > 0) {
              const items: AiBatchExamItem[] = examRes.exams.map((e) => ({
                id: e.id,
                courseName: e.courseName,
                weekNumber: e.weekNumber,
                dayOfWeek: e.dayOfWeek,
                startDate: e.startDate ?? null,
                examDate: e.examDate,
                startTime: e.startTime,
                endTime: e.endTime,
                location: e.location,
                targetClass: e.targetClass,
                notes: e.notes,
                sourceSheet: e.sourceSheet,
                selected: true,
              }));
              return {
                content: `已通过 **GLM-OCR** 精准还原表格，并由 **${config.model}** 提取出 **${items.length} 场考试**，核对下方卡片即可一键导入：`,
                source: 'ai',
                actions: [
                  {
                    id: generateId(),
                    kind: 'batch_import_exams',
                    label: `GLM-OCR + AI 考试（共 ${items.length} 场）`,
                    exams: items,
                    addReviewDaysBefore: 3,
                    starExams: true,
                    status: 'pending',
                  },
                ],
              };
            }
          }

          if (
            explicitCourseImportIntent ||
            hasUltraTallScroll ||
            (hasExplicitQuestion && /课表|课程表|排课|全部课/.test(userTypedQuestion))
          ) {
            const ttRes = await parseTimetableWithAi(config, {
              text: ocrRes.plainText,
              structuredText: ocrRes.aiStructuredText,
            });
            if (ttRes.courses.length > 0) {
              const { items, replaceAll } = draftsToBatchCourseItems(ttRes.courses, data.courses, wantsReplace);
              return {
                content: `已通过 **GLM-OCR** 精准还原版面与表格，并由 **${config.model}** 提取出 **${items.length} 条排课**，核对下方卡片即可一键导入课表：`,
                source: 'ai',
                actions: [
                  {
                    id: generateId(),
                    kind: 'batch_import_courses',
                    label: `GLM-OCR 课表（共 ${items.length} 条排课）`,
                    courses: items,
                    detectedPeriods: ttRes.detectedPeriods.length > 0 ? ttRes.detectedPeriods : undefined,
                    replaceAll,
                    status: 'pending',
                  },
                ],
              };
            }
          }

          // General chat Q&A / task extraction using GLM-OCR restored Markdown/table text
          const ocrPrompt = `${userTypedQuestion || '请根据下方 GLM-OCR 精准还原的图片/文档内容，提取里面的考试、限时任务或课表，并生成一键导入卡片。'}\n\n【GLM-OCR 高精度还原内容】\n${ocrRes.aiStructuredText.slice(0, 28000)}`;
          const res = await askAiAssistant(config, data, history, ocrPrompt);
          return {
            ...res,
            content: `${res.content}\n\n（已由智谱 GLM-OCR 精准还原图片版面与表格）`,
          };
        }
      } catch {
        // Fall through to native vision path cleanly if GLM-OCR fails
      }
    }

    // Direct timetable screenshot import when user asks to import timetable OR uploads an ultra-tall schedule scroll screenshot without exam intent
    if (
      explicitCourseImportIntent ||
      (hasExplicitQuestion &&
        /课表|课程表|排课|全部课/.test(userTypedQuestion) &&
        !/考试|考场|期末|期中/.test(userTypedQuestion)) ||
      (hasUltraTallScroll && !wantsExam)
    ) {
      const res = await parseTimetableWithAi(config, {
        text: combinedText ? combinedText.slice(0, 18000) : undefined,
        imageDataUrls: allChatImageUrls,
        highResTiling: true,
      });
      if (res.courses.length > 0) {
        const { items, replaceAll } = draftsToBatchCourseItems(res.courses, data.courses, wantsReplace);
        const periodNote =
          res.detectedPeriods.length > 0
            ? `，并识别出作息时间表（共 ${res.detectedPeriods.length} 节）`
            : '';
        const tileNote = res.usedScrollBatches
          ? `（已将超长原图无损拆分为 ${res.usedTileCount} 段并分 ${res.usedScrollBatches} 批接力识别）`
          : res.usedTileCount > 0
            ? `（已启用原图 + ${res.usedTileCount} 张高清切片增强）`
            : '';
        return {
          content: `AI 高清识图共提取出 **${items.length} 条排课**${periodNote}${tileNote}，核对下方卡片后点一下即可批量导入课表：`,
          source: 'ai',
          actions: [
            {
              id: generateId(),
              kind: 'batch_import_courses',
              label: `识图课表（共 ${items.length} 条排课）`,
              courses: items,
              detectedPeriods: res.detectedPeriods.length > 0 ? res.detectedPeriods : undefined,
              replaceAll,
              status: 'pending',
            },
          ],
        };
      }
      if (!hasUltraTallScroll) {
        return {
          content:
            '未能从图片中识别出课程排课，请确认图片清晰完整且所选模型支持识图后重试。' +
            buildVisionFailureHint(config.model, rawImageMetas),
          source: 'ai',
        };
      }
    }

    const todayYmd = formatDateYMD(new Date());
    const visionSystemPrompt = `你是用户的私人日程、课表与考试识图助手。用户上传了截图或照片（可能是在线考试页面如学习通/雨课堂/智慧树/职熵、作业截止通知、教务考试安排表、每周课程表截图、微信群通知等）。
当前日期：${todayYmd}，本学期第 1 周周一：${data.timetableSettings.semesterStartDate}。

请你仔细读取图片中的全部关键文字，完成两件事：
1. 用自然、极简的中文列出你从图中识别到的核心信息（如果是考试/任务列出标题、开放与截止时间、时长/地点；如果是课程表列出共识别到几门课与关键信息），不要说废话；
2. 根据图片内容，在回复最末尾附上严格合法的 JSON 数组包裹在 <ACTIONS_JSON>...</ACTIONS_JSON> 标签中，让用户可以一键导入！

<ACTIONS_JSON> 支持两种动作格式：
A) 考试 / 限时开放作业 / 待办通知 -> kind = "create_task"（图中有多项时可放多个对象）：
{
  "kind": "create_task",
  "isExam": true,
  "title": "清晰完整的考试或任务名称（例如：职熵——大学生职业素质与能力提升教程考试）",
  "notes": "把图中的关键补充信息浓缩成一行（如：在线考试 · 考试时长 90 分钟 · 60 题 / 总分 100）",
  "startDate": "YYYY-MM-DD 或 null（重要：只要图里出现『开放时间/开始时间』与『截止时间/结束时间』组成的开放区间，如 2027-01-04 00:00:00 ~ 2027-01-10 23:59:59，务必填开始日期 YYYY-MM-DD！）",
  "startTime": "HH:mm 或 null（去掉秒数，如 00:00:00 写成 00:00）",
  "dueDate": "YYYY-MM-DD 或 null（截止日期或固定考试日期；若图里只有月日如 12月30日，请结合当前日期 ${todayYmd} 补全年份）",
  "dueTime": "HH:mm 或 null（去掉秒数，如 23:59:59 写成 23:59；若为固定场次考试如 14:00-15:40，这里填 14:00）",
  "endTime": "HH:mm 或 null（仅固定单日场次考试填结束时刻如 15:40；若是跨天/限时开放窗口，截止时刻已填在 dueDate/dueTime，这里填 null）",
  "location": "线下考场或线上平台名称（如 在线考试 / 学习通 / 毓泰B106），没有则空字符串",
  "tags": ["优先选 考试 / 作业 / 限时任务 / 课程，例如在线限时考填 [\"考试\",\"限时任务\"]"],
  "repeatRule": "none",
  "isStarred": true,
  "listNameHint": "考试类填 考试安排，其他填空字符串",
  "addReviewDaysBefore": 3
}

B) 每周课程表截图 -> kind = "batch_import_courses"（务必使用此格式，绝不要把课程写成 create_task！）：
{
  "kind": "batch_import_courses",
  "label": "识图课表（共 N 条排课）",
  "replaceAll": false,
  "periods": [{ "period": 1, "start": "08:00", "end": "08:45" }],
  "courses": [
    {
      "name": "课程名称",
      "teacher": "教师姓名，无则空字符串",
      "location": "教室，无则空字符串",
      "dayOfWeek": 1,
      "startPeriod": 1,
      "endPeriod": 2,
      "startWeek": 1,
      "endWeek": 16,
      "weekType": "all",
      "weeks": [],
      "category": "theory",
      "notes": ""
    }
  ]
}

严格要求：
- 仔细核对图片中的年份、月、日与时分，绝不编造或漏读（例如 2027-01-04 00:00:00 -> startDate:"2027-01-04", startTime:"00:00"；2027-01-10 23:59:59 -> dueDate:"2027-01-10", dueTime:"23:59"）；
- 只要存在「从某时间开放到某时间截止、期间完成即可」的线上考试/作业，务必同时填写 startDate + startTime + dueDate + dueTime，系统会自动创建为带倒计时进度条与跨天月历的「限时窗口任务」；
- 如果图片里完全不是考试/作业/课表/日程安排（只是普通问答），则只回复文字，不要输出 <ACTIONS_JSON>。`;

    const promptText = userTypedQuestion
      ? `${userTypedQuestion}${combinedText ? `\n\n附带文档内容：\n${prefilterGenericScheduleText(combinedText, userTypedQuestion)}` : ''}`
      : '请仔细识别图片中的考试、限时开放任务或日程安排，提取起止时间、时长等全部关键信息，并生成一键添加卡片。';

    const { images: preparedChatImages } = await prepareVisionImagesForAi(allChatImageUrls, {
      enableHighResTiling: allChatImageUrls.length === 1,
    });
    // Keep total chat image payload safely below typical third-party relay body limits (~4-10MB)
    // so mobile uploads don't trigger silent CORS/413 drops ("Failed to fetch").
    const CHAT_PAYLOAD_CAP_BYTES = Math.round(3.5 * 1024 * 1024);
    let safeBatchImages = preparedChatImages.slice(0, 6);
    const totalBatchBytes = safeBatchImages.reduce((sum, img) => sum + estimateDataUrlBytes(img.dataUrl), 0);
    if (allChatImageUrls.length === 1 && safeBatchImages.length > 1 && totalBatchBytes > CHAT_PAYLOAD_CAP_BYTES) {
      const compactOriginal = await compactImageDataUrlForRelay(safeBatchImages[0].dataUrl, {
        maxDimension: 2200,
        maxBytes: Math.round(2.4 * 1024 * 1024),
      });
      safeBatchImages = [{ dataUrl: compactOriginal, label: '完整原图' }];
    } else if (totalBatchBytes > CHAT_PAYLOAD_CAP_BYTES) {
      const perImageBudget = Math.max(
        Math.round(650 * 1024),
        Math.floor(CHAT_PAYLOAD_CAP_BYTES / Math.max(1, safeBatchImages.length)),
      );
      safeBatchImages = await Promise.all(
        safeBatchImages.map(async (img) => ({
          ...img,
          dataUrl: await compactImageDataUrlForRelay(img.dataUrl, {
            maxDimension: 2000,
            maxBytes: perImageBudget,
          }),
        })),
      );
    }

    const userContent = buildVisionContentParts(promptText, safeBatchImages);
    let raw: string;
    try {
      raw = await callOpenAiCompatible(
        config,
        [
          { role: 'system', content: visionSystemPrompt },
          { role: 'user', content: userContent },
        ],
        0,
        undefined,
        120_000,
        options?.signal,
      );
    } catch (err) {
      const maybeOversized =
        !isAbortLikeError(err) &&
        (isNetworkFetchError(err) || (err instanceof Error && /(?:413|too large|payload)/i.test(err.message)));
      if (!maybeOversized) throw err;
      // Retry once with a compact single-image/lightweight payload in case relay rejected multi-tile size
      const retryBase = allChatImageUrls.slice(0, 3);
      const compactRetryImgs: PreparedVisionImage[] = await Promise.all(
        retryBase.map(async (url, idx) => ({
          dataUrl: await compactImageDataUrlForRelay(url, {
            maxDimension: 1800,
            maxBytes: Math.round(1.1 * 1024 * 1024),
          }),
          label: retryBase.length === 1 ? '清晰图片' : `图片 ${idx + 1}/${retryBase.length}`,
        })),
      );
      raw = await callOpenAiCompatible(
        config,
        [
          { role: 'system', content: visionSystemPrompt },
          { role: 'user', content: buildVisionContentParts(promptText, compactRetryImgs) },
        ],
        0,
        undefined,
        90_000,
        options?.signal,
      );
    }

    const { cleanContent, actions } = extractActionsFromReply(raw, data);
    const baseText = cleanContent || '已识别图片内容，请核对下方卡片后一键添加：';
    const finalText =
      actions.length === 0 && looksLikeVisionFailureReply(baseText)
        ? baseText + buildVisionFailureHint(config.model, rawImageMetas)
        : baseText;
    return {
      content: finalText,
      source: 'ai',
      actions: actions.length > 0 ? actions : undefined,
    };
  }

  // =========================================================================
  // Route 4: Generic Non-Image Document / PDF / Word
  // =========================================================================
  let effectiveCombinedText = combinedText;
  let usedPdfGlmOcr = false;
  if (hasGlmOcrReady(config)) {
    const pdfAtt = genericOrImage.find((a) => a.doc.isPdf && a.doc.sourceFile);
    if (pdfAtt?.doc.sourceFile) {
      try {
        const { parseFileWithGlmOcr } = await import('./glmOcrService');
        const pdfDataUrl = await readFileAsDataUrl(pdfAtt.doc.sourceFile);
        const ocrRes = await parseFileWithGlmOcr(config, { fileDataUrl: pdfDataUrl });
        if (ocrRes.aiStructuredText.trim()) {
          effectiveCombinedText = `=== 文件：${pdfAtt.fileName}（GLM-OCR 高精度还原）===\n${ocrRes.aiStructuredText}`;
          usedPdfGlmOcr = true;
        }
      } catch {
        // Fall back to local PDF extraction
      }
    }
  }

  if (wantsExam) {
    const res = await parseExamsWithAi(config, {
      text: effectiveCombinedText || undefined,
      structuredText: usedPdfGlmOcr ? effectiveCombinedText : undefined,
      filterKeyword: q,
      onlyMatchMyCourses: /匹配我课表|我的课表/.test(q),
      myCourses: data.courses,
      settings: data.timetableSettings,
    });

    if (res.exams.length === 0) {
      return {
        content: 'AI 已分析这份文件，但按你当前的条件没有匹配到考试记录。你可以试试补充更明确的班级号、专业名或放宽条件再发一次。',
        source: 'ai',
      };
    }

    const items: AiBatchExamItem[] = res.exams.map((e) => ({
      id: e.id,
      courseName: e.courseName,
      weekNumber: e.weekNumber,
      dayOfWeek: e.dayOfWeek,
      startDate: e.startDate ?? null,
      examDate: e.examDate,
      startTime: e.startTime,
      endTime: e.endTime,
      location: e.location,
      targetClass: e.targetClass,
      notes: e.notes,
      sourceSheet: e.sourceSheet,
      selected: true,
    }));

    return {
      content: `AI 已从 **${genericOrImage[0]?.fileName || '上传文件'}** 中识别出 **${items.length} 场考试**${usedPdfGlmOcr ? '（已由 GLM-OCR 精准还原 PDF 表格）' : ''}，并结合你的开学第 1 周换算好了日期。核对下方卡片后点一下就能全部导入到「考试安排」和月历：`,
      source: 'ai',
      actions: [
        {
          id: generateId(),
          kind: 'batch_import_exams',
          label: `AI 识别考试（共 ${items.length} 场）`,
          exams: items,
          addReviewDaysBefore: 3,
          starExams: true,
          status: 'pending',
        },
      ],
    };
  }

  // General document Q&A + action extraction via chat
  const snippet = prefilterGenericScheduleText(effectiveCombinedText, q);
  const userMessageWithDoc = snippet
    ? `${q}\n\n【用户随消息上传的文件内容】\n${snippet}`
    : q;

  return askAiAssistant(config, data, history, userMessageWithDoc, options);
}
