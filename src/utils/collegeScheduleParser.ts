import { WEEKDAY_NAMES_MON, type CourseItem, type WeekParity } from '../types';
import type { ExcelSheetData, ExtractedDocument } from './documentExtractor';
import { generateId, nowIso } from './id';
import { pickCourseColor } from './timetable';
import { parseWeeksExpression } from './timetableParser';

export interface CollegeCourseEntry {
  id: string;
  name: string;
  rawName?: string;
  code?: string;
  teacher: string;
  location: string;
  dayOfWeek: number; // 1..7
  startPeriod: number;
  endPeriod: number;
  startTime?: string;
  endTime?: string;
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
  classes: string;
  direction?: string;
  category: 'theory' | 'lab' | 'design' | 'other';
  sourceFile: string;
  sourceSheet?: string;
  notes: string;
  selected: boolean;
}

export interface UnscheduledCourseHint {
  id: string;
  name: string;
  teacher: string;
  weeksLabel: string;
  classes: string;
  direction?: string;
  sourceFile: string;
  notes: string;
  matchedInLabSheet: boolean;
}

export interface ParsedSourceSummary {
  fileName: string;
  formatLabel: string;
  detectedKind: 'lab-matrix' | 'wide-academic' | 'generic-doc' | 'image';
  sheetCount: number;
  parsedEntryCount: number;
  unscheduledCount: number;
  sampleClasses: string[];
  entries: CollegeCourseEntry[];
  unscheduledHints: UnscheduledCourseHint[];
  rawText: string;
  imageDataUrl?: string;
}

export interface SmartQueryCriteria {
  queryText: string;
  extraFilter?: string;
  weekFilter?: number | null;
}

const DAY_CN_MAP: Record<string, number> = {
  一: 1,
  周一: 1,
  星期一: 1,
  二: 2,
  周二: 2,
  星期二: 2,
  三: 3,
  周三: 3,
  星期三: 3,
  四: 4,
  周四: 4,
  星期四: 4,
  五: 5,
  周五: 5,
  星期五: 5,
  六: 6,
  周六: 6,
  星期六: 6,
  日: 7,
  天: 7,
  周日: 7,
  周天: 7,
  星期日: 7,
  星期天: 7,
};

function cleanCourseTitle(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/[*★☆]+/g, '')
    .replace(/[-－—]\d{3,4}$/, '')
    .trim();
}

function normalizeNameForLink(raw: string): string {
  return cleanCourseTitle(raw)
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
    .toLowerCase();
}

function parseDayCell(raw: string): number | null {
  const s = raw.replace(/\s+/g, '');
  if (DAY_CN_MAP[s]) return DAY_CN_MAP[s];
  const m = s.match(/(?:星期|周)?([一二三四五六日天])/);
  return m ? DAY_CN_MAP[m[1]] || null : null;
}

function parsePeriodCell(raw: string): { startPeriod: number; endPeriod: number } | null {
  const s = raw.replace(/\s+/g, '');
  const range = s.match(/(\d{1,2})\s*[-~至到]\s*(\d{1,2})/);
  if (range) {
    const sp = Math.max(1, Math.min(14, Number(range[1])));
    const ep = Math.max(sp, Math.min(14, Number(range[2])));
    return { startPeriod: sp, endPeriod: ep };
  }
  const single = s.match(/^(\d{1,2})$/);
  if (single) {
    const p = Math.max(1, Math.min(14, Number(single[1])));
    return { startPeriod: p, endPeriod: p };
  }
  return null;
}

/**
 * 将具体周次数组压缩为 { startWeek, endWeek, weekType, weeks? }
 */
function summarizeWeeksList(weekNums: number[]): {
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
} {
  const sorted = Array.from(new Set(weekNums.filter((w) => w >= 1 && w <= 30))).sort(
    (a, b) => a - b,
  );
  if (sorted.length === 0) {
    return { startWeek: 1, endWeek: 16, weekType: 'all' };
  }
  const startWeek = sorted[0];
  const endWeek = sorted[sorted.length - 1];

  const allContinuous: number[] = [];
  for (let w = startWeek; w <= endWeek; w++) allContinuous.push(w);
  if (allContinuous.length === sorted.length) {
    return { startWeek, endWeek, weekType: 'all' };
  }

  if (sorted.length >= 2) {
    const allOdd = sorted.every((w) => w % 2 === 1);
    const expectedOdd = allContinuous.filter((w) => w % 2 === 1);
    if (allOdd && expectedOdd.length === sorted.length) {
      return { startWeek, endWeek, weekType: 'odd' };
    }
    const allEven = sorted.every((w) => w % 2 === 0);
    const expectedEven = allContinuous.filter((w) => w % 2 === 0);
    if (allEven && expectedEven.length === sorted.length) {
      return { startWeek, endWeek, weekType: 'even' };
    }
  }

  return { startWeek, endWeek, weekType: 'all', weeks: sorted };
}

/**
 * 高校班级号智能匹配（支持区间缩写，如 2421801-807、2421818-21、2522102-103）
 */
export function matchClassToken(classText: string, token: string): boolean {
  const q = token.trim().toLowerCase();
  if (!q) return true;
  const text = classText.toLowerCase();
  if (text.includes(q)) return true;

  // Numeric range expansion for 5..10 digit class codes (e.g. 2421804 inside "2421801-807")
  if (/^\d{5,10}$/.test(q)) {
    const qNum = Number(q);
    const rangeRegex = /(\d{5,10})\s*[-~至到—–]\s*(\d{1,10})/g;
    let match: RegExpExecArray | null;
    while ((match = rangeRegex.exec(classText)) !== null) {
      const startStr = match[1];
      const endRaw = match[2];
      let endStr = endRaw;
      if (endRaw.length < startStr.length) {
        endStr = startStr.slice(0, startStr.length - endRaw.length) + endRaw;
      }
      if (startStr.length === q.length && endStr.length === q.length) {
        const sNum = Number(startStr);
        const eNum = Number(endStr);
        if (qNum >= sNum && qNum <= eNum) return true;
      }
    }
  }

  return false;
}

/**
 * 从用户输入的自然语言或简短关键词里提取核心搜索词
 * 例："我是软件工程2521804班，帮我查一下全部课表" -> ["2521804"]
 */
export function extractSearchTokens(rawInput: string): {
  tokens: string[];
  classCodes: string[];
  detectedWeek: number | null;
  looksNaturalLanguage: boolean;
} {
  const cleaned = rawInput.trim();
  if (!cleaned) {
    return { tokens: [], classCodes: [], detectedWeek: null, looksNaturalLanguage: false };
  }

  let detectedWeek: number | null = null;
  const weekMatch = cleaned.match(/第\s*(\d{1,2})\s*周/);
  if (weekMatch) {
    const w = Number(weekMatch[1]);
    if (w >= 1 && w <= 25) detectedWeek = w;
  }

  const classCodes = Array.from(new Set(cleaned.match(/(?<!\d)\d{6,9}(?!\d)/g) || []));

  const looksNaturalLanguage =
    cleaned.length >= 10 &&
    /[，,。？！?!]|帮我|查一下|查看|查询|我是|我的|课表|考试|导入|导进去|安排|所有|全部|有没有|什么课|哪个/.test(
      cleaned,
    );

  // Strip conversational filler phrases to isolate high-signal entity tokens
  const stripped = cleaned
    .replace(/第\s*\d{1,2}\s*周/g, ' ')
    .replace(/([\u4e00-\u9fa5])(\d{5,10})/g, '$1 $2')
    .replace(/(\d{5,10})\s*班?/g, ' $1 ')
    .replace(
      /(?:请|帮我把|帮我|帮忙|给我|查一下|查找|查看|查询|智能识别|识别|提取|列出|整理|准备|看看|我是|我的|本学期|这学期|下学期|所有|全部|理论课|实验课|课程设计|课设|考试安排表|考试安排|考试周|考场安排|考试时间|考试|考场|安排表|安排|课表|课程|排课|导入进去|导进去|导入|加进去|加进|加入|添加|自动|班的|班级|方向|同学|老师|一下|有没有|有哪些|什么课|在哪个|教室|机房|实验室|这份|这个|文件里|文件中的|文件|表格里|表里|里面|里的|日程里|清单里|日历里|内容|信息|进去|以及|还有|把我|把|都|或|和|的|吧|吗|呢|啊)/g,
      ' ',
    )
    .replace(/[，,。、；;：:！!？?（）()【】[\]""''\s]+/g, ' ')
    .trim();

  const rawTokens = stripped
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 || /^\d+$/.test(t));

  // If stripping removed everything (e.g. single-char query), fall back to original trimmed string
  const tokens = Array.from(new Set([...classCodes, ...rawTokens]));
  if (tokens.length === 0 && !looksNaturalLanguage) {
    tokens.push(cleaned);
  }

  return { tokens, classCodes, detectedWeek, looksNaturalLanguage };
}

function extractLabLocationFromSheet(sheet: ExcelSheetData, headerRowIdx: number): string {
  for (let r = 0; r < headerRowIdx; r++) {
    const joined = (sheet.rows[r] || []).filter(Boolean).join(' ');
    const locMatch = joined.match(
      /地点\s*[:：]\s*(.+?)(?=\s{2,}|制表|校核|审批|院领导|时间\s*[:：]|$)/,
    );
    if (locMatch && locMatch[1].trim()) {
      return locMatch[1].trim().replace(/\s+/g, ' ');
    }
  }
  return sheet.name.trim();
}

/**
 * 解析器 1：高校《实验教学安排表》多 Sheet 代码矩阵格式
 * 左侧：星期 | 节次 | 1 | 2 | ... | 18 （格内填代码 A1/B1/C2）
 * 右侧：代码 | 课程名称 | 周次 | 任课教师 | 班级 | 学时 | 人数 | 批次 | 情况说明
 */
function tryParseLabMatrixSheet(
  sheet: ExcelSheetData,
  fileName: string,
): CollegeCourseEntry[] | null {
  const rows = sheet.rows;
  let headerRowIdx = -1;
  let dayCol = -1;
  let periodCol = -1;
  let codeCol = -1;
  let nameCol = -1;
  let weekCols: Array<{ col: number; week: number }> = [];

  for (let r = 0; r < Math.min(8, rows.length); r++) {
    const row = rows[r];
    const dIdx = row.findIndex((c) => /^星期$/.test(c));
    const pIdx = row.findIndex((c) => /^节次$/.test(c));
    const cIdx = row.findIndex((c) => /^(?:课程)?代码$/.test(c));
    const nIdx = row.findIndex((c) => /^课程名称$/.test(c));
    if (dIdx >= 0 && pIdx >= 0 && cIdx >= 0 && nIdx >= 0) {
      const wCols: Array<{ col: number; week: number }> = [];
      for (let c = pIdx + 1; c < cIdx; c++) {
        const val = row[c]?.replace(/第|周/g, '').trim();
        if (/^\d{1,2}$/.test(val)) {
          const num = Number(val);
          if (num >= 1 && num <= 25) wCols.push({ col: c, week: num });
        }
      }
      if (wCols.length >= 6) {
        headerRowIdx = r;
        dayCol = dIdx;
        periodCol = pIdx;
        codeCol = cIdx;
        nameCol = nIdx;
        weekCols = wCols;
        break;
      }
    }
  }

  if (headerRowIdx === -1) return null;

  const header = rows[headerRowIdx];
  const findColAfterCode = (pattern: RegExp) => {
    for (let c = codeCol + 1; c < header.length; c++) {
      if (pattern.test(header[c])) return c;
    }
    return -1;
  };

  const dictWeeksCol = findColAfterCode(/^周次$/);
  const teacherCol = findColAfterCode(/教师|老师/);
  const classCol = findColAfterCode(/班级|教学班组成/);
  const batchCol = findColAfterCode(/^批次$/);
  const remarkCol = findColAfterCode(/说明|备注/);

  const location = extractLabLocationFromSheet(sheet, headerRowIdx);

  // Step 1: Build right-side dictionary (code -> course metadata)
  interface CodeMeta {
    code: string;
    rawName: string;
    cleanName: string;
    weeksText: string;
    teacher: string;
    classes: string;
    batch: string;
    remark: string;
  }
  const codeDict = new Map<string, CodeMeta>();

  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    const codeRaw = (row[codeCol] || '').trim().toUpperCase();
    const courseRaw = (row[nameCol] || '').trim();
    if (!codeRaw || !courseRaw) continue;
    if (/总学时|合计/.test(codeRaw)) continue;

    codeDict.set(codeRaw, {
      code: codeRaw,
      rawName: courseRaw,
      cleanName: cleanCourseTitle(courseRaw),
      weeksText: dictWeeksCol >= 0 ? (row[dictWeeksCol] || '').trim() : '',
      teacher: teacherCol >= 0 ? (row[teacherCol] || '').trim() : '',
      classes: classCol >= 0 ? (row[classCol] || '').trim() : '',
      batch: batchCol >= 0 ? (row[batchCol] || '').trim() : '',
      remark: remarkCol >= 0 ? (row[remarkCol] || '').trim() : '',
    });
  }

  if (codeDict.size === 0) return [];

  // Step 2: Scan left-side matrix (day × period × week columns)
  const slotMap = new Map<
    string,
    { code: string; dayOfWeek: number; startPeriod: number; endPeriod: number; weeks: Set<number> }
  >();

  let lastDay = 0;
  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    const parsedDay = parseDayCell(row[dayCol] || '');
    if (parsedDay) lastDay = parsedDay;
    const dayOfWeek = parsedDay || lastDay;
    const period = parsePeriodCell(row[periodCol] || '');
    if (!dayOfWeek || !period) continue;

    for (const { col, week } of weekCols) {
      const cellVal = (row[col] || '').trim();
      if (!cellVal) continue;
      // Support multiple codes in one cell like "A1/A2" or "A1, B1"
      const codes = cellVal
        .toUpperCase()
        .split(/[\s,，、/;；]+/)
        .map((s) => s.trim())
        .filter((s) => /^[A-Z]+\d+[A-Z]?$/.test(s));

      for (const code of codes) {
        const key = `${code}|${dayOfWeek}|${period.startPeriod}-${period.endPeriod}`;
        let rec = slotMap.get(key);
        if (!rec) {
          rec = {
            code,
            dayOfWeek,
            startPeriod: period.startPeriod,
            endPeriod: period.endPeriod,
            weeks: new Set<number>(),
          };
          slotMap.set(key, rec);
        }
        rec.weeks.add(week);
      }
    }
  }

  // Step 3: Materialize standard entries
  const entries: CollegeCourseEntry[] = [];
  for (const slot of slotMap.values()) {
    const meta = codeDict.get(slot.code);
    if (!meta) continue;

    const weekSummary = summarizeWeeksList(Array.from(slot.weeks));
    const isDesign = /课程设计|综合实训|课设/.test(meta.cleanName);
    const isTheory = /理论学时|理论课时/.test(meta.remark);
    const category: CollegeCourseEntry['category'] = isDesign
      ? 'design'
      : isTheory
        ? 'theory'
        : 'lab';

    const noteParts: string[] = [];
    if (meta.remark) noteParts.push(meta.remark);
    else if (!isDesign) noteParts.push('实验/机房课');
    if (meta.batch && meta.batch !== '1') noteParts.push(`${meta.batch}批次`);
    if (meta.rawName !== meta.cleanName) {
      const classSeq = meta.rawName.match(/[-－](\d{3,4})$/);
      if (classSeq) noteParts.push(`教学班${classSeq[1]}`);
    }

    entries.push({
      id: `lab-${fileName}-${sheet.name}-${slot.code}-${slot.dayOfWeek}-${slot.startPeriod}-${slot.endPeriod}-${weekSummary.startWeek}`,
      name: meta.cleanName,
      rawName: meta.rawName,
      code: meta.code,
      teacher: meta.teacher,
      location,
      dayOfWeek: slot.dayOfWeek,
      startPeriod: slot.startPeriod,
      endPeriod: slot.endPeriod,
      startWeek: weekSummary.startWeek,
      endWeek: weekSummary.endWeek,
      weekType: weekSummary.weekType,
      weeks: weekSummary.weeks,
      classes: meta.classes,
      category,
      sourceFile: fileName,
      sourceSheet: sheet.name,
      notes: noteParts.join(' · '),
      selected: true,
    });
  }

  return entries;
}

/**
 * 解析正方/高校总表中的「上课时间」+「教学地点」字段
 * 例：
 *   timeStr = "星期一第7-8节{1-10周};星期四第5-6节{1-10周}"
 *   locStr  = "福临B406;福临C104"
 */
function parseAcademicTimeSlots(
  timeStr: string,
  locStr: string,
  fallbackWeeksStr: string,
): Array<{
  dayOfWeek: number;
  startPeriod: number;
  endPeriod: number;
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
  location: string;
}> {
  const timeParts = timeStr
    .split(/[;；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const locParts = locStr
    .split(/[;；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: Array<{
    dayOfWeek: number;
    startPeriod: number;
    endPeriod: number;
    startWeek: number;
    endWeek: number;
    weekType: WeekParity;
    weeks?: number[];
    location: string;
  }> = [];

  for (let i = 0; i < timeParts.length; i++) {
    const part = timeParts[i];
    const dayMatch = part.match(/(?:星期|周)([一二三四五六日天])/);
    const periodMatch = part.match(/第?\s*(\d{1,2})\s*[-~至到]\s*(\d{1,2})\s*节/);
    const singlePeriodMatch = !periodMatch ? part.match(/第?\s*(\d{1,2})\s*节/) : null;
    if (!dayMatch || (!periodMatch && !singlePeriodMatch)) continue;

    const dayOfWeek = DAY_CN_MAP[dayMatch[1]];
    if (!dayOfWeek) continue;
    const startPeriod = periodMatch ? Number(periodMatch[1]) : Number(singlePeriodMatch![1]);
    const endPeriod = periodMatch ? Number(periodMatch[2]) : startPeriod;

    const braceMatch = part.match(/[{｛(（]([^}｝)）]*周[^}｝)）]*)[}｝)）]/);
    const weekExpr = braceMatch ? braceMatch[1] : fallbackWeeksStr || '1-16周';
    const parsedWeeks = parseWeeksExpression(weekExpr);

    const location = locParts[i] || locParts[0] || '';
    out.push({
      dayOfWeek,
      startPeriod: Math.max(1, Math.min(14, startPeriod)),
      endPeriod: Math.max(startPeriod, Math.min(14, endPeriod)),
      startWeek: parsedWeeks.startWeek,
      endWeek: parsedWeeks.endWeek,
      weekType: parsedWeeks.weekType,
      weeks: parsedWeeks.weeks,
      location,
    });
  }

  return out;
}

/**
 * 解析器 2：教务处全院《教学任务落实/排课总表》（如 94 列宽表 sheet1_2）
 */
function tryParseWideAcademicSheet(
  sheet: ExcelSheetData,
  fileName: string,
): { entries: CollegeCourseEntry[]; unscheduled: UnscheduledCourseHint[] } | null {
  const rows = sheet.rows;
  let headerRowIdx = -1;
  let nameCol = -1;
  let classCol = -1;
  let timeCol = -1;

  for (let r = 0; r < Math.min(5, rows.length); r++) {
    const row = rows[r];
    const nIdx = row.findIndex((c) => /^课程名称$/.test(c));
    const cIdx = row.findIndex((c) => /^(?:教学班组成|行政班|班级|授课对象)$/.test(c));
    const tIdx = row.findIndex((c) => /^上课时间$/.test(c));
    if (nIdx >= 0 && (cIdx >= 0 || tIdx >= 0)) {
      headerRowIdx = r;
      nameCol = nIdx;
      classCol = cIdx;
      timeCol = tIdx;
      break;
    }
  }

  if (headerRowIdx === -1) return null;

  const header = rows[headerRowIdx];
  const findCol = (pattern: RegExp) => header.findIndex((c) => pattern.test(c));

  const teachClassCol = findCol(/^教学班$/);
  const teacherCol = findCol(/^(?:教师名称|任课教师|教师)$/);
  const locCol = findCol(/^(?:教学地点|上课地点|教室)$/);
  const weeksCol = findCol(/^(?:排课起始结束周|起始结束周|周次)$/);
  const hourTypeCol = findCol(/^学时类型$/);
  const directionCol = findCol(/^专业方向$/);
  const majorCol = findCol(/^专业组成$/);
  const gradeCol = findCol(/^年级组成$/);
  const scheduledFlagCol = findCol(/^是否排课$/);
  const venueTypeCol = findCol(/^场地类别$/);
  const natureCol = findCol(/^课程性质$/);

  const entries: CollegeCourseEntry[] = [];
  const unscheduled: UnscheduledCourseHint[] = [];

  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    const rawName = (row[nameCol] || '').trim();
    if (!rawName) continue;

    const cleanName = cleanCourseTitle(rawName);
    const teachClass = teachClassCol >= 0 ? (row[teachClassCol] || '').trim() : '';
    const classes = classCol >= 0 ? (row[classCol] || '').trim() : '';
    const teacher = teacherCol >= 0 ? (row[teacherCol] || '').trim() : '';
    const timeStr = timeCol >= 0 ? (row[timeCol] || '').trim() : '';
    const locStr = locCol >= 0 ? (row[locCol] || '').trim() : '';
    const weeksStr = weeksCol >= 0 ? (row[weeksCol] || '').trim() : '';
    const hourType = hourTypeCol >= 0 ? (row[hourTypeCol] || '').trim() : '';
    const direction = directionCol >= 0 ? (row[directionCol] || '').trim() : '';
    const major = majorCol >= 0 ? (row[majorCol] || '').trim() : '';
    const grade = gradeCol >= 0 ? (row[gradeCol] || '').trim() : '';
    const scheduledFlag = scheduledFlagCol >= 0 ? (row[scheduledFlagCol] || '').trim() : '';
    const venueType = venueTypeCol >= 0 ? (row[venueTypeCol] || '').trim() : '';
    const nature = natureCol >= 0 ? (row[natureCol] || '').trim() : '';

    const dirSummary = [
      grade ? `${grade}级` : '',
      major,
      direction && direction !== '无方向' ? direction : '',
    ]
      .filter(Boolean)
      .join(' · ');

    const isDesign = /课程设计|综合实训|课设/.test(cleanName) || /实践/.test(hourType);
    const isLab = /实验/.test(hourType) || /机房|实验室/.test(venueType);
    const category: CollegeCourseEntry['category'] = isDesign
      ? 'design'
      : isLab
        ? 'lab'
        : 'theory';

    const noteParts: string[] = [];
    if (hourType) noteParts.push(hourType);
    if (nature) noteParts.push(nature);
    if (teachClass) {
      const seq = teachClass.match(/[-－](\d{3,4})$/);
      if (seq) noteParts.push(`教学班${seq[1]}`);
    }

    const slots = timeStr ? parseAcademicTimeSlots(timeStr, locStr, weeksStr) : [];
    if (slots.length > 0) {
      slots.forEach((slot, idx) => {
        entries.push({
          id: `wide-${fileName}-${r}-${idx}`,
          name: cleanName,
          rawName: teachClass || rawName,
          teacher,
          location: slot.location,
          dayOfWeek: slot.dayOfWeek,
          startPeriod: slot.startPeriod,
          endPeriod: slot.endPeriod,
          startWeek: slot.startWeek,
          endWeek: slot.endWeek,
          weekType: slot.weekType,
          weeks: slot.weeks,
          classes,
          direction: dirSummary,
          category,
          sourceFile: fileName,
          sourceSheet: sheet.name,
          notes: noteParts.join(' · '),
          selected: true,
        });
      });
    } else {
      unscheduled.push({
        id: `unsched-${fileName}-${r}`,
        name: cleanName,
        teacher,
        weeksLabel: weeksStr || '未注明周次',
        classes,
        direction: dirSummary,
        sourceFile: fileName,
        notes: [
          scheduledFlag || '未在总表排具体节次',
          venueType ? `场地：${venueType}` : '',
          hourType,
        ]
          .filter(Boolean)
          .join(' · '),
        matchedInLabSheet: false,
      });
    }
  }

  return { entries, unscheduled };
}

/**
 * 解析上传的单个文件（自动识别实验室多 Sheet 矩阵表、教务 94 列宽表、或通用文档/图片）
 */
export function parseCollegeSourceDocument(
  fileName: string,
  doc: ExtractedDocument,
): ParsedSourceSummary {
  if (doc.kind === 'image' && doc.imageDataUrl) {
    return {
      fileName,
      formatLabel: doc.formatLabel,
      detectedKind: 'image',
      sheetCount: 0,
      parsedEntryCount: 0,
      unscheduledCount: 0,
      sampleClasses: [],
      entries: [],
      unscheduledHints: [],
      rawText: doc.text || '',
      imageDataUrl: doc.imageDataUrl,
    };
  }

  const entries: CollegeCourseEntry[] = [];
  const unscheduledHints: UnscheduledCourseHint[] = [];
  let labSheetHits = 0;
  let wideSheetHits = 0;

  if (doc.excelSheets && doc.excelSheets.length > 0) {
    for (const sheet of doc.excelSheets) {
      const labEntries = tryParseLabMatrixSheet(sheet, fileName);
      if (labEntries !== null) {
        labSheetHits += 1;
        entries.push(...labEntries);
        continue;
      }
      const wideRes = tryParseWideAcademicSheet(sheet, fileName);
      if (wideRes !== null) {
        wideSheetHits += 1;
        entries.push(...wideRes.entries);
        unscheduledHints.push(...wideRes.unscheduled);
      }
    }
  }

  // Extract a few real class numbers to show helpful clickable chips
  const classFreq = new Map<string, number>();
  const collectClasses = (str: string) => {
    const matches = str.match(/\b\d{6,9}\b/g);
    if (!matches) return;
    for (const code of matches) {
      classFreq.set(code, (classFreq.get(code) || 0) + 1);
    }
  };
  for (const e of entries) collectClasses(e.classes);
  for (const u of unscheduledHints) collectClasses(u.classes);

  const sampleClasses = Array.from(classFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([code]) => code);

  const detectedKind: ParsedSourceSummary['detectedKind'] =
    labSheetHits > 0
      ? 'lab-matrix'
      : wideSheetHits > 0
        ? 'wide-academic'
        : 'generic-doc';

  return {
    fileName,
    formatLabel:
      detectedKind === 'lab-matrix'
        ? `实验教学安排表（${labSheetHits} 个实验室工作表）`
        : detectedKind === 'wide-academic'
          ? `学院排课总表（${doc.excelSheets?.length || 1} 个工作表）`
          : doc.formatLabel,
    detectedKind,
    sheetCount: doc.excelSheets?.length || 0,
    parsedEntryCount: entries.length,
    unscheduledCount: unscheduledHints.length,
    sampleClasses,
    entries,
    unscheduledHints,
    rawText: doc.text,
  };
}

function matchesSingleToken(
  fields: {
    classes: string;
    name: string;
    rawName?: string;
    teacher: string;
    location: string;
    direction?: string;
    sourceSheet?: string;
    notes: string;
  },
  token: string,
): boolean {
  if (matchClassToken(fields.classes, token)) return true;
  const q = token.trim().toLowerCase();
  const haystack = `${fields.name} ${fields.rawName || ''} ${fields.teacher} ${fields.location} ${fields.direction || ''} ${fields.sourceSheet || ''} ${fields.notes}`.toLowerCase();
  return haystack.includes(q);
}

/**
 * 跨多个已上传学院总表执行高精度筛选与关联匹配
 */
export function queryStructuredCollegeSources(
  sources: ParsedSourceSummary[],
  criteria: SmartQueryCriteria,
): {
  entries: CollegeCourseEntry[];
  unscheduledHints: UnscheduledCourseHint[];
  tokensUsed: string[];
  effectiveWeekFilter: number | null;
} {
  const extracted = extractSearchTokens(criteria.queryText);
  const extraTokens = (criteria.extraFilter || '')
    .trim()
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const allTokens = Array.from(new Set([...extracted.tokens, ...extraTokens]));
  const nonClassQueryTokens = extracted.tokens.filter(
    (t) => !extracted.classCodes.includes(t),
  );
  const effectiveWeekFilter = criteria.weekFilter || extracted.detectedWeek || null;

  const matchesWeek = (e: CollegeCourseEntry): boolean => {
    if (effectiveWeekFilter === null) return true;
    if (e.weeks && e.weeks.length > 0) {
      return e.weeks.includes(effectiveWeekFilter);
    }
    if (effectiveWeekFilter < e.startWeek || effectiveWeekFilter > e.endWeek) return false;
    if (e.weekType === 'odd' && effectiveWeekFilter % 2 === 0) return false;
    if (e.weekType === 'even' && effectiveWeekFilter % 2 === 1) return false;
    return true;
  };

  const filterListPerSource = <
    T extends {
      classes: string;
      name: string;
      rawName?: string;
      teacher: string;
      location: string;
      direction?: string;
      sourceSheet?: string;
      notes: string;
    },
  >(
    items: T[],
  ): T[] => {
    // No class code detected -> standard strict AND across all tokens
    if (extracted.classCodes.length === 0) {
      if (allTokens.length === 0) return items;
      return items.filter((item) =>
        allTokens.every((tok) => matchesSingleToken(item, tok)),
      );
    }

    // Class code(s) detected -> first lock onto matching class(es) + explicit extraFilter
    let subset = items.filter((item) => {
      const classOk = extracted.classCodes.every((c) => matchClassToken(item.classes, c));
      if (!classOk) return false;
      return extraTokens.every((tok) => matchesSingleToken(item, tok));
    });

    // For extra tokens inside natural-language query (e.g. "软件工程" or "大数据"):
    // apply each token ONLY when this source actually contains rows matching that token
    // (so mentioning "软件工程" won't wipe out lab-matrix sheets that lack a major column,
    // while "大数据" or "祝红琴" still accurately narrows the matching sheet!).
    for (const tok of nonClassQueryTokens) {
      const narrowed = subset.filter((item) => matchesSingleToken(item, tok));
      if (narrowed.length > 0) {
        subset = narrowed;
      }
    }
    return subset;
  };

  const matchedEntries: CollegeCourseEntry[] = [];
  const matchedUnscheduled: UnscheduledCourseHint[] = [];

  for (const src of sources) {
    const srcEntries = filterListPerSource(src.entries).filter(matchesWeek);
    matchedEntries.push(...srcEntries);

    const srcUnsched = filterListPerSource(
      src.unscheduledHints.map((u) => ({
        ...u,
        location: '',
      })),
    );
    matchedUnscheduled.push(
      ...srcUnsched.map(({ location: _loc, ...rest }) => rest),
    );
  }

  // Deduplicate identical slots across files
  const seen = new Set<string>();
  const dedupedEntries: CollegeCourseEntry[] = [];
  for (const e of matchedEntries) {
    const weeksKey = e.weeks ? e.weeks.join(',') : `${e.startWeek}-${e.endWeek}-${e.weekType}`;
    const key = `${normalizeNameForLink(e.name)}|${e.dayOfWeek}|${e.startPeriod}-${e.endPeriod}|${weeksKey}|${e.location}`;
    if (!seen.has(key)) {
      seen.add(key);
      dedupedEntries.push({ ...e, selected: true });
    }
  }

  // Sort cleanly by dayOfWeek -> startPeriod -> startWeek
  dedupedEntries.sort(
    (a, b) =>
      a.dayOfWeek - b.dayOfWeek ||
      a.startPeriod - b.startPeriod ||
      a.startWeek - b.startWeek ||
      a.name.localeCompare(b.name),
  );

  // Cross-check whether unscheduled hints were already resolved in a lab matrix sheet
  const labResolvedNames = new Set(
    dedupedEntries
      .filter((e) => e.category === 'lab' || e.category === 'design' || e.sourceSheet)
      .map((e) => normalizeNameForLink(e.name)),
  );

  const linkedUnscheduled: UnscheduledCourseHint[] = matchedUnscheduled.map((u) => ({
    ...u,
    matchedInLabSheet: labResolvedNames.has(normalizeNameForLink(u.name)),
  }));

  return {
    entries: dedupedEntries,
    unscheduledHints: linkedUnscheduled,
    tokensUsed: allTokens,
    effectiveWeekFilter,
  };
}

/**
 * 将筛选出的结构化候选课程序列化成高信噪比紧凑文本，供 AI 深度二次甄别与总结
 */
export function formatEntriesForAiContext(
  entries: CollegeCourseEntry[],
  unscheduled: UnscheduledCourseHint[],
): string {
  const lines: string[] = [];
  if (entries.length > 0) {
    lines.push(`【已解析出的候选排课明细（共 ${entries.length} 条）】`);
    entries.slice(0, 140).forEach((e, idx) => {
      const wd = WEEKDAY_NAMES_MON[(e.dayOfWeek - 1) % 7];
      const weeks =
        e.weeks && e.weeks.length > 0
          ? `${e.weeks.join(',')}周`
          : `${e.startWeek}-${e.endWeek}周${e.weekType === 'odd' ? '(单)' : e.weekType === 'even' ? '(双)' : ''}`;
      const cat =
        e.category === 'design' ? '课设/实训' : e.category === 'lab' ? '实验/机房' : '理论课';
      lines.push(
        `[#${idx}] id=${e.id} | ${cat} | 《${e.name}》 | ${wd} 第${e.startPeriod}-${e.endPeriod}节 | ${weeks} | 地点:${e.location || '未填'} | 教师:${e.teacher || '未填'} | 方向:${e.direction || '无'} | 班级:${e.classes.slice(0, 80)} | 说明:${e.notes || '无'} | 来源:${e.sourceFile}${e.sourceSheet ? '/' + e.sourceSheet : ''}`,
      );
    });
  }

  if (unscheduled.length > 0) {
    lines.push(`\n【总表中未排具体节次的实践/机房课（共 ${unscheduled.length} 条）】`);
    unscheduled.slice(0, 40).forEach((u) => {
      lines.push(
        `- 《${u.name}》 | ${u.weeksLabel} | 教师:${u.teacher || '未填'} | 方向:${u.direction || '无'} | 班级:${u.classes.slice(0, 80)} | ${u.matchedInLabSheet ? '已从实验教学安排表找到具体机房时间' : u.notes}`,
      );
    });
  }

  return lines.join('\n');
}

/**
 * 针对非标准大文档，按用户关键词做高保真预筛，防止超出大模型上下文窗口
 */
export function prefilterGenericScheduleText(rawText: string, queryText: string): string {
  if (rawText.length <= 18000) return rawText;
  const { tokens } = extractSearchTokens(queryText);
  const lines = rawText.split(/\r?\n/);
  if (tokens.length === 0) return rawText.slice(0, 18000);

  const kept: string[] = [];
  const lowerTokens = tokens.map((t) => t.toLowerCase());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i < 5 || /^===/.test(line) || /星期|节次|课程名称|班级|教室/.test(line)) {
      kept.push(line);
      continue;
    }
    const lower = line.toLowerCase();
    const hit = lowerTokens.some((tok) => lower.includes(tok) || matchClassToken(line, tok));
    if (hit) {
      if (i > 0 && kept[kept.length - 1] !== lines[i - 1]) kept.push(lines[i - 1]);
      kept.push(line);
      if (i + 1 < lines.length) kept.push(lines[i + 1]);
    }
  }
  const joined = kept.join('\n').trim();
  return joined.length >= 80 ? joined.slice(0, 22000) : rawText.slice(0, 22000);
}

/**
 * 将查课表结果转换为正式 CourseItem（用于一键追加/替换到我的课程表）
 */
export function collegeEntriesToCourseItems(entries: CollegeCourseEntry[]): CourseItem[] {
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
