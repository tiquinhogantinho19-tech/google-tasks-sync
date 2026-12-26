import type { CourseItem, PeriodTime, TimetableSettings, WeekParity } from '../types';
import { formatDateYMD } from './date';
import { generateId, nowIso } from './id';
import {
  DEFAULT_PERIODS,
  getSemesterWeekForDate,
  pickCourseColor,
  timeToMinutes,
} from './timetable';

export interface ParsedCourseDraft {
  name: string;
  teacher: string;
  location: string;
  dayOfWeek: number; // 1..7
  startPeriod: number;
  endPeriod: number;
  startTime?: string; // Real HH:mm extracted from source
  endTime?: string;   // Real HH:mm extracted from source
  hasExplicitPeriod?: boolean;
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
  notes?: string;
}

export interface ParseTimetableResult {
  courses: ParsedCourseDraft[];
  detectedPeriods: PeriodTime[]; // Dynamically detected school schedule (empty if no clock times present)
  detectedFormat: string;
  warnings: string[];
}

const DAY_MAP: Record<string, number> = {
  '1': 1,
  一: 1,
  周一: 1,
  星期一: 1,
  mon: 1,
  monday: 1,
  '2': 2,
  二: 2,
  周二: 2,
  星期二: 2,
  tue: 2,
  tuesday: 2,
  '3': 3,
  三: 3,
  周三: 3,
  星期三: 3,
  wed: 3,
  wednesday: 3,
  '4': 4,
  四: 4,
  周四: 4,
  星期四: 4,
  thu: 4,
  thursday: 4,
  '5': 5,
  五: 5,
  周五: 5,
  星期五: 5,
  fri: 5,
  friday: 5,
  '6': 6,
  六: 6,
  周六: 6,
  星期六: 6,
  sat: 6,
  saturday: 6,
  '7': 7,
  日: 7,
  天: 7,
  周日: 7,
  周天: 7,
  星期日: 7,
  星期天: 7,
  sun: 7,
  sunday: 7,
};

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeHHMM(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2})[:：](\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${pad2(hh)}:${pad2(mm)}`;
}

/**
 * 从文本中提取形如 "8:30-10:30" / "08:00~09:40" / "14：00至15：40" 的时钟时间段
 */
export function extractClockRange(raw: string): { start: string; end: string; rawMatch: string } | null {
  const m = raw.match(/(\d{1,2}\s*[:：]\s*\d{2})\s*[-~～至到—–]\s*(\d{1,2}\s*[:：]\s*\d{2})/);
  if (!m) return null;
  const start = normalizeHHMM(m[1].replace(/\s+/g, ''));
  const end = normalizeHHMM(m[2].replace(/\s+/g, ''));
  if (!start || !end) return null;
  if (timeToMinutes(end) <= timeToMinutes(start)) return null;
  return { start, end, rawMatch: m[0] };
}

function parseDayOfWeek(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (DAY_MAP[s]) return DAY_MAP[s];
  const m = s.match(/(?:星期|周)([一二三四五六日天1-7])/);
  if (m && DAY_MAP[m[1]]) return DAY_MAP[m[1]];
  return null;
}

/**
 * 解析常见中文周次表达式
 */
export function parseWeeksExpression(raw: string): {
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
} {
  const text = raw.replace(/\s+/g, '');
  let weekType: WeekParity = 'all';
  if (/单/.test(text)) weekType = 'odd';
  else if (/双/.test(text)) weekType = 'even';

  const parts = text
    .replace(/第/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/周/g, '')
    .split(/[,，、;；]/)
    .filter(Boolean);

  const collected = new Set<number>();
  let minW = 99;
  let maxW = 0;

  for (const part of parts) {
    const rangeMatch = part.match(/(\d{1,2})\s*[-~至到]\s*(\d{1,2})/);
    if (rangeMatch) {
      const a = clamp(Number(rangeMatch[1]), 1, 25);
      const b = clamp(Number(rangeMatch[2]), a, 25);
      minW = Math.min(minW, a);
      maxW = Math.max(maxW, b);
      for (let w = a; w <= b; w++) {
        if (weekType === 'odd' && w % 2 === 0) continue;
        if (weekType === 'even' && w % 2 === 1) continue;
        collected.add(w);
      }
    } else {
      const single = part.match(/^(\d{1,2})$/);
      if (single) {
        const w = clamp(Number(single[1]), 1, 25);
        minW = Math.min(minW, w);
        maxW = Math.max(maxW, w);
        collected.add(w);
      }
    }
  }

  if (maxW === 0) {
    return { startWeek: 1, endWeek: 16, weekType };
  }

  const sorted = Array.from(collected).sort((a, b) => a - b);
  const expected: number[] = [];
  for (let w = minW; w <= maxW; w++) {
    if (weekType === 'odd' && w % 2 === 0) continue;
    if (weekType === 'even' && w % 2 === 1) continue;
    expected.push(w);
  }
  const isSimpleRange =
    expected.length === sorted.length && expected.every((v, idx) => v === sorted[idx]);

  return {
    startWeek: minW,
    endWeek: maxW,
    weekType,
    weeks: isSimpleRange ? undefined : sorted,
  };
}

function parsePeriodRange(raw: string): { startPeriod: number; endPeriod: number } | null {
  const m =
    raw.match(/第?\s*(\d{1,2})\s*[-~至到,，]\s*(\d{1,2})\s*大?节/) ||
    raw.match(/[\[【(（]\s*0?(\d{1,2})\s*[-~]\s*0?(\d{1,2})\s*大?节?\s*[\]】)）]/) ||
    raw.match(/^0?(\d{1,2})\s*[-~]\s*0?(\d{1,2})$/);
  if (m) {
    const s = clamp(Number(m[1]), 1, 14);
    const e = clamp(Number(m[2]), s, 14);
    return { startPeriod: s, endPeriod: e };
  }
  const bigCn = raw.match(/第\s*([一二三四五六七八九十1-9]|1[0-4])\s*大?节/);
  if (bigCn) {
    const cnMap: Record<string, number> = {
      一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
    };
    const num = cnMap[bigCn[1]] || Number(bigCn[1]);
    if (num >= 1 && num <= 14) {
      return { startPeriod: num, endPeriod: num };
    }
  }
  const single = raw.match(/第?\s*(\d{1,2})\s*节/);
  if (single) {
    const s = clamp(Number(single[1]), 1, 14);
    return { startPeriod: s, endPeriod: s };
  }
  return null;
}

/**
 * 核心动态作息推导器：
 * 根据课程中提取到的真实起止时间（如 08:30-10:30、14:00-16:00），
 * 自动构建该校的动态节次时间表（大节制 / 小节制均可），并将所有课程精准对齐到动态节次！
 */
export function buildDynamicPeriodsFromCourses(
  courses: ParsedCourseDraft[],
  explicitPeriods: PeriodTime[] = [],
): { courses: ParsedCourseDraft[]; detectedPeriods: PeriodTime[] } {
  // 1. If the source already supplied an explicit period table (e.g. HTML time column, PDF left axis, or AI periods)
  if (explicitPeriods.length >= 2) {
    const valid = explicitPeriods
      .filter((p) => normalizeHHMM(p.start) && normalizeHHMM(p.end))
      .map((p) => ({
        period: clamp(Math.round(p.period) || 1, 1, 14),
        start: normalizeHHMM(p.start)!,
        end: normalizeHHMM(p.end)!,
      }));

    if (valid.length >= 2) {
      const byPeriod = new Map<number, PeriodTime>();
      for (const p of valid) {
        if (!byPeriod.has(p.period)) byPeriod.set(p.period, p);
      }
      const maxP = Math.max(...Array.from(byPeriod.keys()), ...courses.map((c) => c.endPeriod));
      const cleaned: PeriodTime[] = [];
      for (let p = 1; p <= Math.min(14, maxP); p++) {
        const hit = byPeriod.get(p);
        if (hit) {
          cleaned.push(hit);
        } else {
          const fb = DEFAULT_PERIODS[p - 1] || { start: '', end: '' };
          cleaned.push({ period: p, start: fb.start, end: fb.end });
        }
      }

      const aligned = courses.map((c) => {
        if (c.startTime && c.endTime && !c.hasExplicitPeriod) {
          const matched = alignClockToPeriods(c.startTime, c.endTime, cleaned);
          return { ...c, startPeriod: matched.startPeriod, endPeriod: matched.endPeriod };
        }
        return {
          ...c,
          startPeriod: clamp(c.startPeriod, 1, cleaned.length),
          endPeriod: clamp(Math.max(c.startPeriod, c.endPeriod), 1, cleaned.length),
        };
      });
      return { courses: aligned, detectedPeriods: cleaned };
    }
  }

  // 2. Otherwise inspect real clock times carried by courses (e.g. from .ics or free text "08:30-10:30")
  const timedCourses = courses.filter((c) => c.startTime && c.endTime);
  if (timedCourses.length === 0) {
    return { courses, detectedPeriods: [] };
  }

  // If courses carry explicit period spans (e.g. "1-2节 08:30-10:10" or "第1节 08:30-10:30")
  const hasExplicitPeriods = timedCourses.some((c) => c.hasExplicitPeriod);
  if (hasExplicitPeriods) {
    const periodMap = new Map<number, { start: string; end: string }>();
    for (const c of timedCourses) {
      if (!c.startTime || !c.endTime) continue;
      const span = c.endPeriod - c.startPeriod + 1;
      if (span === 1) {
        if (!periodMap.has(c.startPeriod)) {
          periodMap.set(c.startPeriod, { start: c.startTime, end: c.endTime });
        }
      } else if (span >= 2) {
        // Split evenly with 10-min break for multi-period explicit blocks (e.g. 1-2节 08:30-10:10 -> 08:30-09:15 & 09:25-10:10)
        const sMin = timeToMinutes(c.startTime);
        const eMin = timeToMinutes(c.endTime);
        const breakMin = 10;
        const totalClass = Math.max(span * 20, eMin - sMin - breakMin * (span - 1));
        const each = Math.round(totalClass / span);
        for (let k = 0; k < span; k++) {
          const pNum = c.startPeriod + k;
          if (periodMap.has(pNum)) continue;
          const ps = sMin + k * (each + breakMin);
          const pe = k === span - 1 ? eMin : ps + each;
          periodMap.set(pNum, {
            start: `${pad2(Math.floor(ps / 60))}:${pad2(ps % 60)}`,
            end: `${pad2(Math.floor(pe / 60))}:${pad2(pe % 60)}`,
          });
        }
      }
    }

    const maxP = Math.max(...courses.map((c) => c.endPeriod), ...Array.from(periodMap.keys()));
    if (periodMap.size >= 1) {
      const built: PeriodTime[] = [];
      for (let p = 1; p <= maxP; p++) {
        const hit = periodMap.get(p);
        if (hit) {
          built.push({ period: p, start: hit.start, end: hit.end });
        } else {
          const fallback = DEFAULT_PERIODS[p - 1] || { start: '08:00', end: '08:45' };
          built.push({ period: p, start: fallback.start, end: fallback.end });
        }
      }
      return { courses, detectedPeriods: built };
    }
  }

  // 3. No explicit period numbers (e.g., .ics or "周一 08:30-10:30 高数") -> derive clean base slots automatically!
  const rawSlots = timedCourses
    .map((c) => ({
      start: c.startTime!,
      end: c.endTime!,
      sMin: timeToMinutes(c.startTime!),
      eMin: timeToMinutes(c.endTime!),
      dur: timeToMinutes(c.endTime!) - timeToMinutes(c.startTime!),
    }))
    .sort((a, b) => a.sMin - b.sMin || a.dur - b.dur);

  // Deduplicate near-identical slots (within 5 min)
  const uniqueSlots: typeof rawSlots = [];
  for (const slot of rawSlots) {
    const dup = uniqueSlots.find(
      (u) => Math.abs(u.sMin - slot.sMin) <= 5 && Math.abs(u.eMin - slot.eMin) <= 5,
    );
    if (!dup) uniqueSlots.push(slot);
  }

  // Filter out super-long container slots that span multiple shorter base slots (e.g. a 4h lab spanning slot1 + slot2)
  const baseSlots = uniqueSlots.filter((slot) => {
    const covered = uniqueSlots.filter(
      (other) =>
        other !== slot &&
        other.sMin >= slot.sMin - 5 &&
        other.eMin <= slot.eMin + 5 &&
        other.dur < slot.dur - 15,
    );
    return covered.length < 2;
  });

  const finalSlots = (baseSlots.length > 0 ? baseSlots : uniqueSlots).sort((a, b) => a.sMin - b.sMin);
  const detectedPeriods: PeriodTime[] = finalSlots.map((slot, idx) => ({
    period: idx + 1,
    start: slot.start,
    end: slot.end,
  }));

  const alignedCourses = courses.map((c) => {
    if (!c.startTime || !c.endTime) return c;
    const matched = alignClockToPeriods(c.startTime, c.endTime, detectedPeriods);
    return {
      ...c,
      startPeriod: matched.startPeriod,
      endPeriod: matched.endPeriod,
    };
  });

  return { courses: alignedCourses, detectedPeriods };
}

function alignClockToPeriods(
  startHHMM: string,
  endHHMM: string,
  periods: PeriodTime[],
): { startPeriod: number; endPeriod: number } {
  const sMin = timeToMinutes(startHHMM);
  const eMin = timeToMinutes(endHHMM);

  let bestStart = 1;
  let bestStartDiff = Infinity;
  let bestEnd = 1;
  let bestEndDiff = Infinity;

  for (const p of periods) {
    const sd = Math.abs(timeToMinutes(p.start) - sMin);
    if (sd < bestStartDiff) {
      bestStartDiff = sd;
      bestStart = p.period;
    }
    const ed = Math.abs(timeToMinutes(p.end) - eMin);
    if (ed < bestEndDiff) {
      bestEndDiff = ed;
      bestEnd = p.period;
    }
  }
  return { startPeriod: bestStart, endPeriod: Math.max(bestStart, bestEnd) };
}

function normalizeDraft(draft: Partial<ParsedCourseDraft>): ParsedCourseDraft | null {
  const name = (draft.name || '').trim();
  if (!name) return null;
  const dayOfWeek = clamp(Number(draft.dayOfWeek) || 1, 1, 7);
  const startPeriod = clamp(Number(draft.startPeriod) || 1, 1, 14);
  const endPeriod = clamp(Number(draft.endPeriod) || startPeriod, startPeriod, 14);
  const startWeek = clamp(Number(draft.startWeek) || 1, 1, 25);
  const endWeek = clamp(Number(draft.endWeek) || 16, startWeek, 25);
  const weekType: WeekParity =
    draft.weekType === 'odd' || draft.weekType === 'even' ? draft.weekType : 'all';

  return {
    name,
    teacher: (draft.teacher || '').trim(),
    location: (draft.location || '').trim(),
    dayOfWeek,
    startPeriod,
    endPeriod,
    startTime: draft.startTime ? normalizeHHMM(draft.startTime) || undefined : undefined,
    endTime: draft.endTime ? normalizeHHMM(draft.endTime) || undefined : undefined,
    hasExplicitPeriod: draft.hasExplicitPeriod,
    startWeek,
    endWeek,
    weekType,
    weeks:
      Array.isArray(draft.weeks) && draft.weeks.length > 0
        ? Array.from(new Set(draft.weeks.map((w) => clamp(Number(w) || 1, 1, 25)))).sort(
            (a, b) => a - b,
          )
        : undefined,
    notes: (draft.notes || '').trim(),
  };
}

function dedupeDrafts(drafts: ParsedCourseDraft[]): ParsedCourseDraft[] {
  const seen = new Set<string>();
  const out: ParsedCourseDraft[] = [];
  for (const d of drafts) {
    const key = `${d.name}|${d.dayOfWeek}|${d.startPeriod}|${d.endPeriod}|${d.startTime || ''}-${d.endTime || ''}|${d.startWeek}-${d.endWeek}|${d.weekType}|${d.location}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(d);
    }
  }
  return out;
}

/**
 * 1. 解析 .ics (iCalendar) 课表：直接保留真实起止时间，并自动生成动态作息时间表！
 */
export function parseIcsTimetable(
  content: string,
  settings: TimetableSettings,
): ParseTimetableResult {
  const unfolded = content.replace(/\r?\n[ \t]/g, '');
  const events = unfolded.split(/BEGIN:VEVENT/i).slice(1);
  const grouped = new Map<
    string,
    {
      name: string;
      teacher: string;
      location: string;
      dayOfWeek: number;
      startTime: string;
      endTime: string;
      weeks: Set<number>;
    }
  >();

  for (const block of events) {
    const body = block.split(/END:VEVENT/i)[0] || '';
    const getField = (key: string): string => {
      const m = body.match(new RegExp(`^${key}(?:;[^:]*)?:(.*)$`, 'im'));
      return m ? m[1].replace(/\\n/g, ' ').replace(/\\,/g, ',').trim() : '';
    };

    const summary = getField('SUMMARY');
    const dtStartRaw = getField('DTSTART');
    const dtEndRaw = getField('DTEND');
    if (!summary || !dtStartRaw) continue;

    const dtMatch = dtStartRaw.match(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
    if (!dtMatch) continue;
    const [, y, mo, d, hh, mm] = dtMatch;
    const startDate = new Date(Number(y), Number(mo) - 1, Number(d));
    const ymd = formatDateYMD(startDate);
    const jsDay = startDate.getDay();
    const dayOfWeek = jsDay === 0 ? 7 : jsDay;

    const endMatch = dtEndRaw.match(/T(\d{2})(\d{2})/);
    const startHHMM = `${hh}:${mm}`;
    const endHHMM = endMatch ? `${endMatch[1]}:${endMatch[2]}` : startHHMM;
    if (timeToMinutes(endHHMM) <= timeToMinutes(startHHMM)) continue;

    const location = getField('LOCATION');
    const desc = getField('DESCRIPTION');
    const teacherMatch = desc.match(/(?:教师|老师)[:：]?\s*([^\s,，;；]+)/);
    const teacher = teacherMatch ? teacherMatch[1] : '';

    const rrule = getField('RRULE');
    const firstWeek = clamp(getSemesterWeekForDate(ymd, settings), 1, settings.totalWeeks);
    const eventWeeks: number[] = [];

    if (rrule) {
      const intervalM = rrule.match(/INTERVAL=(\d+)/i);
      const countM = rrule.match(/COUNT=(\d+)/i);
      const interval = intervalM ? Number(intervalM[1]) : 1;
      const count = countM ? Number(countM[1]) : 16;
      for (let i = 0; i < count; i++) {
        const w = firstWeek + i * interval;
        if (w >= 1 && w <= 25) eventWeeks.push(w);
      }
    } else {
      eventWeeks.push(firstWeek);
    }

    const key = `${summary}|${dayOfWeek}|${startHHMM}|${endHHMM}|${location}`;
    const existing = grouped.get(key);
    if (existing) {
      eventWeeks.forEach((w) => existing.weeks.add(w));
    } else {
      grouped.set(key, {
        name: summary,
        teacher,
        location,
        dayOfWeek,
        startTime: startHHMM,
        endTime: endHHMM,
        weeks: new Set(eventWeeks),
      });
    }
  }

  const rawCourses: ParsedCourseDraft[] = [];
  for (const item of grouped.values()) {
    const sortedWeeks = Array.from(item.weeks).sort((a, b) => a - b);
    const startWeek = sortedWeeks[0] || 1;
    const endWeek = sortedWeeks[sortedWeeks.length - 1] || startWeek;
    const allOdd = sortedWeeks.length > 1 && sortedWeeks.every((w) => w % 2 === 1);
    const allEven = sortedWeeks.length > 1 && sortedWeeks.every((w) => w % 2 === 0);
    const weekType: WeekParity = allOdd ? 'odd' : allEven ? 'even' : 'all';

    rawCourses.push({
      name: item.name,
      teacher: item.teacher,
      location: item.location,
      dayOfWeek: item.dayOfWeek,
      startPeriod: 1,
      endPeriod: 1,
      startTime: item.startTime,
      endTime: item.endTime,
      hasExplicitPeriod: false,
      startWeek,
      endWeek,
      weekType,
      weeks: sortedWeeks.length > 0 ? sortedWeeks : undefined,
    });
  }

  const { courses, detectedPeriods } = buildDynamicPeriodsFromCourses(dedupeDrafts(rawCourses));

  return {
    courses,
    detectedPeriods,
    detectedFormat: 'iCalendar (.ics) 课表（已自动提取学校作息时间）',
    warnings: courses.length === 0 ? ['未在 .ics 文件中识别到带时间的课程事件'] : [],
  };
}

/**
 * 2. 解析教务系统另存网页 (.html) / 内嵌浏览器提取的课表 DOM：
 *    支持 rowspan/colspan 二维网格对齐、新正方 (.timetable_con)、强智 (.kbcontent)、旧正方与青果/URP 表格，
 *    并自动提取左侧时间列的真实作息时间！
 */
function htmlElementToCleanLines(el: Element): string {
  const clone = el.cloneNode(true) as HTMLElement;
  // Remove hidden helper spans commonly used in QZ/ZF tables
  clone.querySelectorAll('script,style,.sr-only,[style*="display:none"],[style*="display: none"]').forEach((n) => n.remove());
  // Preserve title hints like <span title="上课地点"> / <font title="老师">
  clone.querySelectorAll('[title]').forEach((node) => {
    const titleAttr = (node.getAttribute('title') || '').trim();
    const txt = (node.textContent || '').trim();
    if (!txt) return;
    if (/^(?:上课地点|教室|地点)$/.test(titleAttr) && !/^(?:上课地点|教室|地点)[:：]/.test(txt)) {
      node.textContent = `教室：${txt}`;
    } else if (/^(?:教师|老师|任课教师)$/.test(titleAttr) && !/^(?:教师|老师)[:：]/.test(txt)) {
      node.textContent = `教师：${txt}`;
    }
  });
  const rawHtml = clone.innerHTML
    .replace(/<hr\s*\/?>/gi, '\n---\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return rawHtml
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .trim();
}

export function parseHtmlTimetable(html: string): ParseTimetableResult {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const tables = Array.from(doc.querySelectorAll('table'));
  const courses: ParsedCourseDraft[] = [];
  const extractedRowPeriods: PeriodTime[] = [];

  for (const table of tables) {
    // Only take direct/own rows of this table (avoid double-counting nested tables)
    const rows = Array.from(table.querySelectorAll('tr')).filter((tr) => tr.closest('table') === table);
    if (rows.length < 3) continue;

    // Build 2D cell occupancy matrix respecting rowspan & colspan so columns never shift left!
    const grid: Array<Array<{ cell: Element; isOrigin: boolean; rowSpan: number; colSpan: number } | undefined>> = [];
    for (let r = 0; r < rows.length; r++) {
      if (!grid[r]) grid[r] = [];
      const rowCells = Array.from(rows[r].children).filter(
        (el) => el.tagName === 'TD' || el.tagName === 'TH',
      );
      let c = 0;
      for (const cell of rowCells) {
        while (grid[r][c]) c++;
        const rowSpan = clamp(Number(cell.getAttribute('rowspan')) || 1, 1, 20);
        const colSpan = clamp(Number(cell.getAttribute('colspan')) || 1, 1, 14);
        for (let dr = 0; dr < rowSpan; dr++) {
          if (!grid[r + dr]) grid[r + dr] = [];
          for (let dc = 0; dc < colSpan; dc++) {
            grid[r + dr][c + dc] = {
              cell,
              isOrigin: dr === 0 && dc === 0,
              rowSpan,
              colSpan,
            };
          }
        }
        c += colSpan;
      }
    }

    let dayColMap = new Map<number, number>();
    let headerRowIdx = -1;
    for (let r = 0; r < Math.min(4, grid.length); r++) {
      const tempMap = new Map<number, number>();
      const rowSlots = grid[r] || [];
      for (let colIdx = 0; colIdx < rowSlots.length; colIdx++) {
        const slot = rowSlots[colIdx];
        if (!slot) continue;
        const d = parseDayOfWeek(slot.cell.textContent || '');
        if (d) tempMap.set(colIdx, d);
      }
      if (tempMap.size >= 5) {
        dayColMap = tempMap;
        headerRowIdx = r;
        break;
      }
    }

    if (dayColMap.size < 5) continue;

    const firstDayCol = Math.min(...Array.from(dayColMap.keys()));
    let runningPeriod = 1;

    for (let r = headerRowIdx + 1; r < grid.length; r++) {
      const rowSlots = grid[r] || [];
      if (rowSlots.length === 0) continue;

      // Read row label from all columns before the first weekday column (handles "上午 | 第1节 | 08:00-08:45")
      const labelParts: string[] = [];
      for (let lc = 0; lc < Math.max(1, firstDayCol); lc++) {
        const slot = rowSlots[lc];
        if (slot) labelParts.push((slot.cell.textContent || '').trim());
      }
      const rowLabel = labelParts.join(' ');
      const rowClock = extractClockRange(rowLabel);
      const rowPeriod =
        parsePeriodRange(rowLabel) ||
        (() => {
          const pureNum = rowLabel.match(/(?:^|\s)(\d{1,2})(?:\s|$)/);
          if (pureNum) {
            const p = clamp(Number(pureNum[1]), 1, 14);
            return { startPeriod: p, endPeriod: p };
          }
          return null;
        })();

      const fallbackStart = rowPeriod ? rowPeriod.startPeriod : clamp(runningPeriod, 1, 14);
      const fallbackEndBase = rowPeriod
        ? rowPeriod.endPeriod
        : rowClock
          ? fallbackStart
          : fallbackStart;

      if (rowClock) {
        extractedRowPeriods.push({
          period: rowPeriod ? rowPeriod.startPeriod : extractedRowPeriods.length + 1,
          start: rowClock.start,
          end: rowClock.end,
        });
      }

      runningPeriod = Math.min(14, Math.max(fallbackStart, fallbackEndBase) + 1);

      for (let colIdx = 0; colIdx < rowSlots.length; colIdx++) {
        const slot = rowSlots[colIdx];
        if (!slot || !slot.isOrigin) continue;

        let day = dayColMap.get(colIdx) || null;
        let cellStartPeriod = fallbackStart;
        // New Zhengfang cells often carry id="day-period" (e.g. id="2-3" -> Tue period 3)
        const idMatch = (slot.cell.getAttribute('id') || '').match(/^([1-7])-(\d{1,2})$/);
        if (idMatch) {
          day = Number(idMatch[1]);
          cellStartPeriod = clamp(Number(idMatch[2]), 1, 14);
        }
        if (!day) continue;

        const cellEndPeriod =
          slot.rowSpan > 1
            ? Math.min(14, cellStartPeriod + slot.rowSpan - 1)
            : Math.max(cellStartPeriod, fallbackEndBase);

        // Split multi-course cells cleanly for New Zhengfang (.timetable_con) & QZ (.kbcontent)
        const structuredBlocks = Array.from(
          slot.cell.querySelectorAll('.timetable_con, .kbcontent1, .kbcontent'),
        ).filter((node) => {
          // Avoid picking both parent .kbcontent and inner nested element
          const p = node.parentElement?.closest('.timetable_con, .kbcontent1, .kbcontent');
          return !p || !slot.cell.contains(p);
        });

        const segments: string[] = [];
        if (structuredBlocks.length > 0) {
          for (const block of structuredBlocks) {
            const txt = htmlElementToCleanLines(block);
            if (txt.length > 1) {
              txt
                .split(/\n-{3,}\n|\n{2,}/)
                .map((s) => s.trim())
                .filter((s) => s.length > 1)
                .forEach((s) => segments.push(s));
            }
          }
        } else {
          const text = htmlElementToCleanLines(slot.cell);
          if (!text || text.length < 2 || /^(上午|下午|晚上|午休|第?\d+节?)$/.test(text)) continue;
          text
            .split(/\n-{3,}\n|\n{2,}/)
            .map((s) => s.trim())
            .filter((s) => s.length > 1)
            .forEach((s) => segments.push(s));
        }

        for (const seg of segments) {
          const parsed = extractCourseFromCellText(
            seg,
            day,
            cellStartPeriod,
            cellEndPeriod,
            cellEndPeriod === cellStartPeriod ? rowClock : null,
            Boolean(rowPeriod || idMatch || slot.rowSpan > 1),
          );
          if (parsed) courses.push(parsed);
        }
      }
    }
  }

  const finalRes = buildDynamicPeriodsFromCourses(dedupeDrafts(courses), extractedRowPeriods);

  return {
    courses: finalRes.courses,
    detectedPeriods: finalRes.detectedPeriods,
    detectedFormat:
      finalRes.detectedPeriods.length > 0
        ? '教务系统网页 (.html · 已自动识别作息时间)'
        : '教务系统网页 (.html)',
    warnings:
      finalRes.courses.length === 0
        ? ['未能从 HTML 表格直接匹配到标准星期列，建议改用「AI 智能分析」或复制文本导入。']
        : [],
  };
}

function extractCourseFromCellText(
  cellText: string,
  dayOfWeek: number,
  fallbackStart: number,
  fallbackEnd: number,
  rowClock: { start: string; end: string } | null,
  fromStructuredGrid = false,
): ParsedCourseDraft | null {
  const lines = cellText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const fullText = lines.join(' ');
  const explicitPeriod = parsePeriodRange(fullText);
  const periodInfo = explicitPeriod || {
    startPeriod: fallbackStart,
    endPeriod: fallbackEnd,
  };
  const explicitClock = extractClockRange(fullText);
  // Only inherit a single row's clock range when the course does not span multiple rows
  const clockInfo = explicitClock || (periodInfo.endPeriod === periodInfo.startPeriod ? rowClock : null);

  const weekMatch = fullText.match(
    /(?:第?\d{1,2}(?:\s*[-~至到,，]\s*\d{1,2})*\s*周(?:\s*[（(]?[单双]周?[）)]?)?)/,
  );
  const weekInfo = weekMatch
    ? parseWeeksExpression(weekMatch[0])
    : { startWeek: 1, endWeek: 16, weekType: 'all' as WeekParity };

  let location = '';
  let teacher = '';
  let name = lines[0];

  name = name
    .replace(/^[★☆●◆■\[\(（【]+/, '')
    .replace(/^(?:【?[调停补]】?\s*)/, '')
    .replace(/(?:[\[【(（]?\d{1,2}[-~]\d{1,2}节[\]】)）]?.*)$/, '')
    .replace(/(?:第?\d{1,2}[-~]\d{1,2}[节周].*)$/, '')
    .trim();

  if (!name || /^(?:上午|下午|晚上|星期[一二三四五六日天]|周[一二三四五六日天]|节次|时间)$/.test(name)) {
    return null;
  }

  for (const line of lines.slice(1)) {
    if (/^(?:学分|总学时|教学班|课程代码|考核方式|周学时)[:：]/.test(line)) continue;
    if (/^(?:教室|地点|上课地点)[:：]/.test(line)) {
      if (!location) location = line.replace(/^(?:地点|教室|上课地点)[:：]?\s*/, '').trim();
      continue;
    }
    if (/^(?:教师|老师|任课教师)[:：]/.test(line)) {
      if (!teacher) teacher = line.replace(/^(?:教师|老师|任课教师)[:：]?\s*/, '').trim();
      continue;
    }
    if (
      !location &&
      !/(?:^\d+-\d+周|^[（(]\d+-\d+节)/.test(line) &&
      /(?:教|楼|室|机房|实验|操场|馆|栋|座|校区|[A-Za-z]\d{2,4}|\d+-\d{3})/.test(line)
    ) {
      location = line.replace(/^(?:地点|教室|上课地点)[:：]?\s*/, '').trim();
      continue;
    }
    if (!teacher && /^[\u4e00-\u9fa5]{2,4}(?:\s*[\(（].*[\)）])?$/.test(line)) {
      teacher = line;
    }
  }

  return normalizeDraft({
    name,
    teacher,
    location,
    dayOfWeek,
    startPeriod: periodInfo.startPeriod,
    endPeriod: periodInfo.endPeriod,
    startTime: clockInfo?.start,
    endTime: clockInfo?.end,
    hasExplicitPeriod: Boolean(explicitPeriod || fromStructuredGrid),
    startWeek: weekInfo.startWeek,
    endWeek: weekInfo.endWeek,
    weekType: weekInfo.weekType,
    weeks: weekInfo.weeks,
  });
}

/**
 * 3. 解析 JSON（支持本应用导出、带 periods 的 JSON 与 WakeUp 格式）
 */
export function parseJsonTimetable(text: string): ParseTimetableResult {
  try {
    const parsed = JSON.parse(text);
    const rawList: unknown[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.courses)
        ? parsed.courses
        : Array.isArray(parsed.data?.courses)
          ? parsed.data.courses
          : [];

    const rawPeriods: PeriodTime[] = Array.isArray(parsed.periods)
      ? parsed.periods
      : Array.isArray(parsed.timetableSettings?.periods)
        ? parsed.timetableSettings.periods
        : Array.isArray(parsed.data?.timetableSettings?.periods)
          ? parsed.data.timetableSettings.periods
          : [];

    const courses: ParsedCourseDraft[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const draft = normalizeDraft({
        name: String(obj.name || obj.courseName || obj.title || ''),
        teacher: String(obj.teacher || obj.teacherName || ''),
        location: String(obj.location || obj.room || obj.classroom || ''),
        dayOfWeek: Number(obj.dayOfWeek || obj.day || 1),
        startPeriod: Number(obj.startPeriod || obj.startNode || 1),
        endPeriod: Number(
          obj.endPeriod ||
            (obj.startNode && obj.step ? Number(obj.startNode) + Number(obj.step) - 1 : 2),
        ),
        startTime: obj.startTime ? String(obj.startTime) : undefined,
        endTime: obj.endTime ? String(obj.endTime) : undefined,
        hasExplicitPeriod: Boolean(obj.startPeriod || obj.startNode),
        startWeek: Number(obj.startWeek || 1),
        endWeek: Number(obj.endWeek || 16),
        weekType:
          obj.weekType === 'odd' || obj.type === 1
            ? 'odd'
            : obj.weekType === 'even' || obj.type === 2
              ? 'even'
              : 'all',
        weeks: Array.isArray(obj.weeks) ? (obj.weeks as number[]) : undefined,
        notes: String(obj.notes || ''),
      });
      if (draft) courses.push(draft);
    }

    const res = buildDynamicPeriodsFromCourses(dedupeDrafts(courses), rawPeriods);
    return {
      courses: res.courses,
      detectedPeriods: res.detectedPeriods,
      detectedFormat: 'JSON 课表数据',
      warnings: res.courses.length === 0 ? ['JSON 中未找到可识别的课程数组'] : [],
    };
  } catch {
    return { courses: [], detectedPeriods: [], detectedFormat: 'JSON', warnings: ['JSON 格式有误'] };
  }
}

/**
 * 4. 解析 CSV / TSV 表格课表（支持「时间」列如 08:30-10:30 或「节次」列如 1-2节）
 */
export function parseCsvTimetable(text: string): ParseTimetableResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { courses: [], detectedPeriods: [], detectedFormat: 'CSV', warnings: ['内容为空'] };
  }

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const splitRow = (line: string) =>
    line.split(delimiter).map((c) => c.trim().replace(/^["']|["']$/g, ''));

  const header = splitRow(lines[0]);
  const hasHeader = header.some((h) => /课程|名称|星期|周次|节次|时间|教室|地点|老师|教师/.test(h));
  const dataLines = hasHeader ? lines.slice(1) : lines;

  const findCol = (regex: RegExp, fallback: number) => {
    if (!hasHeader) return fallback;
    const idx = header.findIndex((h) => regex.test(h));
    return idx >= 0 ? idx : fallback;
  };

  const colName = findCol(/课程|名称|科目/, 0);
  const colDay = findCol(/星期|周几|礼拜/, 1);
  const colPeriod = findCol(/节次|开始节/, 2);
  const colTime = hasHeader ? header.findIndex((h) => /时间|起止/.test(h)) : -1;
  const colEndPeriod = hasHeader ? header.findIndex((h) => /结束节/.test(h)) : -1;
  const colWeeks = findCol(/周次|周数/, 3);
  const colLoc = findCol(/教室|地点|场地/, 4);
  const colTeacher = findCol(/教师|老师|任课/, 5);

  const rawCourses: ParsedCourseDraft[] = [];
  for (const line of dataLines) {
    const cols = splitRow(line);
    const name = cols[colName] || '';
    if (!name) continue;
    const day = parseDayOfWeek(cols[colDay] || '') || 1;
    const periodRaw = cols[colPeriod] || '';
    const timeRaw = colTime >= 0 ? cols[colTime] || '' : periodRaw;

    const clock = extractClockRange(timeRaw) || extractClockRange(line);
    let startPeriod = 1;
    let endPeriod = 1;
    let hasExplicitPeriod = false;

    if (colEndPeriod >= 0 && cols[colEndPeriod]) {
      startPeriod = clamp(Number(periodRaw.replace(/\D/g, '')) || 1, 1, 14);
      endPeriod = clamp(Number(cols[colEndPeriod].replace(/\D/g, '')) || startPeriod, startPeriod, 14);
      hasExplicitPeriod = true;
    } else {
      const p = parsePeriodRange(periodRaw);
      if (p) {
        startPeriod = p.startPeriod;
        endPeriod = p.endPeriod;
        hasExplicitPeriod = true;
      } else if (!clock) {
        endPeriod = 2;
      }
    }

    const weekInfo = parseWeeksExpression(cols[colWeeks] || '1-16周');
    const draft = normalizeDraft({
      name,
      dayOfWeek: day,
      startPeriod,
      endPeriod,
      startTime: clock?.start,
      endTime: clock?.end,
      hasExplicitPeriod,
      startWeek: weekInfo.startWeek,
      endWeek: weekInfo.endWeek,
      weekType: weekInfo.weekType,
      weeks: weekInfo.weeks,
      location: cols[colLoc] || '',
      teacher: cols[colTeacher] || '',
    });
    if (draft) rawCourses.push(draft);
  }

  const res = buildDynamicPeriodsFromCourses(dedupeDrafts(rawCourses));

  return {
    courses: res.courses,
    detectedPeriods: res.detectedPeriods,
    detectedFormat:
      res.detectedPeriods.length > 0
        ? `${delimiter === '\t' ? 'TSV' : 'CSV'} 表格（已自动识别作息时间）`
        : delimiter === '\t'
          ? '制表符表格 (TSV)'
          : 'CSV 表格',
    warnings: res.courses.length === 0 ? ['未解析出有效课程行'] : [],
  };
}

/**
 * 5. 智能自由文本解析（支持直接写时钟时间如 "周一 08:30-10:30 高等数学 1-16周 教1-203 张老师" 或节次）
 */
export function parseFreeTextTimetable(text: string): ParseTimetableResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const rawCourses: ParsedCourseDraft[] = [];

  for (const line of lines) {
    const dayMatch = line.match(/(?:星期|周)[一二三四五六日天1-7]/);
    if (!dayMatch) continue;
    const dayOfWeek = parseDayOfWeek(dayMatch[0]);
    if (!dayOfWeek) continue;

    const clock = extractClockRange(line);
    const explicitPeriod = parsePeriodRange(line);
    const periodInfo = explicitPeriod || { startPeriod: 1, endPeriod: clock ? 1 : 2 };

    const weekMatch = line.match(
      /第?\d{1,2}(?:\s*[-~至到,，]\s*\d{1,2})*\s*周(?:\s*[（(]?[单双]周?[）)]?)?/,
    );
    const weekInfo = weekMatch
      ? parseWeeksExpression(weekMatch[0])
      : { startWeek: 1, endWeek: 16, weekType: 'all' as WeekParity };

    let rest = line
      .replace(dayMatch[0], ' ')
      .replace(clock ? clock.rawMatch : '', ' ')
      .replace(/第?\s*\d{1,2}\s*[-~至到,，]\s*\d{1,2}\s*大?节/, ' ')
      .replace(/[\[【(（]\s*0?\d{1,2}\s*[-~]\s*0?\d{1,2}\s*大?节?\s*[\]】)）]/, ' ')
      .replace(/第\s*[一二三四五六七八九十\d]{1,2}\s*大?节/, ' ')
      .replace(/第?\d{1,2}(?:\s*[-~至到,，]\s*\d{1,2})*\s*周(?:\s*[（(]?[单双]周?[）)]?)?/, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const tokens = rest.split(/[\s|/｜,，]+/).filter(Boolean);
    let location = '';
    let teacher = '';
    const nameTokens: string[] = [];

    for (const tok of tokens) {
      if (!location && /(?:教|楼|室|机房|实验|操场|馆|栋|[A-Za-z]\d{2,4}|\d+-\d{3})/.test(tok)) {
        location = tok.replace(/^(?:教室|地点)[:：]?/, '');
      } else if (!teacher && /(?:老师|教师|教授)$/.test(tok)) {
        teacher = tok;
      } else {
        nameTokens.push(tok);
      }
    }

    const name = nameTokens.join(' ').trim();
    const draft = normalizeDraft({
      name,
      teacher,
      location,
      dayOfWeek,
      startPeriod: periodInfo.startPeriod,
      endPeriod: periodInfo.endPeriod,
      startTime: clock?.start,
      endTime: clock?.end,
      hasExplicitPeriod: Boolean(explicitPeriod),
      startWeek: weekInfo.startWeek,
      endWeek: weekInfo.endWeek,
      weekType: weekInfo.weekType,
      weeks: weekInfo.weeks,
    });
    if (draft) rawCourses.push(draft);
  }

  const res = buildDynamicPeriodsFromCourses(dedupeDrafts(rawCourses));

  return {
    courses: res.courses,
    detectedPeriods: res.detectedPeriods,
    detectedFormat:
      res.detectedPeriods.length > 0 ? '智能文本解析（已自动推导动态作息时间）' : '智能文本解析',
    warnings:
      res.courses.length === 0
        ? [
            '本地规则未能识别出课程，支持格式如「周一 08:30-10:30 高等数学 1-16周 教1-203 王老师」或「周一 1-2节 ...」，也可点「AI 智能分析」。',
          ]
        : [],
  };
}

/**
 * 6. 专用于解析分栏教务 PDF 提取出的结构化文本（【节次作息时间】 + 【周一】~【周日】）
 * 精准支持正方教务系统格式：课程名★ (1-2节)1-15周(单)/校区:.../场地:.../教师:.../学分:2.0
 */
export function parseSectionedTimetableText(text: string): ParseTimetableResult {
  const explicitPeriods: PeriodTime[] = [];
  const rawCourses: ParsedCourseDraft[] = [];

  const sectionRegex = /【(节次作息时间|周[一二三四五六日]|其他与实践课程)】/g;
  const matches = Array.from(text.matchAll(sectionRegex));
  if (matches.length === 0) {
    return { courses: [], detectedPeriods: [], detectedFormat: '分栏课表', warnings: [] };
  }

  for (let i = 0; i < matches.length; i++) {
    const title = matches[i][1];
    const startIdx = (matches[i].index ?? 0) + matches[i][0].length;
    const endIdx = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const body = text.slice(startIdx, endIdx).trim();
    if (!body) continue;

    if (title === '节次作息时间') {
      const lines = body.split(/\r?\n/);
      for (const line of lines) {
        const pm = line.match(/第?\s*(\d{1,2})\s*节/);
        const clk = extractClockRange(line);
        if (pm && clk) {
          explicitPeriods.push({
            period: Number(pm[1]),
            start: clk.start,
            end: clk.end,
          });
        }
      }
      continue;
    }

    const dayOfWeek = parseDayOfWeek(title);
    if (!dayOfWeek) continue;

    // Normalize line wraps inside Zhengfang slash-delimited blocks
    // Each course entry starts with course name and contains (start-end节)weeks/校区:.../场地:.../教师:...
    const compact = body.replace(/\r?\n/g, '\n');
    const periodTagRe = /[（(]\s*(\d{1,2})\s*[-~至]\s*(\d{1,2})\s*节\s*[）)]/g;
    const periodMatches = Array.from(compact.matchAll(periodTagRe));

    if (periodMatches.length > 0) {
      // Determine where each course entry begins (right after previous course's metadata tail like 学分:2.0)
      const entryStarts: number[] = [];
      for (let k = 0; k < periodMatches.length; k++) {
        const pIdx = periodMatches[k].index ?? 0;
        const searchFrom = k === 0 ? 0 : (periodMatches[k - 1].index ?? 0) + periodMatches[k - 1][0].length;
        const beforeSlice = compact.slice(searchFrom, pIdx);

        // Find end of previous course metadata (e.g. 学分:2.0 or 总学时:32 or 考核方式:...)
        const tailEndMatches = Array.from(
          beforeSlice.matchAll(/(?:学分\s*[:：]\s*\d+(?:\.\d+)?|总学时\s*[:：]\s*\d+|周学时\s*[:：]\s*\d+)/g),
        );
        if (k === 0) {
          entryStarts.push(0);
        } else if (tailEndMatches.length > 0) {
          const lastTail = tailEndMatches[tailEndMatches.length - 1];
          entryStarts.push(searchFrom + (lastTail.index ?? 0) + lastTail[0].length);
        } else {
          // Fallback: start at the last newline or slash right before the course title
          const lastSlash = beforeSlice.lastIndexOf('/');
          const lastNl = beforeSlice.trimEnd().lastIndexOf('\n');
          const offset = Math.max(lastSlash, lastNl);
          entryStarts.push(offset >= 0 ? searchFrom + offset + 1 : searchFrom);
        }
      }

      for (let k = 0; k < periodMatches.length; k++) {
        const pMatch = periodMatches[k];
        const pStartPos = pMatch.index ?? 0;
        const pEndPos = pStartPos + pMatch[0].length;
        const blockStart = entryStarts[k];
        const blockEnd = k + 1 < entryStarts.length ? entryStarts[k + 1] : compact.length;

        const nameRaw = compact
          .slice(blockStart, pStartPos)
          .replace(/\r?\n/g, '')
          .replace(/^[\/\s:：.,;；\d]+/, '')
          .replace(/[*★☆○●◇◆■□▲△]+/g, '')
          .trim();

        const metaRaw = compact.slice(pEndPos, blockEnd).replace(/\r?\n/g, '').trim();

        // Weeks expression is right after (X-Y节) up to the first '/'
        const firstSlash = metaRaw.indexOf('/');
        const weeksSegment = (firstSlash >= 0 ? metaRaw.slice(0, firstSlash) : metaRaw).trim();
        const weekInfo = parseWeeksExpression(weeksSegment || '1-16周');

        const locMatch = metaRaw.match(/(?:场地|教室|地点)\s*[:：]\s*([^/]+)/);
        const teacherMatch = metaRaw.match(/(?:教师|老师)\s*[:：]\s*([^/]+)/);
        const examTypeMatch = metaRaw.match(/考核方式\s*[:：]\s*([^/]+)/);
        const classMatch = metaRaw.match(/教学班\s*[:：]\s*([^/]+)/);

        const cleanName =
          nameRaw ||
          (classMatch ? classMatch[1].replace(/[-_]\d+$/, '').replace(/[*★]/g, '').trim() : '');

        const startPeriod = clamp(Number(pMatch[1]), 1, 14);
        const endPeriod = clamp(Number(pMatch[2]), startPeriod, 14);

        const notesParts: string[] = [];
        if (examTypeMatch && examTypeMatch[1].trim() && examTypeMatch[1].trim() !== '未安排') {
          notesParts.push(`考核：${examTypeMatch[1].trim()}`);
        }

        const draft = normalizeDraft({
          name: cleanName,
          teacher: teacherMatch ? teacherMatch[1].trim() : '',
          location: locMatch ? locMatch[1].trim() : '',
          dayOfWeek,
          startPeriod,
          endPeriod,
          hasExplicitPeriod: true,
          startWeek: weekInfo.startWeek,
          endWeek: weekInfo.endWeek,
          weekType: weekInfo.weekType,
          weeks: weekInfo.weeks,
          notes: notesParts.join(' · '),
        });
        if (draft) rawCourses.push(draft);
      }
    }
  }

  const finalRes = buildDynamicPeriodsFromCourses(dedupeDrafts(rawCourses), explicitPeriods);

  return {
    courses: finalRes.courses,
    detectedPeriods: finalRes.detectedPeriods,
    detectedFormat:
      finalRes.detectedPeriods.length > 0
        ? '教务课表 PDF（已精准识别课程与学校作息时间）'
        : '教务课表 PDF（分栏解析）',
    warnings: [],
  };
}

/**
 * 统一入口：根据文件名或内容自动识别格式并解析课表 + 动态作息时间
 */
export function autoParseTimetable(
  content: string,
  fileName: string | null,
  settings: TimetableSettings,
): ParseTimetableResult {
  const trimmed = content.trim();
  const lowerName = (fileName || '').toLowerCase();

  if (/【(节次作息时间|周[一二三四五六日])】/.test(trimmed)) {
    const res = parseSectionedTimetableText(trimmed);
    if (res.courses.length > 0) return res;
  }
  if (lowerName.endsWith('.ics') || trimmed.includes('BEGIN:VCALENDAR') || trimmed.includes('BEGIN:VEVENT')) {
    return parseIcsTimetable(trimmed, settings);
  }
  if (lowerName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const res = parseJsonTimetable(trimmed);
    if (res.courses.length > 0) return res;
  }
  if (lowerName.endsWith('.html') || lowerName.endsWith('.htm') || /<table[\s>]/i.test(trimmed)) {
    const res = parseHtmlTimetable(trimmed);
    if (res.courses.length > 0) return res;
  }
  if (
    lowerName.endsWith('.csv') ||
    lowerName.endsWith('.tsv') ||
    (trimmed.includes(',') &&
      trimmed.split('\n').length >= 2 &&
      /课程|星期|节次|时间/.test(trimmed.split('\n')[0]))
  ) {
    const res = parseCsvTimetable(trimmed);
    if (res.courses.length > 0) return res;
  }
  return parseFreeTextTimetable(trimmed);
}

export function draftsToCourseItems(drafts: ParsedCourseDraft[]): CourseItem[] {
  const now = nowIso();
  return drafts.map((d, idx) => ({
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
    color: pickCourseColor(d.name, idx),
    notes: d.notes || '',
    createdAt: now,
    updatedAt: now,
  }));
}

export const SAMPLE_TIMETABLE_TEXT = `周一 08:30-10:30 高等数学 1-16周 教1-203 张老师
周一 14:00-16:00 数据结构与算法 1-16周 教3-204 陈老师
周二 10:45-12:45 Java Web 应用开发 1-16周 软件楼机房B302 林老师
周三 08:30-10:30 数据库系统原理 1-16周 教1-405 周老师
周四 14:00-16:00 计算机网络 1-16周(单) 教2-108 王老师
周五 10:45-12:45 大学英语 1-16周 外语楼305 李老师`;

export const SAMPLE_CSV_TEMPLATE = `课程名称,星期,时间,周次,教室,教师
数据结构与算法,周一,08:30-10:30,1-16周,教3-204,陈老师
Java Web 应用开发,周二,10:45-12:45,1-16周,软件楼机房B302,林老师
数据库系统原理,周三,14:00-16:00,1-16周,教1-405,周老师
计算机网络,周四,16:15-18:15,1-16周(单),教2-108,王老师
`;
