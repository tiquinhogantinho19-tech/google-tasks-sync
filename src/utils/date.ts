import type { RepeatRule } from '../types';

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function formatDateYMD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateYMD(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function getTodayYMD(): string {
  return formatDateYMD(new Date());
}

export function addDaysYMD(ymd: string, days: number): string {
  const d = parseDateYMD(ymd);
  d.setDate(d.getDate() + days);
  return formatDateYMD(d);
}

export function getTomorrowYMD(): string {
  return addDaysYMD(getTodayYMD(), 1);
}

export function getNextMondayYMD(): string {
  const today = new Date();
  const day = today.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? 1 : 8 - day;
  today.setDate(today.getDate() + diff);
  return formatDateYMD(today);
}

export function isOverdue(dueDate: string | null, dueTime: string | null): boolean {
  if (!dueDate) return false;
  const today = getTodayYMD();
  if (dueDate < today) return true;
  if (dueDate > today) return false;
  if (!dueTime) return false;
  const now = new Date();
  const [hh, mm] = dueTime.split(':').map(Number);
  const dueMinutes = (hh || 0) * 60 + (mm || 0);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return dueMinutes < nowMinutes;
}

export function isDueToday(dueDate: string | null): boolean {
  return dueDate === getTodayYMD();
}

export function isDueTomorrow(dueDate: string | null): boolean {
  return dueDate === getTomorrowYMD();
}

export function formatRelativeDue(dueDate: string | null, dueTime: string | null): string {
  if (!dueDate) return '';
  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();
  const yesterday = addDaysYMD(today, -1);

  let datePart: string;
  if (dueDate === today) {
    datePart = '今天';
  } else if (dueDate === tomorrow) {
    datePart = '明天';
  } else if (dueDate === yesterday) {
    datePart = '昨天';
  } else {
    const parsed = parseDateYMD(dueDate);
    const sameYear = parsed.getFullYear() === new Date().getFullYear();
    const m = parsed.getMonth() + 1;
    const d = parsed.getDate();
    const wd = WEEKDAY_CN[parsed.getDay()];
    datePart = sameYear ? `${m}月${d}日 ${wd}` : `${parsed.getFullYear()}年${m}月${d}日`;
  }

  return dueTime ? `${datePart} ${dueTime}` : datePart;
}

export function formatHeaderToday(): string {
  const now = new Date();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const wd = WEEKDAY_CN[now.getDay()];
  return `${m}月${d}日 · ${wd}`;
}

export function formatFullDateCN(ymd: string): string {
  const d = parseDateYMD(ymd);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAY_CN[d.getDay()]}`;
}

export function getNextRepeatDate(
  baseDueDate: string | null,
  rule: RepeatRule,
  todayOverride?: string,
): string | null {
  if (rule === 'none') return null;
  const today = todayOverride || getTodayYMD();
  const base = baseDueDate && baseDueDate >= today ? baseDueDate : today;
  const d = parseDateYMD(base);

  if (rule === 'daily') {
    d.setDate(d.getDate() + 1);
  } else if (rule === 'weekdays') {
    d.setDate(d.getDate() + 1);
    while (d.getDay() === 0 || d.getDay() === 6) {
      d.setDate(d.getDate() + 1);
    }
  } else if (rule === 'weekly') {
    d.setDate(d.getDate() + 7);
  } else if (rule === 'monthly') {
    const targetDay = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + 1);
    const maxDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(targetDay, maxDay));
  }
  return formatDateYMD(d);
}

/**
 * Advances both dueDate and (when present) startDate for a repeating time-window task,
 * preserving the original start->due day span instead of leaving startDate stuck in the past.
 */
export function computeNextRepeatDates(
  startDate: string | null | undefined,
  dueDate: string | null,
  rule: RepeatRule,
  todayOverride?: string,
): { startDate: string | null; dueDate: string } | null {
  const nextDue = getNextRepeatDate(dueDate, rule, todayOverride);
  if (!nextDue) return null;
  if (!startDate) return { startDate: null, dueDate: nextDue };
  if (!dueDate) return { startDate: nextDue, dueDate: nextDue };

  const startMs = parseDateYMD(startDate).getTime();
  const dueMs = parseDateYMD(dueDate).getTime();
  const spanDays = Math.max(0, Math.round((dueMs - startMs) / 86_400_000));
  const nextStart = addDaysYMD(nextDue, -spanDays);
  return { startDate: nextStart, dueDate: nextDue };
}

export interface CalendarCell {
  ymd: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  isToday: boolean;
}

/**
 * 生成 6 周 × 7 天（周一至周日）标准月历网格
 */
export function buildMonthGrid(year: number, monthIndex0: number, todayOverride?: string): CalendarCell[] {
  const firstOfMonth = new Date(year, monthIndex0, 1);
  const jsDay = firstOfMonth.getDay(); // 0=Sun..6=Sat
  const offsetFromMonday = jsDay === 0 ? 6 : jsDay - 1;
  const startDate = new Date(year, monthIndex0, 1 - offsetFromMonday);
  const today = todayOverride || getTodayYMD();

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const current = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
    const ymd = formatDateYMD(current);
    cells.push({
      ymd,
      dayNumber: current.getDate(),
      inCurrentMonth: current.getMonth() === monthIndex0,
      isToday: ymd === today,
    });
  }
  return cells;
}

// =============================================================================
// 限时窗口任务 / 开放时段考试（startDate/startTime -> dueDate/dueTime）计算引擎
// =============================================================================

export type TaskWindowPhase = 'none' | 'upcoming' | 'open' | 'ending_soon' | 'overdue';

export interface TaskWindowInfo {
  isWindow: boolean;
  phase: TaskWindowPhase;
  /** 0..100 elapsed percentage within the open window */
  progressPercent: number;
  /** Live status label, e.g. "开放中 · 剩 2 天 5 小时" / "即将截止 · 剩 4 小时" / "明天 08:00 开放" */
  badgeText: string;
  /** Human-readable range, e.g. "12月26日 08:00 ~ 12月30日 23:59" */
  rangeLabel: string;
  remainingMinutes: number | null;
  minutesUntilStart: number | null;
}

function buildLocalTimestamp(ymd: string, hm: string | null | undefined, isEnd: boolean): number {
  const [y, m, d] = ymd.split('-').map(Number);
  if (hm && /^\d{1,2}:\d{2}$/.test(hm)) {
    const [hh, mm] = hm.split(':').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, isEnd ? 59 : 0, 0).getTime();
  }
  return isEnd
    ? new Date(y, (m || 1) - 1, d || 1, 23, 59, 59, 999).getTime()
    : new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).getTime();
}

export function formatShortCountdown(minutes: number): string {
  const safe = Math.max(1, Math.round(minutes));
  if (safe < 60) return `${safe} 分钟`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h < 24) return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh > 0 ? `${d} 天 ${rh} 小时` : `${d} 天`;
}

function formatCompactDatePoint(ymd: string, hm?: string | null): string {
  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();
  let datePart: string;
  if (ymd === today) datePart = '今天';
  else if (ymd === tomorrow) datePart = '明天';
  else {
    const d = parseDateYMD(ymd);
    datePart = `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return hm ? `${datePart} ${hm}` : datePart;
}

export function isTimeWindowTask(task: {
  startDate?: string | null;
  startTime?: string | null;
  dueDate: string | null;
  dueTime: string | null;
}): boolean {
  if (!task.startDate || !task.dueDate) return false;
  const startMs = buildLocalTimestamp(task.startDate, task.startTime, false);
  const endMs = buildLocalTimestamp(task.dueDate, task.dueTime, true);
  return endMs > startMs;
}

export function formatWindowRange(
  startDate: string,
  startTime: string | null | undefined,
  dueDate: string,
  dueTime: string | null | undefined,
): string {
  if (startDate === dueDate) {
    return `${formatCompactDatePoint(startDate, startTime || '00:00')} ~ ${dueTime || '23:59'}`;
  }
  return `${formatCompactDatePoint(startDate, startTime)} ~ ${formatCompactDatePoint(dueDate, dueTime)}`;
}

export function getTaskWindowInfo(
  task: {
    startDate?: string | null;
    startTime?: string | null;
    dueDate: string | null;
    dueTime: string | null;
  },
  now = new Date(),
): TaskWindowInfo {
  if (!isTimeWindowTask(task) || !task.startDate || !task.dueDate) {
    return {
      isWindow: false,
      phase: 'none',
      progressPercent: 0,
      badgeText: '',
      rangeLabel: '',
      remainingMinutes: null,
      minutesUntilStart: null,
    };
  }

  const startMs = buildLocalTimestamp(task.startDate, task.startTime, false);
  const endMs = buildLocalTimestamp(task.dueDate, task.dueTime, true);
  const nowMs = now.getTime();
  const rangeLabel = formatWindowRange(task.startDate, task.startTime, task.dueDate, task.dueTime);

  if (nowMs < startMs) {
    const minsUntil = Math.max(1, Math.ceil((startMs - nowMs) / 60000));
    const badgeText =
      minsUntil <= 12 * 60
        ? `${formatShortCountdown(minsUntil)}后开放`
        : `${formatCompactDatePoint(task.startDate, task.startTime)} 开放`;
    return {
      isWindow: true,
      phase: 'upcoming',
      progressPercent: 0,
      badgeText,
      rangeLabel,
      remainingMinutes: Math.ceil((endMs - startMs) / 60000),
      minutesUntilStart: minsUntil,
    };
  }

  if (nowMs > endMs) {
    return {
      isWindow: true,
      phase: 'overdue',
      progressPercent: 100,
      badgeText: `已截止 · ${formatCompactDatePoint(task.dueDate, task.dueTime)}`,
      rangeLabel,
      remainingMinutes: 0,
      minutesUntilStart: 0,
    };
  }

  const totalMs = Math.max(60000, endMs - startMs);
  const remainingMinutes = Math.max(1, Math.ceil((endMs - nowMs) / 60000));
  const progressPercent = Math.min(99, Math.max(3, Math.round(((nowMs - startMs) / totalMs) * 100)));
  const isEndingSoon = remainingMinutes <= 24 * 60;

  return {
    isWindow: true,
    phase: isEndingSoon ? 'ending_soon' : 'open',
    progressPercent,
    badgeText: isEndingSoon
      ? `即将截止 · 剩 ${formatShortCountdown(remainingMinutes)}`
      : `开放中 · 剩 ${formatShortCountdown(remainingMinutes)}`,
    rangeLabel,
    remainingMinutes,
    minutesUntilStart: 0,
  };
}

/**
 * 判断任务在指定某天是否生效（普通任务仅在截止日；限时窗口任务覆盖 startDate..dueDate 整个区间）
 */
export function isTaskActiveOnDate(
  task: {
    startDate?: string | null;
    startTime?: string | null;
    dueDate: string | null;
    dueTime: string | null;
  },
  ymd: string,
): boolean {
  if (!task.dueDate) return false;
  if (isTimeWindowTask(task) && task.startDate) {
    return ymd >= task.startDate && ymd <= task.dueDate;
  }
  return task.dueDate === ymd;
}

/**
 * 枚举限时窗口任务覆盖的所有日期（最多 60 天防极端跨年撑爆）
 */
export function getTaskSpanDates(task: {
  startDate?: string | null;
  startTime?: string | null;
  dueDate: string | null;
  dueTime: string | null;
}): string[] {
  if (!task.dueDate) return [];
  if (!isTimeWindowTask(task) || !task.startDate) return [task.dueDate];
  const res: string[] = [];
  let cur = task.startDate;
  let guard = 0;
  while (cur <= task.dueDate && guard < 60) {
    res.push(cur);
    cur = addDaysYMD(cur, 1);
    guard += 1;
  }
  if (res[res.length - 1] !== task.dueDate) {
    res.push(task.dueDate);
  }
  return res;
}

export interface TaskTimeGuardResult {
  needsConfirm: boolean;
  intent: 'complete' | 'delete';
  title: string;
  reason: string;
  currentLabel: string;
  targetLabel: string;
}

/**
 * 取消/完成任务的时间点达标校验（二级确认守卫）：
 * - 已完成任务、无日期任务：直接放行；
 * - 限时窗口任务：未到开放时间点前勾选完成需确认；未到截止时间前删除需确认；
 * - 普通定时任务：未到达预定日期/时刻前勾选完成或删除需二级确认，避免误触/误删。
 */
export function evaluateTaskTimeGuard(
  task: {
    title: string;
    isCompleted: boolean;
    startDate?: string | null;
    startTime?: string | null;
    dueDate: string | null;
    dueTime: string | null;
  },
  intent: 'complete' | 'delete',
  now = new Date(),
): TaskTimeGuardResult {
  const nowYmd = formatDateYMD(now);
  const nowHm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const currentLabel = `${formatCompactDatePoint(nowYmd, nowHm)}`;

  const pass: TaskTimeGuardResult = {
    needsConfirm: false,
    intent,
    title: '',
    reason: '',
    currentLabel,
    targetLabel: '',
  };

  if (task.isCompleted || !task.dueDate) return pass;

  const nowMs = now.getTime();
  const win = getTaskWindowInfo(task, now);

  if (win.isWindow && task.startDate) {
    if (intent === 'complete') {
      if (win.phase === 'upcoming' && win.minutesUntilStart) {
        return {
          needsConfirm: true,
          intent,
          title: '尚未到达开放时间，确认标记完成？',
          reason: `「${task.title}」还未开始开放（还有 ${formatShortCountdown(win.minutesUntilStart)}），请确认不是误触。`,
          currentLabel,
          targetLabel: `开放时间 ${formatCompactDatePoint(task.startDate, task.startTime || '00:00')}`,
        };
      }
      return pass;
    }

    // intent === 'delete'
    if (win.phase !== 'overdue') {
      const targetLabel =
        win.phase === 'upcoming'
          ? `开放窗口 ${win.rangeLabel}`
          : `截止时间 ${formatCompactDatePoint(task.dueDate, task.dueTime || '23:59')}`;
      return {
        needsConfirm: true,
        intent,
        title: win.phase === 'upcoming' ? '任务尚未开放，确认删除？' : '限时任务尚未截止，确认删除？',
        reason: `「${task.title}」当前状态为「${win.badgeText}」，时间点尚未结束，请确认不是误删。`,
        currentLabel,
        targetLabel,
      };
    }
    return pass;
  }

  // Standard single-deadline task
  const targetMs = task.dueTime
    ? buildLocalTimestamp(task.dueDate, task.dueTime, false)
    : buildLocalTimestamp(task.dueDate, null, intent === 'delete');

  if (nowMs < targetMs) {
    const remainMins = Math.max(1, Math.ceil((targetMs - nowMs) / 60000));
    const dueLabel = formatRelativeDue(task.dueDate, task.dueTime);
    if (intent === 'complete') {
      return {
        needsConfirm: true,
        intent,
        title: '尚未到达预定时间，确认已完成？',
        reason: `「${task.title}」距离预定时间还有 ${formatShortCountdown(remainMins)}，请确认是否提前完成而非误触。`,
        currentLabel,
        targetLabel: `预定时间 ${dueLabel}`,
      };
    }
    return {
      needsConfirm: true,
      intent,
      title: '任务尚未到期，确认删除？',
      reason: `「${task.title}」距离截止时间还有 ${formatShortCountdown(remainMins)}，请确认是否取消这项任务而非误删。`,
      currentLabel,
      targetLabel: `截止时间 ${dueLabel}`,
    };
  }

  return pass;
}
