import type { AppDataSnapshot } from '../types/index.ts';
import { addDaysYMD, formatDateYMD, getTaskWindowInfo } from './date.ts';
import { findNextCourseStatus } from './timetable.ts';

const REMINDER_ENABLED_KEY = 'gts_reminders_enabled_v1';

export interface UpcomingReminderItem {
  id: string;
  kind: 'course' | 'exam' | 'window' | 'task';
  title: string;
  detail: string;
  urgent: boolean;
}

export function loadReminderEnabled(): boolean {
  try {
    return localStorage.getItem(REMINDER_ENABLED_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveReminderEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(REMINDER_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

function parseMinutes(hhmm: string): number | null {
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Computes actionable, near-term reminders (next class within 20 min, open-window task ending
 * within 2h, exam/timed task due within 60 min). Pure and deterministic for unit testing.
 */
export function findUpcomingReminders(
  data: Pick<AppDataSnapshot, 'courses' | 'tasks' | 'timetableSettings'>,
  now = new Date(),
  dismissedIds: ReadonlySet<string> = new Set(),
): UpcomingReminderItem[] {
  const out: UpcomingReminderItem[] = [];
  const todayYmd = formatDateYMD(now);
  const tomorrowYmd = addDaysYMD(todayYmd, 1);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  // 1. Class starting within 20 minutes
  const nextStatus = findNextCourseStatus(data.courses, data.timetableSettings, now);
  if (
    nextStatus.next &&
    nextStatus.daysUntilNext === 0 &&
    typeof nextStatus.minutesUntilNext === 'number' &&
    nextStatus.minutesUntilNext >= 0 &&
    nextStatus.minutesUntilNext <= 20
  ) {
    const c = nextStatus.next.course;
    const id = `course:${c.id}:${todayYmd}:${nextStatus.next.startTime}`;
    if (!dismissedIds.has(id)) {
      const when =
        nextStatus.minutesUntilNext === 0
          ? '即将开始'
          : `${nextStatus.minutesUntilNext} 分钟后上课`;
      out.push({
        id,
        kind: 'course',
        title: `${when}：《${c.name}》`,
        detail: `${nextStatus.next.startTime}${c.location ? ` · ${c.location}` : ''}`,
        urgent: nextStatus.minutesUntilNext <= 10,
      });
    }
  }

  // 2. Open-window tasks ending within 2 hours, or timed tasks/exams due within 60 min, or exams tomorrow
  const activeTasks = data.tasks.filter((t) => !t.isCompleted);
  for (const t of activeTasks) {
    const isExam = (t.tags || []).includes('考试') || /考试|考场|期末|期中/.test(t.title);
    const win = getTaskWindowInfo(t, now);
    if (win.isWindow && win.phase === 'ending_soon' && (win.remainingMinutes ?? 999) <= 120) {
      const id = `window:${t.id}:${t.dueDate || ''}`;
      if (!dismissedIds.has(id)) {
        out.push({
          id,
          kind: 'window',
          title: `限时即将截止：${t.title}`,
          detail: win.badgeText,
          urgent: true,
        });
      }
      continue;
    }

    if (t.dueDate === todayYmd && t.dueTime) {
      const dueMin = parseMinutes(t.dueTime);
      if (dueMin !== null) {
        const diff = dueMin - nowMinutes;
        if (diff >= 0 && diff <= 60) {
          const id = `due:${t.id}:${todayYmd}:${t.dueTime}`;
          if (!dismissedIds.has(id)) {
            out.push({
              id,
              kind: isExam ? 'exam' : 'task',
              title: `${diff === 0 ? '即将到点' : `${diff} 分钟后`}${isExam ? '考试' : '截止'}：${t.title}`,
              detail: `${t.dueTime}${t.location ? ` · ${t.location}` : ''}`,
              urgent: diff <= 20 || isExam,
            });
          }
        }
      }
      continue;
    }

    if (isExam && t.dueDate === tomorrowYmd) {
      const id = `exam-tmr:${t.id}:${tomorrowYmd}`;
      if (!dismissedIds.has(id)) {
        out.push({
          id,
          kind: 'exam',
          title: `明天考试：${t.title}`,
          detail: `${t.dueTime || '全天'}${t.location ? ` · ${t.location}` : ''}`,
          urgent: false,
        });
      }
    }
  }

  return out.slice(0, 3);
}
