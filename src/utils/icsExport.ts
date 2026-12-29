import type { AppDataSnapshot, CourseItem, TaskItem, TimetableSettings } from '../types/index.ts';
import { addDaysYMD, formatDateYMD, parseDateYMD } from './date.ts';
import { getCourseActiveWeeks, getCourseTimeRange, normalizeToMondayYMD } from './timetable.ts';

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/**
 * RFC 5545 line folding: keep lines under 75 octets cleanly across UTF-8 characters.
 */
function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  let maxBytes = 75;
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > maxBytes && current) {
      parts.push(current);
      current = ' ' + ch;
      currentBytes = 1 + chBytes;
      maxBytes = 75;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) parts.push(current);
  return parts.join('\r\n');
}

function formatIcsDateOnly(ymd: string): string {
  return ymd.replace(/-/g, '');
}

function formatIcsLocalDateTime(ymd: string, hhmm: string): string {
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  const hh = m ? String(Number(m[1])).padStart(2, '0') : '08';
  const mm = m ? m[2] : '00';
  return `${ymd.replace(/-/g, '')}T${hh}${mm}00`;
}

function addMinutesToDateTime(ymd: string, hhmm: string, deltaMinutes: number): { ymd: string; hhmm: string } {
  const d = parseDateYMD(ymd);
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  const h = m ? Number(m[1]) : 8;
  const min = m ? Number(m[2]) : 0;
  d.setHours(h, min + deltaMinutes, 0, 0);
  return {
    ymd: formatDateYMD(d),
    hhmm: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
  };
}

function formatUtcStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function buildCourseEventLines(
  course: CourseItem,
  settings: TimetableSettings,
  dtStamp: string,
  alarmMinutes: number,
): string[] {
  const monday = normalizeToMondayYMD(settings.semesterStartDate);
  const activeWeeks = getCourseActiveWeeks(course).filter(
    (w) => w >= 1 && w <= Math.max(1, settings.totalWeeks || 25),
  );
  const range = getCourseTimeRange(course, settings);
  const startHm = range.start || '08:00';
  const endHm = range.end || addMinutesToDateTime(monday, startHm, 90).hhmm;

  const descParts: string[] = [];
  if (course.teacher) descParts.push(`教师：${course.teacher}`);
  descParts.push(`第 ${course.startPeriod}-${course.endPeriod} 节`);
  if (course.notes) descParts.push(course.notes);
  const description = descParts.join('\n');

  const lines: string[] = [];
  for (const wk of activeWeeks) {
    const offsetDays = (wk - 1) * 7 + (course.dayOfWeek - 1);
    const ymd = addDaysYMD(monday, offsetDays);
    const dtStart = formatIcsLocalDateTime(ymd, startHm);
    const dtEnd = formatIcsLocalDateTime(ymd, endHm);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:course-${course.id}-w${wk}@tasks.local`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART;TZID=Asia/Shanghai:${dtStart}`);
    lines.push(`DTEND;TZID=Asia/Shanghai:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(course.name)}`);
    if (course.location) lines.push(`LOCATION:${escapeIcsText(course.location)}`);
    if (description) lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    if (alarmMinutes > 0) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`TRIGGER:-PT${alarmMinutes}M`);
      lines.push(`DESCRIPTION:${escapeIcsText(`${course.name} 即将开始`)}`);
      lines.push('END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  return lines;
}

function buildTaskEventLines(task: TaskItem, dtStamp: string, alarmMinutes: number): string[] {
  if (task.isCompleted || !task.dueDate) return [];

  const isExam = (task.tags || []).includes('考试') || /考试|考场|期末|期中/.test(task.title);
  const lines: string[] = ['BEGIN:VEVENT'];
  lines.push(`UID:task-${task.id}@tasks.local`);
  lines.push(`DTSTAMP:${dtStamp}`);

  if (task.dueTime) {
    const startYmd = task.startDate && task.startTime ? task.startDate : task.dueDate;
    const startHm = task.startDate && task.startTime ? task.startTime : task.dueTime;
    const endInfo =
      task.startDate && task.startTime
        ? { ymd: task.dueDate, hhmm: task.dueTime }
        : addMinutesToDateTime(task.dueDate, task.dueTime, isExam ? 120 : 60);

    lines.push(`DTSTART;TZID=Asia/Shanghai:${formatIcsLocalDateTime(startYmd, startHm)}`);
    lines.push(`DTEND;TZID=Asia/Shanghai:${formatIcsLocalDateTime(endInfo.ymd, endInfo.hhmm)}`);
  } else {
    const startYmd = task.startDate || task.dueDate;
    const exclusiveEnd = addDaysYMD(task.dueDate, 1);
    lines.push(`DTSTART;VALUE=DATE:${formatIcsDateOnly(startYmd)}`);
    lines.push(`DTEND;VALUE=DATE:${formatIcsDateOnly(exclusiveEnd)}`);
  }

  const prefix = isExam && !task.title.includes('考试') ? '【考试】' : '';
  lines.push(`SUMMARY:${escapeIcsText(`${prefix}${task.title}`)}`);
  if (task.location) lines.push(`LOCATION:${escapeIcsText(task.location)}`);
  if (task.notes) lines.push(`DESCRIPTION:${escapeIcsText(task.notes)}`);

  if (task.dueTime && alarmMinutes > 0) {
    const triggerMin = isExam ? Math.max(alarmMinutes, 30) : alarmMinutes;
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push(`TRIGGER:-PT${triggerMin}M`);
    lines.push(`DESCRIPTION:${escapeIcsText(`${task.title} 提醒`)}`);
    lines.push('END:VALARM');
  }
  lines.push('END:VEVENT');
  return lines;
}

export interface BuildIcsOptions {
  includeCourses?: boolean;
  includeTasks?: boolean;
  alarmMinutes?: number;
  now?: Date;
}

/**
 * Generates an RFC 5545 .ics calendar string compatible with iOS, Android OEM calendars,
 * Outlook, macOS Calendar, and Google Calendar.
 */
export function buildScheduleIcs(
  data: Pick<AppDataSnapshot, 'courses' | 'tasks' | 'timetableSettings'>,
  options: BuildIcsOptions = {},
): { icsText: string; eventCount: number } {
  const {
    includeCourses = true,
    includeTasks = true,
    alarmMinutes = 15,
    now = new Date(),
  } = options;
  const dtStamp = formatUtcStamp(now);
  const calName = data.timetableSettings.semesterName
    ? `日程清单 · ${data.timetableSettings.semesterName}`
    : '日程清单 · 课表与日程';

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Longer//Google Tasks Sync//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  let eventCount = 0;
  if (includeCourses) {
    for (const course of data.courses) {
      const ev = buildCourseEventLines(course, data.timetableSettings, dtStamp, alarmMinutes);
      if (ev.length > 0) {
        eventCount += ev.filter((l) => l === 'BEGIN:VEVENT').length;
        lines.push(...ev);
      }
    }
  }

  if (includeTasks) {
    for (const task of data.tasks) {
      const ev = buildTaskEventLines(task, dtStamp, alarmMinutes);
      if (ev.length > 0) {
        eventCount += 1;
        lines.push(...ev);
      }
    }
  }

  lines.push('END:VCALENDAR');
  const icsText = lines.map(foldIcsLine).join('\r\n') + '\r\n';
  return { icsText, eventCount };
}
