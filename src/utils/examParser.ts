import type { CourseItem, TimetableSettings } from '../types/index.ts';
import type { ExcelSheetData } from './documentExtractor.ts';
import { formatDateYMD, parseDateYMD } from './date.ts';
import { getDatesForWeek, getDayOfWeekMon1, getSemesterWeekForDate } from './timetable.ts';
import { extractClockRange } from './timetableParser.ts';
import { extractSearchTokens, matchClassToken } from './collegeScheduleParser.ts';

export interface ExamDraft {
  id: string;
  courseName: string;
  weekNumber: number | null; // 第几周（如 18）
  dayOfWeek: number | null;  // 1=周一 .. 7=周日
  startDate?: string | null; // 可选 YYYY-MM-DD（跨天限时开放线上考试的开始开放日期）
  examDate: string | null;   // YYYY-MM-DD（原文日期 / 窗口截止日期）
  startTime: string | null;  // HH:mm（固定考试开始时间 / 限时窗口开放时间）
  endTime: string | null;    // HH:mm（固定考试结束时间 / 限时窗口截止时间）
  location: string;          // 考场/教室或线上平台
  targetClass: string;       // 学院/专业/班级
  notes: string;             // 闭卷/开卷/机考/考试时长/备注
  sourceSheet?: string;      // 来源工作表名（如 第15周 / 课程·公共课）
  selected: boolean;
}

export interface ExamParseResult {
  exams: ExamDraft[];
  warnings: string[];
}

const DAY_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
};

function makeDraftId(idx: number): string {
  return `exam-draft-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * 规范化单个时钟时刻（如 "8:20"、"8:20:00"、"14：00" -> "08:20" / "14:00"），防止 slice(0,5) 截出 "8:20:"
 */
export function normalizeExamClock(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{1,2})\s*[:：;；]\s*(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/**
 * 双向日期/周次补全：
 * - 有「第N周 + 星期X」但没日期 -> 按学期第1周周一精确换算出真实 YYYY-MM-DD；
 * - 有真实日期但没「第N周 / 星期X」 -> 自动反算出第几周与星期几！
 */
export function resolveExamDateFields(
  draft: Omit<ExamDraft, 'id' | 'selected'> & { id?: string; selected?: boolean },
  settings: TimetableSettings,
  idx = 0,
): ExamDraft {
  let weekNumber =
    typeof draft.weekNumber === 'number' && draft.weekNumber >= 1 && draft.weekNumber <= 30
      ? Math.round(draft.weekNumber)
      : null;
  let dayOfWeek =
    typeof draft.dayOfWeek === 'number' && draft.dayOfWeek >= 1 && draft.dayOfWeek <= 7
      ? Math.round(draft.dayOfWeek)
      : null;
  const rawExamDate = draft.examDate?.trim() || '';
  let examDate =
    /^\d{4}-\d{2}-\d{2}$/.test(rawExamDate)
      ? rawExamDate
      : rawExamDate
        ? parseExplicitDate(rawExamDate, settings)
        : null;

  if (!examDate && weekNumber && dayOfWeek) {
    const weekDates = getDatesForWeek(weekNumber, settings);
    examDate = weekDates[dayOfWeek - 1] || null;
  } else if (examDate) {
    if (!dayOfWeek) {
      dayOfWeek = getDayOfWeekMon1(examDate);
    }
    if (!weekNumber) {
      const calcWeek = getSemesterWeekForDate(examDate, settings);
      if (calcWeek >= 1 && calcWeek <= 30) {
        weekNumber = calcWeek;
      }
    }
  }

  const rawStartDate = draft.startDate?.trim() || '';
  const startDate =
    /^\d{4}-\d{2}-\d{2}$/.test(rawStartDate)
      ? rawStartDate
      : rawStartDate
        ? parseExplicitDate(rawStartDate, settings)
        : null;

  return {
    id: draft.id || makeDraftId(idx),
    courseName: draft.courseName.trim(),
    weekNumber,
    dayOfWeek,
    startDate,
    examDate,
    startTime: normalizeExamClock(draft.startTime),
    endTime: normalizeExamClock(draft.endTime),
    location: (draft.location || '').trim(),
    targetClass: (draft.targetClass || '').trim(),
    notes: (draft.notes || '').trim(),
    sourceSheet: draft.sourceSheet,
    selected: draft.selected !== undefined ? draft.selected : true,
  };
}

function parseExplicitDate(text: string, settings: TimetableSettings): string | null {
  // Handle typos like "2026.11..10", "2027.1.5", and spaced Chinese dates like "2027 年 1月 13 日"
  const normalized = text.replace(/\.{2,}/g, '.');
  const iso = normalized.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const md = text.match(/(?:^|[^\d])(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (md) {
    const m = Number(md[1]);
    const d = Number(md[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      const semStart = parseDateYMD(settings.semesterStartDate);
      let year = semStart.getFullYear();
      // If semester started in fall (Aug-Dec) and exam is in Jan-Feb, roll into next year
      if (semStart.getMonth() >= 7 && m <= 2) {
        year += 1;
      }
      return formatDateYMD(new Date(year, m - 1, d));
    }
  }
  return null;
}

function parseWeekNumber(text: string): number | null {
  const m =
    text.match(/第\s*(\d{1,2})\s*周/) ||
    text.match(/(?:^|[\s,，|/])(\d{1,2})\s*周(?:$|[\s,，|/周星期])/);
  if (!m) return null;
  const w = Number(m[1]);
  return w >= 1 && w <= 30 ? w : null;
}

function parseDayOfWeek(text: string): number | null {
  const m = text.match(/(?:星期|周)([一二三四五六日天1-7])/);
  if (!m) return null;
  return DAY_MAP[m[1]] || null;
}

/**
 * 强容错时钟时间提取（支持 14:00-15:40、14：00-15：40、14:00-15;40 及 上午/下午 默认时段）
 */
function parseExamClockRangeTolerant(
  raw: string,
): { start: string; end: string } | null {
  const fixed = raw
    .replace(/(\d{1,2})[;；](\d{2})/g, '$1:$2')
    .replace(/：/g, ':');
  const direct = extractClockRange(fixed);
  if (direct) return { start: direct.start, end: direct.end };
  if (/上午/.test(raw)) return { start: '09:00', end: '11:00' };
  if (/下午/.test(raw)) return { start: '14:00', end: '16:00' };
  if (/晚上|晚/.test(raw)) return { start: '19:00', end: '21:00' };
  return null;
}

/**
 * 超强高校考试表班级匹配器：
 * - 普通子串与粘连班级号（如 "25218032521804;" 命中 "2521804"）
 * - 简写区间（如 "2421801-10"、"2421801-21"、"2626901-3"）
 * - 教务手打多零笔误区间（如 "24218011-21" 修正为 2421811-2421821）
 * - 拆半班区间（如 "2422101-2（前半）"、"2422102（后半）-3"）
 */
export function matchExamClassCell(classCell: string, token: string): boolean {
  const q = token.trim().toLowerCase();
  if (!q) return true;
  if (matchClassToken(classCell, q)) return true;

  // Strip parenthetical annotations inside ranges like "2422102（后半）-3" -> "2422102-3"
  const deParen = classCell.replace(/[（(][^）)]*[）)]/g, '');
  if (deParen !== classCell && matchClassToken(deParen, q)) return true;

  // Handle typo with an extra leading zero in 8-digit class start like "24218011-21" when query is 7-digit "2421815"
  if (/^\d{6,9}$/.test(q)) {
    const qNum = Number(q);
    const typoRangeRe = /(\d{7,10})\s*[-~至到—–]\s*(\d{1,4})/g;
    let m: RegExpExecArray | null;
    while ((m = typoRangeRe.exec(deParen)) !== null) {
      const sRaw = m[1];
      const eRaw = m[2];
      // e.g. sRaw="24218011" (len 8), q="2421815" (len 7): prefix "24218" + "0" + "11" -> try dropping the '0' at pos len-3
      if (sRaw.length === q.length + 1) {
        const prefix = q.slice(0, q.length - 2);
        if (sRaw.startsWith(prefix + '0')) {
          const fixedStart = prefix + sRaw.slice(prefix.length + 1);
          const fixedEnd =
            eRaw.length < fixedStart.length
              ? fixedStart.slice(0, fixedStart.length - eRaw.length) + eRaw
              : eRaw;
          if (fixedStart.length === q.length && fixedEnd.length === q.length) {
            if (qNum >= Number(fixedStart) && qNum <= Number(fixedEnd)) return true;
          }
        }
      }
    }
  }

  return false;
}

function cleanExamCourseName(raw: string): string {
  return raw.replace(/[*★☆]+/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeCourseKey(raw: string): string {
  return cleanExamCourseName(raw)
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
    .toLowerCase();
}

function extractCourseFromExamBanner(line: string): string {
  const cleaned = line.replace(/\s*\(跨\d+行(?:×\d+列)?\)\s*|\s*\(跨\d+列\)\s*/g, '').trim();
  const book = cleaned.match(/《([^》]+)》/);
  if (book && book[1].trim()) {
    return cleanExamCourseName(book[1]);
  }
  const beforeArrange = cleaned.match(/^(.+?)(?:期末|期中|补考|重修|公共课)?考试安排/);
  if (beforeArrange) {
    const cand = beforeArrange[1]
      .replace(/^第\s*\d+\s*场\s*/, '')
      .replace(/[《》【】（）()]/g, '')
      .trim();
    // Skip college/semester umbrella titles like "软件学院2026-2027学年第一学期第18周"
    if (
      cand.length >= 2 &&
      cand.length <= 40 &&
      !/学院|学年|学期|第\s*\d+\s*周|公共课|全校|校区|校园/.test(cand)
    ) {
      return cleanExamCourseName(cand);
    }
  }
  return '';
}

function extractCourseFromSheetName(sheetName: string): string {
  const stripped = sheetName
    .replace(/^第\s*\d+\s*[场周]\s*/, '')
    .replace(/考试安排表?$/, '')
    .trim();
  if (!stripped || /^(?:sheet\d*|课程|总表|汇总)$/i.test(stripped)) return '';
  return cleanExamCourseName(stripped);
}

function stripMarkdownBannerNoise(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
    return trimmed
      .slice(1, -1)
      .split('|')
      .map((c) => c.replace(/\s*\(跨\d+行(?:×\d+列)?\)\s*|\s*\(跨\d+列\)\s*/g, '').trim())
      .filter((c) => c && c !== '-' && c !== '↑')
      .join(' ')
      .trim();
  }
  return trimmed.replace(/\t+/g, ' ').trim();
}

function isExamTimeBannerText(text: string): boolean {
  const clean = stripMarkdownBannerNoise(text);
  if (!clean || clean.length > 260) return false;
  if (/^(?:考务办|考务人员|巡视|流动监考|放音)/.test(clean)) return false;
  if (/(?:考试时间|考试日期|开考时间)\s*[:：]/.test(clean) && hasTemporalHint(clean)) {
    return true;
  }
  return false;
}

function isExamSectionTitleText(text: string): boolean {
  const clean = stripMarkdownBannerNoise(text);
  if (!clean || clean.length > 220) return false;
  return /考试安排表?|考试日程/.test(clean) && !isTableHeaderLine(text);
}

/**
 * 快速判断一份多工作表 Excel 是否属于学院考试安排总表（兼容两类版式）：
 * 1) 列式考试表：表头同时含「考试时间」和「课程名称/科目」列；
 * 2) 横幅式公共课/统考表：表格上方横幅行写「《课程名》考试安排」与「考试时间：...」，下方表头含「班级」与「地点/考场/教室」列。
 * （注意排除 94 列教务专业课总表这类带有空「期末考试时间/地点」列但本质是上课课表的宽表）
 */
export function isStructuredExamWorkbook(sheets: ExcelSheetData[]): boolean {
  let examSheetHits = 0;
  for (const sheet of sheets) {
    if (/成绩登记|方向人数|补修|延长学年/.test(sheet.name)) continue;
    let sawExamBanner = false;
    let sawBannerTime = false;
    for (let r = 0; r < Math.min(12, sheet.rows.length); r++) {
      const row = sheet.rows[r];
      // Wide academic timetable exports have "上课时间" + dozens of teaching-task columns; never misclassify them as exam workbooks
      const looksLikeWideTimetable =
        row.length >= 25 && row.some((c) => /^上课时间$/.test(c));
      if (looksLikeWideTimetable) break;

      const joinedLine = row.filter(Boolean).join(' ');
      if (/考试安排|期末考试|期中考试|补考安排|重修考试/.test(joinedLine)) {
        sawExamBanner = true;
      }
      if (isExamTimeBannerText(joinedLine)) {
        sawBannerTime = true;
      }

      const timeIdx = row.findIndex((c) => /^考试时间$/.test(c));
      const courseIdx = row.findIndex((c) => /^(?:课程名称|科目)$/.test(c));
      const hasVenue = row.some((c) => /考试地点|考场|考试形式/.test(c));
      if (timeIdx >= 0 && courseIdx >= 0 && hasVenue) {
        // Verify at least 1 data row below actually carries an exam time & course name
        let hasRealExamRow = false;
        for (let dr = r + 1; dr < Math.min(r + 25, sheet.rows.length); dr++) {
          const dRow = sheet.rows[dr];
          const tVal = (dRow[timeIdx] || '').trim();
          const cVal = (dRow[courseIdx] || '').trim();
          if (tVal && cVal && !/^课程名称$/.test(cVal)) {
            hasRealExamRow = true;
            break;
          }
        }
        if (hasRealExamRow) {
          examSheetHits += 1;
          break;
        }
      }

      // Banner-style unified/public exam table (e.g. Row 1: 《高等数学》考试安排, Row 2: 考试时间：..., Row 3: 序号|班级|专业|人数|地点...)
      const clazzIdx = row.findIndex((c) => /^(?:班级|教学班组成|考生班级|考试班级|专业班级)$/.test(c));
      const locIdx = row.findIndex((c) => /^(?:考试地点|考场|教室|地点)$/.test(c));
      if ((sawBannerTime || (sawExamBanner && /第\s*\d+\s*场/.test(sheet.name))) && (clazzIdx >= 0 || courseIdx >= 0) && locIdx >= 0) {
        let hasRealBannerRow = false;
        for (let dr = r + 1; dr < Math.min(r + 25, sheet.rows.length); dr++) {
          const dRow = sheet.rows[dr];
          const primaryVal = (clazzIdx >= 0 ? dRow[clazzIdx] : dRow[courseIdx])?.trim() || '';
          const locVal = (dRow[locIdx] || '').trim();
          if (primaryVal && locVal && !/^(?:班级|课程名称)$/.test(primaryVal)) {
            hasRealBannerRow = true;
            break;
          }
        }
        if (hasRealBannerRow) {
          examSheetHits += 1;
          break;
        }
      }
    }
  }
  return examSheetHits >= 1;
}

/**
 * 高精度解析学院多工作表《考试安排总表》Excel：
 * 1) 扫描全部「第N周」或「第N场」考试安排工作表（兼容列式考试表、横幅式公共课统考表、单 Sheet 内多校区/多科目子表、纵向合并时间列、粘连/区间/手打笔误班级号）
 * 2) 同步扫描「课程」总表中的公共课考试时间（如第19周周三下午/周五上午/周五下午），补全分周专业课表里不含的公共课考试！
 * 3) 自动跳过成绩登记表/方向人数统计表等非考试日程工作表。
 */
export function parseStructuredExamWorkbook(
  sheets: ExcelSheetData[],
  settings: TimetableSettings,
  options?: {
    filterKeyword?: string;
    onlyMatchMyCourses?: boolean;
    myCourses?: CourseItem[];
  },
): {
  exams: ExamDraft[];
  totalBeforeFilter: number;
  examSheetsScanned: number;
  publicCourseSheetUsed: boolean;
  warnings: string[];
} {
  const extractedQuery = extractSearchTokens(options?.filterKeyword || '');
  const classCodes = extractedQuery.classCodes;
  const nonClassTokens = extractedQuery.tokens.filter((t) => !classCodes.includes(t));
  const myCourseKeys = new Set(
    (options?.myCourses || []).map((c) => normalizeCourseKey(c.name)).filter((k) => k.length >= 2),
  );

  const allParsed: Array<ExamDraft & { campus?: string; major?: string; teacher?: string }> = [];
  let examSheetsScanned = 0;
  let publicCourseSheetUsed = false;

  // 1. Parse all weekly / session exam sheets (e.g. 第8周 .. 第19周, or 第1场 高等数学 .. 第7场 线性代数)
  for (const sheet of sheets) {
    if (/成绩登记|方向人数|补修|延长学年/.test(sheet.name)) continue;
    const rows = sheet.rows;
    const sheetWeekFallback = parseWeekNumber(sheet.name);
    const sheetCourseFallback = extractCourseFromSheetName(sheet.name);

    let activeCols: {
      mode: 'column' | 'banner';
      time: number;
      course: number;
      major: number;
      clazz: number;
      teacher: number;
      form: number;
      loc: number;
      note: number;
    } | null = null;
    let currentCampus = '';
    let sectionCourseName = '';
    let sectionTimeText = '';
    let lastTimeText = '';
    let sheetHit = false;

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const joinedLine = row.filter(Boolean).join(' ');
      if (!joinedLine) continue;

      // Capture exam time banner row (e.g. "考试时间：2027 年 1月 13 日（第19周 周三）下午 14:30--16:30，请按时参加！")
      if (isExamTimeBannerText(joinedLine)) {
        sectionTimeText = joinedLine;
        lastTimeText = joinedLine;
        continue;
      }

      // Capture section title / campus / course banner (e.g. "《马克思主义基本原理》考试安排（福临校园）")
      if (/考试安排/.test(joinedLine) && row.filter(Boolean).length <= 3 && !row.some((c) => /^(?:班级|课程名称)$/.test(c))) {
        const campusMatch = joinedLine.match(/[（(]([^）)]*(?:校园|校区))[）)]/);
        if (campusMatch) {
          currentCampus = campusMatch[1].trim();
        }
        const extractedCourse = extractCourseFromExamBanner(joinedLine);
        if (extractedCourse) {
          sectionCourseName = extractedCourse;
        }
        // A new sub-table banner resets active table columns so previous footers/rows never bleed across sections
        activeCols = null;
        if (hasTemporalHint(joinedLine)) {
          sectionTimeText = joinedLine;
        } else {
          sectionTimeText = '';
        }
        lastTimeText = '';
        continue;
      }

      // Detect table header row (may appear multiple times per sheet for different campuses or courses)
      const timeIdx = row.findIndex((c) => /^考试时间$/.test(c));
      const courseIdx = row.findIndex((c) => /^(?:课程名称|科目)$/.test(c));
      const clazzIdx = row.findIndex((c) => /^(?:班级|教学班组成|考生班级|考试班级|专业班级)$/.test(c));
      const locIdx = row.findIndex((c) => /^(?:考试地点|考场|教室|地点)$/.test(c));

      if (timeIdx >= 0 && courseIdx >= 0) {
        activeCols = {
          mode: 'column',
          time: timeIdx,
          course: courseIdx,
          major: row.findIndex((c) => /^专业$/.test(c)),
          clazz: clazzIdx,
          teacher: row.findIndex((c) => /任课老师|任课教师|教师/.test(c) && !/监考/.test(c)),
          form: row.findIndex((c) => /考试形式|考试方式/.test(c)),
          loc: row.findIndex((c) => /考试地点|考场|教室|^地点$/.test(c)),
          note: row.findIndex((c) => /^备注$/.test(c)),
        };
        lastTimeText = '';
        sheetHit = true;
        continue;
      }

      // Banner-style sub-table header (no 考试时间 column; time/course come from banner rows above)
      if (
        (clazzIdx >= 0 || courseIdx >= 0) &&
        locIdx >= 0 &&
        (sectionTimeText || sectionCourseName)
      ) {
        activeCols = {
          mode: 'banner',
          time: timeIdx,
          course: courseIdx,
          major: row.findIndex((c) => /^专业$/.test(c)),
          clazz: clazzIdx,
          teacher: row.findIndex((c) => /任课老师|任课教师/.test(c)),
          form: row.findIndex((c) => /考试形式|考试方式/.test(c)),
          loc: locIdx,
          note: row.findIndex((c) => /^备注$/.test(c)),
        };
        lastTimeText = sectionTimeText;
        sheetHit = true;
        continue;
      }

      if (!activeCols) continue;
      if (/^(?:考务办|考务人员|巡视|流动监考|放音|备注[:：]|说明[:：]|无考试)/.test(joinedLine)) {
        lastTimeText = '';
        continue;
      }

      const rawCourse =
        activeCols.course >= 0
          ? (row[activeCols.course] || '').trim()
          : sectionCourseName || sheetCourseFallback;
      if (!rawCourse || /^(?:课程名称|科目)$/.test(rawCourse)) continue;

      const major = activeCols.major >= 0 ? (row[activeCols.major] || '').trim() : '';
      const clazz = activeCols.clazz >= 0 ? (row[activeCols.clazz] || '').trim() : '';
      const teacher = activeCols.teacher >= 0 ? (row[activeCols.teacher] || '').trim() : '';
      const form = activeCols.form >= 0 ? (row[activeCols.form] || '').trim() : '';
      const loc = activeCols.loc >= 0 ? (row[activeCols.loc] || '').trim() : '';
      const rowNote = activeCols.note >= 0 ? (row[activeCols.note] || '').trim() : '';

      // In banner mode, every valid exam row must have a class or venue (skip trailing empty/summary rows)
      if (activeCols.mode === 'banner') {
        if ((!clazz && activeCols.course < 0) || /^(?:班级|教学班组成|考生班级|序号)$/.test(clazz)) {
          continue;
        }
        if (!loc && !clazz) continue;
      }

      const rawTime = activeCols.time >= 0 ? (row[activeCols.time] || '').trim() : '';
      const timeText = rawTime || lastTimeText || sectionTimeText;
      if (rawTime) lastTimeText = rawTime;

      const examDate = parseExplicitDate(timeText, settings);
      const weekNumber = parseWeekNumber(timeText) || sheetWeekFallback;
      const dayOfWeek = parseDayOfWeek(timeText);
      const clock = parseExamClockRangeTolerant(timeText);

      const noteParts = [
        form,
        rowNote,
        teacher ? `任课:${teacher}` : '',
        currentCampus,
        sheet.name ? `表:${sheet.name}` : '',
      ].filter(Boolean);

      const resolved = resolveExamDateFields(
        {
          courseName: cleanExamCourseName(rawCourse),
          weekNumber,
          dayOfWeek,
          examDate,
          startTime: clock?.start || null,
          endTime: clock?.end || null,
          location: loc,
          targetClass: [major, clazz].filter(Boolean).join(' · '),
          notes: noteParts.join(' · '),
          sourceSheet: sheet.name,
        },
        settings,
        allParsed.length,
      );

      allParsed.push({ ...resolved, campus: currentCampus, major, teacher });
    }

    if (sheetHit) examSheetsScanned += 1;
  }

  // 2. Also scan "课程" overview sheet for university-wide public exams (e.g. 列 H = "第19周周五下午")
  const proCourseKeys = new Set(allParsed.map((e) => normalizeCourseKey(e.courseName)));
  for (const sheet of sheets) {
    if (!/课程/.test(sheet.name)) continue;
    const rows = sheet.rows;
    let headerIdx = -1;
    let classCol = -1;
    let codeCol = -1;
    let nameCol = -1;
    let campusCol = -1;
    let teacherCol = -1;
    let examHintCol = -1;

    for (let r = 0; r < Math.min(5, rows.length); r++) {
      const row = rows[r];
      const nIdx = row.findIndex((c) => /^课程名称$/.test(c));
      const clIdx = row.findIndex((c) => /^(?:教学班组成|班级)$/.test(c));
      if (nIdx >= 0 && clIdx >= 0) {
        headerIdx = r;
        nameCol = nIdx;
        classCol = clIdx;
        codeCol = row.findIndex((c) => /^课程代码$/.test(c));
        campusCol = row.findIndex((c) => /^校区$/.test(c));
        teacherCol = row.findIndex((c) => /^教师名称|任课教师/.test(c));
        examHintCol = row.findIndex((c) => /课程材料负责人|考试时间|备注/.test(c));
        break;
      }
    }

    if (headerIdx === -1 || examHintCol === -1) continue;

    // First pass: map (courseCode + campus) -> public exam time note like "第19周周五下午"
    const publicExamTimeByGroup = new Map<string, string>();
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const hint = (row[examHintCol] || '').trim();
      if (!hint || !/第\s*\d{1,2}\s*周/.test(hint)) continue;
      // Ignore notes that only say "第16周考试" (which are professional courses already in weekly sheets)
      if (!/周[一二三四五六日天]|星期[一二三四五六日天]/.test(hint)) continue;
      const code = codeCol >= 0 ? (row[codeCol] || '').trim() : cleanExamCourseName(row[nameCol] || '');
      const campus = campusCol >= 0 ? (row[campusCol] || '').trim() : '';
      if (!code) continue;
      const key = `${code}|${campus}`;
      if (!publicExamTimeByGroup.has(key)) {
        publicExamTimeByGroup.set(key, hint);
      }
    }

    if (publicExamTimeByGroup.size === 0) continue;
    publicCourseSheetUsed = true;

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const rawName = (row[nameCol] || '').trim();
      const clazz = (row[classCol] || '').trim();
      if (!rawName || !clazz) continue;

      const cleanName = cleanExamCourseName(rawName);
      if (proCourseKeys.has(normalizeCourseKey(cleanName))) continue;

      const code = codeCol >= 0 ? (row[codeCol] || '').trim() : cleanName;
      const campus = campusCol >= 0 ? (row[campusCol] || '').trim() : '';
      const groupHint =
        publicExamTimeByGroup.get(`${code}|${campus}`) ||
        publicExamTimeByGroup.get(`${code}|`);
      if (!groupHint) continue;

      const teacher = teacherCol >= 0 ? (row[teacherCol] || '').trim() : '';
      const weekNumber = parseWeekNumber(groupHint);
      const dayOfWeek = parseDayOfWeek(groupHint);
      const clock = parseExamClockRangeTolerant(groupHint);

      const resolved = resolveExamDateFields(
        {
          courseName: cleanName,
          weekNumber,
          dayOfWeek,
          examDate: null,
          startTime: clock?.start || null,
          endTime: clock?.end || null,
          location: campus ? `${campus}（考场待教务通知）` : '考场待教务通知',
          targetClass: clazz,
          notes: `公共课统考（${groupHint}）${teacher ? ` · 任课:${teacher}` : ''}`,
          sourceSheet: `${sheet.name}·公共课`,
        },
        settings,
        allParsed.length,
      );

      allParsed.push({ ...resolved, campus, teacher });
    }
  }

  // 3. Apply intelligent filtering (class codes + non-class tokens + myCourses)
  let filtered = allParsed.filter((exam) => {
    if (classCodes.length > 0) {
      const classOk = classCodes.every((c) => matchExamClassCell(exam.targetClass, c));
      if (!classOk) return false;
    }

    if (options?.onlyMatchMyCourses && myCourseKeys.size > 0) {
      const ek = normalizeCourseKey(exam.courseName);
      const courseHit = Array.from(myCourseKeys).some(
        (mk) => mk === ek || mk.includes(ek) || ek.includes(mk),
      );
      if (!courseHit) return false;
    }

    if (extractedQuery.detectedWeek && exam.weekNumber !== extractedQuery.detectedWeek) {
      return false;
    }

    return true;
  });

  // Apply extra tokens (e.g. "软件工程", "大数据", "数据结构", "福临") cleanly without dropping rows lacking a major column
  for (const tok of nonClassTokens) {
    const low = tok.toLowerCase();

    // When a specific class code is already locked in and the token matches the `major` column
    // (e.g. "我是软件工程2521804班"), do not drop Sheet-1 public exams that have no `major` metadata.
    const matchesMajorColumn =
      classCodes.length > 0 &&
      filtered.some((exam) => exam.major && exam.major.toLowerCase().includes(low));

    const narrowed = filtered.filter((exam) => {
      if (matchesMajorColumn) {
        if (!exam.major) return true;
        return exam.major.toLowerCase().includes(low);
      }
      const hay = `${exam.courseName} ${exam.targetClass} ${exam.location} ${exam.notes} ${exam.sourceSheet || ''} ${exam.campus || ''} ${exam.major || ''}`.toLowerCase();
      return hay.includes(low) || matchExamClassCell(exam.targetClass, tok);
    });

    if (narrowed.length > 0 || classCodes.length === 0) {
      filtered = narrowed;
    }
  }

  // Deduplicate exact identical exams (same course + date + startTime + location)
  const seen = new Set<string>();
  const deduped: ExamDraft[] = [];
  for (const e of filtered) {
    const key = `${normalizeCourseKey(e.courseName)}|${e.examDate || e.weekNumber}|${e.startTime || ''}|${e.location}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(e);
    }
  }

  deduped.sort((a, b) => {
    const ad = a.examDate || `W${String(a.weekNumber || 99).padStart(2, '0')}`;
    const bd = b.examDate || `W${String(b.weekNumber || 99).padStart(2, '0')}`;
    if (ad !== bd) return ad.localeCompare(bd);
    return (a.startTime || '23:59').localeCompare(b.startTime || '23:59');
  });

  return {
    exams: deduped,
    totalBeforeFilter: allParsed.length,
    examSheetsScanned,
    publicCourseSheetUsed,
    warnings:
      deduped.length === 0
        ? ['未在考试安排总表中匹配到符合条件的考试，请检查班级号/专业关键词后重试。']
        : [],
  };
}

function isTableHeaderLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^\|[\s:|-]+\|$/.test(trimmed)) return false;
  if (/(?:考试时间|考试日期|开考时间)\s*[:：]|请按时参加/.test(trimmed)) return false;
  const headerWordHits = [
    /课程名称|科目|考试名称/,
    /考试时间|考试日期|周次/,
    /考场|考试地点|教室|地点/,
    /班级|教学班|专业|学院/,
    /任课|教师|考试形式|考试方式|序号/,
  ].filter((re) => re.test(trimmed)).length;
  return headerWordHits >= 2 && trimmed.length < 220;
}

function detectTimeColIndexFromLine(line: string): number {
  const trimmed = line.trim();
  const cols = trimmed.startsWith('|')
    ? trimmed
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim())
    : trimmed.split('\t').map((c) => c.trim());
  return cols.findIndex((c) => /考试时间|考试日期|日期|时间/.test(c));
}

function hasTemporalHint(cell: string): boolean {
  return /(?:\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}|\d{1,2}\s*月\s*\d{1,2}\s*日?|第\s*\d{1,2}\s*周|(?:星期|周)[一二三四五六日天]|\d{1,2}\s*[:：]\s*\d{2}|上午|下午|晚上)/.test(
    cell,
  );
}

/**
 * 针对超大整个学院 Excel/PDF 文本，在送给 AI 之前做智能行级预过滤（保留工作表标题 + 表头上方横幅/考试时间行 + 表头 + 命中关键词/班级区间的行），
 * 同时对 Markdown/TSV 中纵向合并留下的「↑」或空时间列自动继承上方有效考试时间，防止过滤后丢掉考试日期与时间！
 */
export function prefilterLargeExamText(
  rawText: string,
  filterKeyword: string,
  myCourses: CourseItem[],
  onlyMatchMyCourses: boolean,
  maxChars = 24000,
): { text: string; wasPrefiltered: boolean } {
  if (rawText.length <= maxChars) {
    return { text: rawText, wasPrefiltered: false };
  }

  const extracted = extractSearchTokens(filterKeyword || '');
  const classCodes = extracted.classCodes;
  const rawKeywords = filterKeyword
    .split(/[\s,，、;；/]+/)
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2 && !classCodes.includes(k));
  const nonClassKeywords = Array.from(
    new Set([...extracted.tokens.filter((t) => !classCodes.includes(t)), ...rawKeywords]),
  );
  const courseKeywords = onlyMatchMyCourses
    ? myCourses.map((c) => c.name.trim().toLowerCase()).filter((k) => k.length >= 2)
    : [];

  if (classCodes.length === 0 && nonClassKeywords.length === 0 && courseKeywords.length === 0) {
    return { text: rawText.slice(0, maxChars), wasPrefiltered: true };
  }

  const lines = rawText.split(/\r?\n/);
  const kept: string[] = [];
  let pendingSheetHeading: string | null = null;
  let pendingBannerLines: string[] = [];
  let pendingTableHeader: string[] = [];
  let activeTimeCol = -1;
  let lastTimeValue = '';

  const flushContext = () => {
    if (pendingSheetHeading) {
      kept.push(pendingSheetHeading);
      pendingSheetHeading = null;
    }
    if (pendingBannerLines.length > 0) {
      kept.push(...pendingBannerLines);
      pendingBannerLines = [];
    }
    if (pendingTableHeader.length > 0) {
      kept.push(...pendingTableHeader);
      pendingTableHeader = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    // 1. Sheet / page headings (=== 工作表: 第18周 === or ### 工作表：第18周)
    if (/^(?:===|#{1,4}\s)/.test(trimmed)) {
      pendingSheetHeading = line;
      pendingBannerLines = [];
      pendingTableHeader = [];
      activeTimeCol = -1;
      lastTimeValue = '';
      continue;
    }

    // 2. Markdown divider row right after header
    if (/^\|[\s:|-]+\|$/.test(trimmed)) {
      if (pendingTableHeader.length === 1) {
        pendingTableHeader.push(line);
      }
      continue;
    }

    // 3. Exam time banner row ABOVE a table (e.g. "| 考试时间：2027 年 1月 13 日（第19周 周三）下午 14:30--16:30，请按时参加！ (跨9列) |")
    if (isExamTimeBannerText(trimmed)) {
      if (pendingBannerLines[pendingBannerLines.length - 1] !== line) {
        pendingBannerLines.push(line);
        if (pendingBannerLines.length > 4) pendingBannerLines.shift();
      }
      lastTimeValue = stripMarkdownBannerNoise(trimmed);
      continue;
    }

    // 4. Section title banner row (e.g. "| 《马克思主义基本原理》考试安排（福临校园） (跨9列) |")
    if (isExamSectionTitleText(trimmed)) {
      pendingBannerLines = [line];
      pendingTableHeader = [];
      activeTimeCol = -1;
      lastTimeValue = '';
      continue;
    }

    // 5. Table header row
    if (isTableHeaderLine(trimmed)) {
      pendingTableHeader = [line];
      activeTimeCol = detectTimeColIndexFromLine(trimmed);
      lastTimeValue = '';
      continue;
    }

    // 6. Track vertical merged time cell & backfill ↑ / empty time column before matching
    let effectiveLine = line;
    if (activeTimeCol >= 0 && trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      if (cells.length > activeTimeCol) {
        const rawTimeCell = cells[activeTimeCol];
        if (rawTimeCell === '↑' || rawTimeCell === '-' || rawTimeCell === '') {
          if (lastTimeValue) {
            cells[activeTimeCol] = lastTimeValue;
            effectiveLine = `| ${cells.join(' | ')} |`;
          }
        } else if (hasTemporalHint(rawTimeCell)) {
          lastTimeValue = rawTimeCell.replace(/\s*\(跨\d+行(?:×\d+列)?\)\s*$/, '').trim();
        }
      }
    } else if (activeTimeCol >= 0 && line.includes('\t')) {
      const cells = line.split('\t');
      if (cells.length > activeTimeCol) {
        const rawTimeCell = (cells[activeTimeCol] || '').trim();
        if (!rawTimeCell || rawTimeCell === '↑') {
          if (lastTimeValue) {
            cells[activeTimeCol] = lastTimeValue;
            effectiveLine = cells.join('\t');
          }
        } else if (hasTemporalHint(rawTimeCell)) {
          lastTimeValue = rawTimeCell;
        }
      }
    }

    // 7. Match against class codes (range-aware), non-class keywords, or user's courses
    const lower = effectiveLine.toLowerCase();
    const classMatched =
      classCodes.length > 0 && classCodes.every((code) => matchExamClassCell(effectiveLine, code));
    const keywordMatched =
      classCodes.length === 0 &&
      nonClassKeywords.length > 0 &&
      nonClassKeywords.some((k) => lower.includes(k));
    const courseMatched =
      courseKeywords.length > 0 &&
      (classCodes.length === 0 && nonClassKeywords.length === 0
        ? courseKeywords.some((k) => lower.includes(k))
        : false);

    if (classMatched || keywordMatched || courseMatched) {
      flushContext();
      kept.push(effectiveLine);
    }
  }

  const joined = kept.join('\n');
  return {
    text: joined.length > 0 ? joined.slice(0, maxChars) : rawText.slice(0, maxChars),
    wasPrefiltered: true,
  };
}

/**
 * 本地规则自动提取考试安排（支持 TSV/Excel 表格、CSV、PDF 提取文本和自由通知文本）
 */
export function parseExamsLocally(
  rawText: string,
  settings: TimetableSettings,
  options?: {
    filterKeyword?: string;
    onlyMatchMyCourses?: boolean;
    myCourses?: CourseItem[];
  },
): ExamParseResult {
  const allRawLines = rawText
    .split(/\r?\n/)
    .map((l) => (l.includes('\t') ? l.replace(/\r$/, '') : l.trim()))
    .filter((l) => l.trim().length > 1);
  const lines = allRawLines.filter((l) => !/^===/.test(l.trim()));

  if (lines.length === 0) {
    return { exams: [], warnings: ['输入内容为空'] };
  }

  const extractedQuery = extractSearchTokens(options?.filterKeyword || '');
  const classCodes = extractedQuery.classCodes;
  const filterKeywords =
    classCodes.length > 0
      ? extractedQuery.tokens.filter((t) => !classCodes.includes(t)).map((k) => k.toLowerCase())
      : (options?.filterKeyword || '')
          .split(/[\s,，、;；/]+/)
          .map((k) => k.trim().toLowerCase())
          .filter(Boolean);
  const myCourseNames = (options?.myCourses || [])
    .map((c) => c.name.trim().toLowerCase())
    .filter((n) => n.length >= 2);

  // Detect tabular delimiter (tab or comma)
  const sampleFirst = lines.slice(0, 12);
  const tabCount = sampleFirst.filter((l) => l.includes('\t')).length;
  const commaCount = sampleFirst.filter((l) => l.split(',').length >= 4).length;
  const delimiter = tabCount >= 2 ? '\t' : commaCount >= 2 ? ',' : null;

  const rawDrafts: ExamDraft[] = [];

  if (delimiter) {
    let headerIdx = -1;
    let headers: string[] = [];
    for (let i = 0; i < Math.min(12, allRawLines.length); i++) {
      const cols = allRawLines[i].split(delimiter).map((c) => c.trim().replace(/^["']|["']$/g, ''));
      if (
        cols.some((c) => /课程|科目|考试名称/.test(c)) ||
        (cols.some((c) => /^(?:班级|教学班组成|考生班级|专业班级)$/.test(c)) &&
          cols.some((c) => /^(?:考试地点|考场|教室|地点)$/.test(c)))
      ) {
        headerIdx = i;
        headers = cols;
        break;
      }
    }

    const findCol = (re: RegExp, fallback: number, hdrs = headers) => {
      if (hdrs.length === 0) return fallback;
      const idx = hdrs.findIndex((h) => re.test(h));
      return idx >= 0 ? idx : -1;
    };

    let colCourse = findCol(/课程|科目|考试名称|名称/, headerIdx >= 0 ? -1 : 0);
    let colWeek = findCol(/周次|第几周|考试周/, -1);
    let colDay = findCol(/星期|周几/, -1);
    let colDate = findCol(/日期|考试日期/, -1);
    let colTime = findCol(/时间|节次|时段/, -1);
    let colLoc = findCol(/考场|教室|地点|场地/, -1);
    let classCols =
      headerIdx >= 0
        ? headers
            .map((h, i) => (/班级|专业|学院|年级|考生|教学班/.test(h) ? i : -1))
            .filter((i) => i >= 0 && i !== colCourse)
        : [];
    let colNote = findCol(/形式|方式|备注|闭卷|开卷|座/, -1);

    let lastTimeText = '';
    let lastDateText = '';
    let lastWeekText = '';
    let bannerCourseName = '';
    let bannerTimeText = '';
    let sheetCourseFallback = '';

    allRawLines.forEach((line, idx) => {
      const trimmed = line.trim();
      const sheetMatch = trimmed.match(/^===\s*工作表[:：]\s*(.+?)\s*===$/);
      if (sheetMatch) {
        sheetCourseFallback = extractCourseFromSheetName(sheetMatch[1]);
        bannerCourseName = '';
        bannerTimeText = '';
        lastTimeText = '';
        lastDateText = '';
        lastWeekText = '';
        return;
      }

      const cols = line.split(delimiter).map((c) => c.trim().replace(/^["']|["']$/g, ''));
      const fullLine = cols.filter(Boolean).join(' ');
      if (!fullLine) return;

      if (isExamTimeBannerText(fullLine)) {
        bannerTimeText = fullLine;
        lastTimeText = fullLine;
        return;
      }
      if (/考试安排表?/.test(fullLine) && cols.filter(Boolean).length <= 3) {
        const extractedCourse = extractCourseFromExamBanner(fullLine);
        if (extractedCourse) bannerCourseName = extractedCourse;
        bannerTimeText = hasTemporalHint(fullLine) ? fullLine : '';
        lastTimeText = '';
        lastDateText = '';
        lastWeekText = '';
        return;
      }

      // Dynamic sub-table header update
      if (
        idx === headerIdx ||
        (cols.some((c) => /^(?:课程名称|科目|班级|教学班组成)$/.test(c)) &&
          cols.some((c) => /^(?:考试时间|考试地点|考场|教室|地点)$/.test(c)))
      ) {
        headers = cols;
        colCourse = findCol(/课程|科目|考试名称|名称/, -1, headers);
        colWeek = findCol(/周次|第几周|考试周/, -1, headers);
        colDay = findCol(/星期|周几/, -1, headers);
        colDate = findCol(/日期|考试日期/, -1, headers);
        colTime = findCol(/时间|节次|时段/, -1, headers);
        colLoc = findCol(/考场|教室|地点|场地/, -1, headers);
        classCols = headers
          .map((h, i) => (/班级|专业|学院|年级|考生|教学班/.test(h) ? i : -1))
          .filter((i) => i >= 0 && i !== colCourse);
        colNote = findCol(/形式|方式|备注|闭卷|开卷|座/, -1, headers);
        lastTimeText = bannerTimeText;
        lastDateText = '';
        lastWeekText = '';
        return;
      }

      if (cols.length < 2) return;
      if (/^(?:考务办|考务人员|巡视|流动监考|放音|注[:：])/.test(fullLine)) {
        lastTimeText = '';
        lastDateText = '';
        lastWeekText = '';
        return;
      }

      const courseName =
        (colCourse >= 0 ? cols[colCourse] : '') || bannerCourseName || sheetCourseFallback;
      if (!courseName || courseName.length < 2 || /^(序号|学院|班级|注[:：]|考务人员)/.test(courseName)) return;

      const rawTimeCell = colTime >= 0 ? (cols[colTime] || '').trim() : '';
      const rawDateCell = colDate >= 0 ? (cols[colDate] || '').trim() : '';
      const rawWeekCell = colWeek >= 0 ? (cols[colWeek] || '').trim() : '';

      const effectiveTimeCell =
        rawTimeCell && rawTimeCell !== '↑' && rawTimeCell !== '-'
          ? rawTimeCell
          : lastTimeText || bannerTimeText;
      if (rawTimeCell && rawTimeCell !== '↑' && rawTimeCell !== '-') lastTimeText = rawTimeCell;

      const effectiveDateCell =
        rawDateCell && rawDateCell !== '↑' && rawDateCell !== '-' ? rawDateCell : lastDateText;
      if (rawDateCell && rawDateCell !== '↑' && rawDateCell !== '-') lastDateText = rawDateCell;

      const effectiveWeekCell =
        rawWeekCell && rawWeekCell !== '↑' && rawWeekCell !== '-' ? rawWeekCell : lastWeekText;
      if (rawWeekCell && rawWeekCell !== '↑' && rawWeekCell !== '-') lastWeekText = rawWeekCell;

      const temporalCombined = [effectiveDateCell, effectiveTimeCell, effectiveWeekCell, fullLine]
        .filter(Boolean)
        .join(' ');

      const weekNum =
        (effectiveWeekCell ? parseWeekNumber(effectiveWeekCell) : null) ??
        parseWeekNumber(temporalCombined);
      const dayOfWeek =
        (colDay >= 0 ? parseDayOfWeek(cols[colDay] || '') : null) ??
        parseDayOfWeek(temporalCombined);
      const explicitDate =
        (effectiveDateCell ? parseExplicitDate(effectiveDateCell, settings) : null) ??
        (effectiveTimeCell ? parseExplicitDate(effectiveTimeCell, settings) : null) ??
        parseExplicitDate(fullLine, settings);
      const clock =
        (effectiveTimeCell ? parseExamClockRangeTolerant(effectiveTimeCell) : null) ??
        parseExamClockRangeTolerant(fullLine);

      let location = colLoc >= 0 ? cols[colLoc] || '' : '';
      if (!location) {
        const locCol = cols.find((c) =>
          c !== courseName && /(?:教|楼|室|机房|实验|馆|阶梯|[A-Za-z]\d{2,4}|\d+-\d{3})/.test(c),
        );
        if (locCol) location = locCol;
      }

      const targetClass = Array.from(
        new Set(classCols.map((ci) => cols[ci]).filter((v) => v && v.length > 0)),
      ).join(' · ');
      const notes = colNote >= 0 ? cols[colNote] || '' : '';

      if (colCourse < 0 && !targetClass && !location) return;
      if (!weekNum && !explicitDate && !clock && !location) return;

      rawDrafts.push(
        resolveExamDateFields(
          {
            courseName,
            weekNumber: weekNum,
            dayOfWeek,
            examDate: explicitDate,
            startTime: clock?.start || null,
            endTime: clock?.end || null,
            location,
            targetClass,
            notes,
          },
          settings,
          idx,
        ),
      );
    });
  } else {
    // Free-text line-by-line exam notice parser
    lines.forEach((line, idx) => {
      const weekNum = parseWeekNumber(line);
      const dayOfWeek = parseDayOfWeek(line);
      const explicitDate = parseExplicitDate(line, settings);
      const clock = extractClockRange(line);

      if (!weekNum && !explicitDate && !clock) return;

      // Clean recognized temporal fragments to extract course name, location, class, form
      let rest = line
        .replace(/^\d+[.、)\s]+/, '')
        .replace(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g, ' ')
        .replace(/\d{1,2}月\d{1,2}日?/g, ' ')
        .replace(/第?\d{1,2}\s*周/g, ' ')
        .replace(/(?:星期|周)[一二三四五六日天1-7]/g, ' ')
        .replace(clock ? clock.rawMatch : '', ' ')
        .replace(/上午|下午|晚上/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const tokens = rest.split(/[\s|/｜,，]+/).filter(Boolean);
      let location = '';
      let targetClass = '';
      let notes = '';
      const nameParts: string[] = [];

      for (const tok of tokens) {
        if (!location && /(?:考场|教室|教\d|实验楼|软件楼|机房|阶梯|[A-Za-z]\d{2,4}|\d+-\d{3})/.test(tok)) {
          location = tok.replace(/^(?:考场|教室|地点)[:：]?/, '');
        } else if (!targetClass && /(?:班|软件工程|计算机|计科|软工|学院|\d{6,})/.test(tok)) {
          targetClass = tok.replace(/^(?:班级|专业|学院)[:：]?/, '');
        } else if (/(?:闭卷|开卷|机考|上机|笔试|答辩|论文)/.test(tok)) {
          notes = notes ? `${notes} ${tok}` : tok;
        } else {
          nameParts.push(tok.replace(/^[《【]|([》】])$/g, ''));
        }
      }

      const courseName = nameParts.join(' ').trim();
      if (!courseName) return;

      rawDrafts.push(
        resolveExamDateFields(
          {
            courseName,
            weekNumber: weekNum,
            dayOfWeek,
            examDate: explicitDate,
            startTime: clock?.start || null,
            endTime: clock?.end || null,
            location,
            targetClass,
            notes,
          },
          settings,
          idx,
        ),
      );
    });
  }

  // Apply optional class/college filter & course matching
  let filtered = rawDrafts;
  if (classCodes.length > 0) {
    filtered = filtered.filter((e) =>
      classCodes.every((code) => matchExamClassCell(e.targetClass, code)),
    );
  }
  if (filterKeywords.length > 0) {
    const narrowed = filtered.filter((e) => {
      const hay = `${e.courseName} ${e.targetClass} ${e.location} ${e.notes}`.toLowerCase();
      return filterKeywords.some((k) => hay.includes(k) || matchExamClassCell(e.targetClass, k));
    });
    if (narrowed.length > 0 || classCodes.length === 0) {
      filtered = narrowed;
    }
  }
  if (options?.onlyMatchMyCourses && myCourseNames.length > 0) {
    filtered = filtered.filter((e) => {
      const cn = e.courseName.toLowerCase();
      return myCourseNames.some((my) => my.includes(cn) || cn.includes(my));
    });
  }

  // Sort chronologically
  filtered.sort((a, b) => {
    const ad = a.examDate || `9999-${String(a.weekNumber || 99).padStart(2, '0')}`;
    const bd = b.examDate || `9999-${String(b.weekNumber || 99).padStart(2, '0')}`;
    if (ad !== bd) return ad.localeCompare(bd);
    return (a.startTime || '23:59').localeCompare(b.startTime || '23:59');
  });

  return {
    exams: filtered,
    warnings:
      filtered.length === 0
        ? [
            rawDrafts.length > 0
              ? `共识别到 ${rawDrafts.length} 条考试，但全部被当前筛选条件过滤掉了，可以放宽筛选词或取消勾选「仅匹配我课表课程」。`
              : '本地规则未能直接提取考试记录，建议使用「AI 智能识别考试」来解析复杂 PDF / Excel / Word / 截图。',
          ]
        : [],
  };
}

export { examsToTaskInputs } from './aiActionMutations.ts';

export const SAMPLE_SOFTWARE_COLLEGE_EXAMS = `学院,专业班级,课程名称,考试周次,星期,考试时间,考场,考试形式
软件学院,软件工程 2521804,数据结构与算法,第18周,周二,09:00-11:00,教3-204,闭卷
软件学院,软件工程 2521804,Java Web 应用开发,第18周,周四,14:30-16:30,软件楼机房B302,机考
软件学院,软件工程 2521804,数据库系统原理,第19周,周一,09:00-11:00,教1-405,闭卷
软件学院,软件工程 2521804,大学英语,第19周,周三,14:30-16:30,外语楼305,闭卷
软件学院,计算机科学 2521901,操作系统原理,第19周,周五,09:00-11:00,教2-301,闭卷
软件学院,人工智能 2521702,机器学习基础,第18周,周五,14:30-16:30,教4-102,开卷`;
