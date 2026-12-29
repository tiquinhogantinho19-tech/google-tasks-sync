/**
 * 高精度表格结构还原器（面向 AI 课表 / 考试表识别）：
 * 1. 保留单元格内部换行，不把“课名 / 周次 / 教室 / 同格第二门课”拍扁成一行；
 * 2. 完整还原 Excel merges 与 HTML rowspan / colspan 跨行跨列信息；
 * 3. 若检测到“星期表头 + 节次/时间行”周课表网格，直接输出【显式星期+节次坐标】清单，彻底消灭 AI 数空格串列；
 * 4. 若为非标准异形表或考试总表，输出完整无损 Markdown 表格（空列显式占位），严禁压缩列对齐。
 */

export interface TableCellNode {
  text: string;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  covered?: boolean;
}

export interface StructuredTableSheet {
  name?: string;
  rows: TableCellNode[][];
}

export interface MergeRange {
  s: { r: number; c: number };
  e: { r: number; c: number };
}

const WEEKDAY_EXACT: Record<string, number> = {
  星期一: 1,
  周一: 1,
  礼拜一: 1,
  mon: 1,
  monday: 1,
  星期二: 2,
  周二: 2,
  礼拜二: 2,
  tue: 2,
  tues: 2,
  tuesday: 2,
  星期三: 3,
  周三: 3,
  礼拜三: 3,
  wed: 3,
  wednesday: 3,
  星期四: 4,
  周四: 4,
  礼拜四: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  星期五: 5,
  周五: 5,
  礼拜五: 5,
  fri: 5,
  friday: 5,
  星期六: 6,
  周六: 6,
  礼拜六: 6,
  sat: 6,
  saturday: 6,
  星期日: 7,
  星期天: 7,
  周日: 7,
  周天: 7,
  礼拜日: 7,
  礼拜天: 7,
  sun: 7,
  sunday: 7,
};

const WEEKDAY_LABELS = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];

export function normalizeCellMultilineText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function matchWeekdayHeader(text: string): number | null {
  const firstLine = text.split('\n')[0] || '';
  const cleaned = firstLine.replace(/[\s()（）\d/-]+/g, '').toLowerCase();
  if (WEEKDAY_EXACT[cleaned]) return WEEKDAY_EXACT[cleaned];
  const full = text.replace(/\s+/g, '').toLowerCase();
  if (WEEKDAY_EXACT[full]) return WEEKDAY_EXACT[full];
  const m = full.match(/^(?:星期|周)([一二三四五六日天])$/);
  if (m) {
    return WEEKDAY_EXACT[`周${m[1]}`] || null;
  }
  return null;
}

/**
 * 将 Excel 二维原始数组 + merges 转为带精确 rowSpan/colSpan 的网格（保留单元格内换行）
 */
export function buildCellMatrixFromExcel(
  rawRows: unknown[][],
  merges?: MergeRange[],
  sheetName?: string,
): StructuredTableSheet {
  const rowCount = rawRows.length;
  let colCount = 0;
  for (const r of rawRows) {
    if (Array.isArray(r) && r.length > colCount) colCount = r.length;
  }
  if (Array.isArray(merges)) {
    for (const m of merges) {
      if (m.e.c + 1 > colCount) colCount = m.e.c + 1;
    }
  }

  const grid: TableCellNode[][] = Array.from({ length: rowCount }, (_, r) => {
    const src = Array.isArray(rawRows[r]) ? rawRows[r] : [];
    return Array.from({ length: colCount }, (_, c) => ({
      text: normalizeCellMultilineText(src[c]),
      row: r,
      col: c,
      rowSpan: 1,
      colSpan: 1,
      covered: false,
    }));
  });

  if (Array.isArray(merges)) {
    for (const m of merges) {
      const r0 = Math.max(0, m.s.r);
      const c0 = Math.max(0, m.s.c);
      const r1 = Math.min(rowCount - 1, m.e.r);
      const c1 = Math.min(colCount - 1, m.e.c);
      if (r0 > r1 || c0 > c1 || !grid[r0]?.[c0]) continue;

      // Pick first non-empty text inside merge block (usually top-left)
      let text = grid[r0][c0].text;
      if (!text) {
        outer: for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            if (grid[r]?.[c]?.text) {
              text = grid[r][c].text;
              break outer;
            }
          }
        }
      }

      grid[r0][c0] = {
        text,
        row: r0,
        col: c0,
        rowSpan: r1 - r0 + 1,
        colSpan: c1 - c0 + 1,
        covered: false,
      };

      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          if (r === r0 && c === c0) continue;
          if (grid[r]?.[c]) {
            grid[r][c] = {
              text: '',
              row: r,
              col: c,
              rowSpan: 1,
              colSpan: 1,
              covered: true,
            };
          }
        }
      }
    }
  }

  return { name: sheetName, rows: grid };
}

export interface PdfTableSpan {
  page: number;
  x: number;
  y: number;
  w: number;
  text: string;
}

/**
 * 在浏览器 DOMParser 不可用（如 Node 测试环境）时，提供基础 HTML <table> 解析兜底；
 * 浏览器端优先使用完整 DOMParser 解析。
 */
function parseHtmlTablesFallbackNode(html: string): StructuredTableSheet[] {
  const sheets: StructuredTableSheet[] = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tableRe.exec(html)) !== null) {
    const body = tm[1];
    const occupied = new Map<string, boolean>();
    const grid: TableCellNode[][] = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let r = 0;
    let trm: RegExpExecArray | null;
    while ((trm = trRe.exec(body)) !== null) {
      if (!grid[r]) grid[r] = [];
      let c = 0;
      const cellRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(trm[1])) !== null) {
        while (occupied.has(`${r}:${c}`)) c++;
        const attrs = cm[2] || '';
        const rsM = attrs.match(/rowspan\s*=\s*["']?(\d+)/i);
        const csM = attrs.match(/colspan\s*=\s*["']?(\d+)/i);
        const rowSpan = Math.max(1, Math.min(20, Number(rsM?.[1]) || 1));
        const colSpan = Math.max(1, Math.min(20, Number(csM?.[1]) || 1));
        const rawInner = cm[3]
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/(?:p|div|li)>/gi, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&amp;/gi, '&')
          .replace(/&lt;/gi, '<')
          .replace(/&gt;/gi, '>');
        const text = normalizeCellMultilineText(rawInner);
        grid[r][c] = { text, row: r, col: c, rowSpan, colSpan, covered: false };
        for (let dr = 0; dr < rowSpan; dr++) {
          for (let dc = 0; dc < colSpan; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            occupied.set(`${rr}:${cc}`, true);
            if (dr === 0 && dc === 0) continue;
            if (!grid[rr]) grid[rr] = [];
            grid[rr][cc] = { text: '', row: rr, col: cc, rowSpan: 1, colSpan: 1, covered: true };
          }
        }
        c += colSpan;
      }
      r++;
    }
    const maxCols = grid.reduce((m, row) => Math.max(m, row.length), 0);
    if (maxCols === 0) continue;
    for (let rr = 0; rr < grid.length; rr++) {
      for (let cc = 0; cc < maxCols; cc++) {
        if (!grid[rr][cc]) {
          grid[rr][cc] = { text: '', row: rr, col: cc, rowSpan: 1, colSpan: 1, covered: false };
        }
      }
    }
    if (grid.some((row) => row.some((cell) => cell.text.length > 0))) {
      sheets.push({ rows: grid });
    }
  }
  return sheets;
}

/**
 * 从 HTML 文本解析所有顶层 <table>，完整还原 rowspan / colspan 与单元格内部换行
 */
export function extractHtmlTablesToMatrices(html: string): StructuredTableSheet[] {
  if (typeof DOMParser === 'undefined') {
    return parseHtmlTablesFallbackNode(html);
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const tables = Array.from(doc.querySelectorAll('table')).filter(
    (tbl) => !tbl.parentElement?.closest('table'),
  );
  const sheets: StructuredTableSheet[] = [];

  for (const table of tables) {
    const trs = Array.from(table.querySelectorAll('tr')).filter(
      (tr) => tr.closest('table') === table,
    );
    if (trs.length === 0) continue;

    const occupied = new Map<string, boolean>();
    const grid: TableCellNode[][] = [];

    trs.forEach((tr, r) => {
      if (!grid[r]) grid[r] = [];
      let c = 0;
      const cells = Array.from(tr.children).filter(
        (el) => el.tagName === 'TD' || el.tagName === 'TH',
      );
      for (const cellEl of cells) {
        while (occupied.has(`${r}:${c}`)) c++;
        const rowSpan = Math.max(1, Math.min(20, Number(cellEl.getAttribute('rowspan')) || 1));
        const colSpan = Math.max(1, Math.min(20, Number(cellEl.getAttribute('colspan')) || 1));

        // Preserve <br>, <p>, <div>, <li> line breaks inside table cells
        const clone = cellEl.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll('script, style, template, noscript, input, button, select, [hidden]')
          .forEach((n) => n.remove());
        clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
        clone.querySelectorAll('p, div, li, tr').forEach((block) => block.after('\n'));
        const text = normalizeCellMultilineText(clone.textContent || '');

        grid[r][c] = { text, row: r, col: c, rowSpan, colSpan, covered: false };

        for (let dr = 0; dr < rowSpan; dr++) {
          for (let dc = 0; dc < colSpan; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            occupied.set(`${rr}:${cc}`, true);
            if (dr === 0 && dc === 0) continue;
            if (!grid[rr]) grid[rr] = [];
            grid[rr][cc] = { text: '', row: rr, col: cc, rowSpan: 1, colSpan: 1, covered: true };
          }
        }
        c += colSpan;
      }
    });

    const maxCols = grid.reduce((m, row) => Math.max(m, row.length), 0);
    if (maxCols === 0) continue;
    for (let r = 0; r < grid.length; r++) {
      for (let c = 0; c < maxCols; c++) {
        if (!grid[r][c]) {
          grid[r][c] = { text: '', row: r, col: c, rowSpan: 1, colSpan: 1, covered: false };
        }
      }
    }

    const hasContent = grid.some((row) => row.some((cell) => cell.text.length > 0));
    if (hasContent) {
      sheets.push({ rows: grid });
    }
  }

  return sheets;
}

function parseRowPeriodInfo(rowCells: TableCellNode[], maxColExclusive: number): {
  label: string;
  startPeriod: number | null;
  endPeriod: number | null;
  clock: string | null;
} {
  const prefixTexts: string[] = [];
  for (let c = 0; c < maxColExclusive; c++) {
    const t = rowCells[c]?.text;
    if (t) prefixTexts.push(t.replace(/\n+/g, ' '));
  }
  const joined = prefixTexts.join(' ').trim();
  if (!joined) return { label: '', startPeriod: null, endPeriod: null, clock: null };

  const clockMatch = joined.match(/(\d{1,2}[:：]\d{2})\s*[-~～至到—–\s]+\s*(\d{1,2}[:：]\d{2})/);
  const clock = clockMatch
    ? `${clockMatch[1].replace('：', ':')}-${clockMatch[2].replace('：', ':')}`
    : null;

  // Match explicit range like "1-2节" / "第3~4节" / "01-02"
  const rangeMatch = joined.match(/第?\s*0?(\d{1,2})\s*[-~～至到,、]\s*0?(\d{1,2})\s*节?/);
  if (rangeMatch) {
    const sp = Number(rangeMatch[1]);
    const ep = Number(rangeMatch[2]);
    if (sp >= 1 && sp <= 14 && ep >= sp && ep <= 14) {
      return {
        label: sp === ep ? `第${sp}节` : `第${sp}-${ep}节`,
        startPeriod: sp,
        endPeriod: ep,
        clock,
      };
    }
  }

  // Match single period like "第1节" / "1" / "第2大节"
  const singleMatch = joined.match(/(?:^|\s|第)0?([1-9]|1[0-4])(?:\s*(?:小?节|大节))?(?=\s|$|\d{2}:)/);
  if (singleMatch) {
    const p = Number(singleMatch[1]);
    if (p >= 1 && p <= 14) {
      return { label: `第${p}节`, startPeriod: p, endPeriod: p, clock };
    }
  }

  return { label: joined.slice(0, 24), startPeriod: null, endPeriod: null, clock };
}

/**
 * 尝试将单个表格按「星期列 × 节次行」输出为无歧义的显式坐标文本（防 AI 串列/错行）
 */
function tryFormatWeeklyCoordinateText(sheet: StructuredTableSheet): string | null {
  const { rows } = sheet;
  if (rows.length < 3) return null;

  // 1. Locate weekday header row (at least 4 distinct weekday columns)
  let headerRowIdx = -1;
  let dayColMap = new Map<number, number>(); // col -> dayOfWeek (1..7)

  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const candidate = new Map<number, number>();
    const seenDays = new Set<number>();
    for (let c = 0; c < rows[r].length; c++) {
      const cell = rows[r][c];
      if (!cell || cell.covered || !cell.text) continue;
      const dow = matchWeekdayHeader(cell.text);
      if (dow && !seenDays.has(dow)) {
        seenDays.add(dow);
        candidate.set(c, dow);
      }
    }
    if (seenDays.size >= 4 && seenDays.size > dayColMap.size) {
      headerRowIdx = r;
      dayColMap = candidate;
    }
  }

  if (headerRowIdx < 0 || dayColMap.size < 4) return null;

  const firstDayCol = Math.min(...dayColMap.keys());
  const rowMeta = rows.map((r) => parseRowPeriodInfo(r, firstDayCol));

  // Collect metadata/title rows above header + footer/notes rows
  const titleLines: string[] = [];
  for (let r = 0; r < headerRowIdx; r++) {
    const line = rows[r]
      .filter((c) => !c.covered && c.text)
      .map((c) => c.text.replace(/\n+/g, ' '))
      .join(' | ');
    if (line) titleLines.push(line);
  }

  const periodScheduleLines: string[] = [];
  const footerLines: string[] = [];
  const dayBlocks = new Map<number, string[]>();
  for (let d = 1; d <= 7; d++) dayBlocks.set(d, []);

  // Track inferred sequential period index if rows don't label period numbers explicitly
  let fallbackPeriod = 0;
  const inferredRowPeriod = new Map<number, number>();
  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const meta = rowMeta[r];
    const rowHasDayContent = Array.from(dayColMap.keys()).some((c) => {
      const cell = rows[r]?.[c];
      return cell && (cell.text.length > 0 || cell.covered);
    });
    const fullRowText = rows[r]
      .filter((c) => !c.covered && c.text)
      .map((c) => c.text.replace(/\n+/g, ' '))
      .join(' ');
    if (
      /(?:实践课程|其他课程|未排课|备注|说明|打印时间|★[:：]\s*讲课)/.test(fullRowText) &&
      !meta.startPeriod
    ) {
      footerLines.push(fullRowText);
      continue;
    }
    if (meta.startPeriod !== null) {
      inferredRowPeriod.set(r, meta.startPeriod);
      fallbackPeriod = meta.endPeriod ?? meta.startPeriod;
      if (meta.clock) {
        periodScheduleLines.push(`${meta.label} ${meta.clock}`);
      }
    } else if (rowHasDayContent || meta.clock) {
      fallbackPeriod += 1;
      inferredRowPeriod.set(r, fallbackPeriod);
      if (meta.clock) {
        periodScheduleLines.push(`第${fallbackPeriod}节 ${meta.clock}`);
      }
    }
  }

  let totalEntries = 0;
  const sortedCols = Array.from(dayColMap.entries()).sort((a, b) => a[1] - b[1]);

  for (const [col, dow] of sortedCols) {
    const bucket = dayBlocks.get(dow)!;
    for (let r = headerRowIdx + 1; r < rows.length; r++) {
      const cell = rows[r]?.[col];
      if (!cell || cell.covered || !cell.text) continue;
      // Ignore pure footer rows spanning across the whole table
      if (cell.colSpan >= 4 && /(?:实践课程|其他课程|备注|说明|打印时间|注[:：])/.test(cell.text)) {
        if (!footerLines.includes(cell.text.replace(/\n+/g, ' '))) {
          footerLines.push(cell.text.replace(/\n+/g, ' '));
        }
        continue;
      }

      const endRow = Math.min(rows.length - 1, r + cell.rowSpan - 1);
      const startMeta = rowMeta[r];
      const endMeta = rowMeta[endRow];

      const sp = startMeta.startPeriod ?? inferredRowPeriod.get(r) ?? null;
      const ep =
        endMeta.endPeriod ??
        endMeta.startPeriod ??
        inferredRowPeriod.get(endRow) ??
        (sp !== null ? sp + cell.rowSpan - 1 : null);

      const periodTag =
        sp !== null && ep !== null
          ? sp === ep
            ? `第${sp}节`
            : `第${sp}-${ep}节`
          : startMeta.label || `第${r - headerRowIdx}行`;

      const clockParts: string[] = [];
      if (startMeta.clock) clockParts.push(startMeta.clock.split('-')[0]);
      if (endMeta.clock) clockParts.push(endMeta.clock.split('-')[1] || endMeta.clock);
      const clockTag =
        clockParts.length === 2
          ? ` | ${clockParts[0]}-${clockParts[1]}`
          : startMeta.clock
            ? ` | ${startMeta.clock}`
            : '';

      const indentedBody = cell.text
        .split('\n')
        .map((line) => `  ${line}`)
        .join('\n');

      bucket.push(`- [${periodTag}${clockTag}]\n${indentedBody}`);
      totalEntries += 1;
    }
  }

  if (totalEntries === 0) return null;

  const sections: string[] = ['【结构化课表坐标（已按表格精确展开合并单元格，请严格遵循以下星期与节次）】'];
  if (sheet.name) sections.push(`工作表：${sheet.name}`);
  if (titleLines.length > 0) sections.push(`表头信息：${titleLines.join(' / ')}`);
  if (periodScheduleLines.length > 0) {
    sections.push(`【节次作息时间】\n${Array.from(new Set(periodScheduleLines)).join('\n')}`);
  }

  for (let d = 1; d <= 7; d++) {
    const entries = dayBlocks.get(d)!;
    if (entries.length === 0) continue;
    sections.push(`【${WEEKDAY_LABELS[d - 1]}】\n${entries.join('\n')}`);
  }

  if (footerLines.length > 0) {
    sections.push(`【其他与实践课程】\n${footerLines.join('\n')}`);
  }

  return sections.join('\n\n');
}

/**
 * 将任意通用表格（如学院排课总表、考试安排表）输出为不丢列的无损 Markdown 表格
 */
export function formatSheetAsLosslessMarkdown(sheet: StructuredTableSheet): string {
  const nonEmptyRows = sheet.rows.filter((row) => row.some((c) => !c.covered && c.text.length > 0));
  if (nonEmptyRows.length === 0) return '';

  // Trim completely empty trailing columns
  let maxUsedCol = 0;
  for (const row of nonEmptyRows) {
    for (let c = row.length - 1; c >= 0; c--) {
      if (row[c] && !row[c].covered && row[c].text.length > 0) {
        if (c > maxUsedCol) maxUsedCol = c;
        break;
      }
    }
  }
  const width = maxUsedCol + 1;
  const lines: string[] = [];
  if (sheet.name) lines.push(`### 工作表：${sheet.name}`);

  // Propagate vertically merged cell text down to every covered row so each row stays
  // 100% self-contained even after line-level keyword filtering (e.g. exam dates/times).
  const activeVerticalText = Array.from({ length: width }, () => '');
  const activeVerticalUntil = Array.from({ length: width }, () => -1);

  nonEmptyRows.forEach((row, idx) => {
    const cells: string[] = [];
    for (let c = 0; c < width; c++) {
      const node = row[c];
      const origRow = node?.row ?? idx;
      if (node && !node.covered) {
        const cleaned = node.text ? node.text.replace(/\|/g, '｜').replace(/\n/g, ' / ') : '';
        if (node.rowSpan > 1 && cleaned) {
          activeVerticalText[c] = cleaned;
          activeVerticalUntil[c] = origRow + node.rowSpan - 1;
        } else if (origRow > activeVerticalUntil[c]) {
          activeVerticalText[c] = '';
          activeVerticalUntil[c] = -1;
        }
        if (!cleaned) {
          cells.push('-');
        } else {
          const spanHint =
            node.rowSpan > 1 || node.colSpan > 1
              ? ` (跨${node.rowSpan}行${node.colSpan > 1 ? `×${node.colSpan}列` : ''})`
              : '';
          cells.push(cleaned + spanHint);
        }
      } else if (node?.covered && origRow <= activeVerticalUntil[c] && activeVerticalText[c]) {
        cells.push(activeVerticalText[c]);
      } else {
        cells.push('-');
      }
    }
    lines.push(`| ${cells.join(' | ')} |`);
    if (idx === 0) {
      lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
    }
  });

  return lines.join('\n');
}

/**
 * 综合入口：优先将标准周课表转为显式坐标文本，其余表格转为无损 Markdown 表格
 */
export function formatStructuredTablesForAi(sheets: StructuredTableSheet[]): {
  text: string;
  isWeeklyCoordinate: boolean;
} {
  const parts: string[] = [];
  let hasWeekly = false;

  for (const sheet of sheets) {
    const weekly = tryFormatWeeklyCoordinateText(sheet);
    if (weekly) {
      hasWeekly = true;
      parts.push(weekly);
    } else {
      const md = formatSheetAsLosslessMarkdown(sheet);
      if (md) parts.push(md);
    }
  }

  return {
    text: parts.join('\n\n').trim(),
    isWeeklyCoordinate: hasWeekly,
  };
}

/**
 * 将 Markdown 管道表格（| col1 | col2 |）解析为结构化表格矩阵（供 GLM-OCR 与预览组件复用）
 */
export function parseMarkdownPipeTablesToMatrices(
  markdown: string,
  namePrefix = '识别表格',
): StructuredTableSheet[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const sheets: StructuredTableSheet[] = [];
  let i = 0;

  const splitPipeLine = (line: string): string[] => {
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map((c) => c.trim());
  };

  const isSeparatorLine = (line: string): boolean => {
    const cols = splitPipeLine(line);
    return cols.length >= 2 && cols.every((c) => /^:?-{2,}:?$/.test(c.replace(/\s+/g, '')));
  };

  while (i < lines.length - 1) {
    const cur = lines[i].trim();
    const next = lines[i + 1].trim();
    if (cur.includes('|') && next.includes('|') && isSeparatorLine(next)) {
      const headerCols = splitPipeLine(cur);
      const rawRows: string[][] = [headerCols];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        if (!isSeparatorLine(rowLine)) {
          rawRows.push(splitPipeLine(rowLine));
        }
        i += 1;
      }
      if (rawRows.length >= 2) {
        const colCount = Math.max(...rawRows.map((r) => r.length));
        const grid: TableCellNode[][] = rawRows.map((row, rIdx) =>
          Array.from({ length: colCount }, (_, cIdx) => {
            const rawCell = (row[cIdx] ?? '').replace(/<br\s*\/?>/gi, '\n');
            const text = rawCell === '-' ? '' : normalizeCellMultilineText(rawCell);
            return {
              text,
              row: rIdx,
              col: cIdx,
              rowSpan: 1,
              colSpan: 1,
              covered: false,
            };
          }),
        );
        sheets.push({
          name: sheets.length === 0 ? namePrefix : `${namePrefix} ${sheets.length + 1}`,
          rows: grid,
        });
      }
      continue;
    }
    i += 1;
  }

  return sheets;
}

function normalizePdfClockSpacing(text: string): string {
  return text
    .replace(/(\d{1,2})\s*[:：]\s*(\d{2})/g, '$1:$2')
    .replace(/(\d{1,2}:\d{2})\s*[-~～至到—–]\s*(\d{1,2}:\d{2})/g, '$1-$2');
}

function joinCellContinuation(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  // CJK wrapped header/word without space (e.g. "教师名" + "称" -> "教师名称")
  if (/[\u4e00-\u9fa5]$/.test(prev) && /^[\u4e00-\u9fa5]/.test(next) && next.length <= 4) {
    return `${prev}${next}`;
  }
  return `${prev}\n${next}`;
}

/**
 * 通用 PDF 表格列坐标重建器：
 * 面向考试安排表、选课/排课汇总表等非 7 列周课表的文字版 PDF：
 * 1. 自动识别表头列（序号、课程名称、教学班组成、教师名称、考试时间、考场等）并合并折行表头（如「教师名」+「称」）；
 * 2. 按表头列边界把全文档字块精确归列；
 * 3. 自动把同一条记录内因单元格换行产生多行的内容合并回同一行单元格，并修复 PDF 时钟空格（8: 20 -> 8:20）。
 */
export function reconstructGenericPdfTable(
  allSpans: PdfTableSpan[],
  pageHeights: number[],
): StructuredTableSheet | null {
  if (allSpans.length < 12) return null;

  const HEADER_KEYWORD_RE =
    /序号|编号|课程|科目|教学班|选课人数|人数|教师|任课|主讲|结束时间|专业|班级|年级|学院|考试时间|考试日期|考场|考试地点|地点|教室|考试形式|形式|方式|备注|学分|周次|星期|节次|时间/;

  // Group spans by visual line per page
  const byPage = new Map<number, Array<{ y: number; items: PdfTableSpan[] }>>();
  for (const sp of allSpans) {
    const list = byPage.get(sp.page) || [];
    const existing = list.find((l) => Math.abs(l.y - sp.y) <= 4.5);
    if (existing) existing.items.push(sp);
    else list.push({ y: sp.y, items: [sp] });
    byPage.set(sp.page, list);
  }

  for (const lines of byPage.values()) {
    lines.sort((a, b) => a.y - b.y);
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      // Merge tightly adjacent spans on the same line (e.g. "高等" + "数学")
      const merged: PdfTableSpan[] = [];
      for (const sp of line.items) {
        const last = merged[merged.length - 1];
        if (last && sp.x - (last.x + last.w) <= 8) {
          const spacer =
            sp.x - (last.x + last.w) > 2 && /[A-Za-z0-9]$/.test(last.text) && /^[A-Za-z0-9]/.test(sp.text)
              ? ' '
              : '';
          last.text = last.text + spacer + sp.text;
          last.w = Math.max(last.w, sp.x + sp.w - last.x);
        } else {
          merged.push({ ...sp });
        }
      }
      line.items = merged;
    }
  }

  // Locate primary header row on page 1 (or earliest page with header)
  let headerPage = 1;
  let headerLineIdx = -1;
  let headerItems: PdfTableSpan[] = [];
  let bestScore = 0;

  const sortedPages = Array.from(byPage.keys()).sort((a, b) => a - b);
  for (const p of sortedPages.slice(0, 2)) {
    const lines = byPage.get(p) || [];
    for (let i = 0; i < Math.min(lines.length, 14); i++) {
      const items = lines[i].items;
      if (items.length < 4) continue;
      const kwHits = items.filter((it) => HEADER_KEYWORD_RE.test(it.text)).length;
      const score = kwHits * 3 + items.length;
      if (kwHits >= 3 && score > bestScore) {
        bestScore = score;
        headerPage = p;
        headerLineIdx = i;
        headerItems = items.map((it) => ({ ...it }));
      }
    }
    if (headerLineIdx >= 0) break;
  }

  if (headerLineIdx < 0 || headerItems.length < 4) return null;

  const headerPageLines = byPage.get(headerPage) || [];
  let headerBottomY = headerPageLines[headerLineIdx].y;

  // Compute initial column boundaries from header items
  const buildBoundaries = (cols: PdfTableSpan[]): number[] => {
    const b: number[] = [-Infinity];
    for (let i = 0; i < cols.length - 1; i++) {
      const rightA = cols[i].x + Math.max(cols[i].w, 12);
      const leftB = cols[i + 1].x;
      if (leftB >= rightA - 4) {
        b.push((rightA + leftB) / 2);
      } else {
        b.push((cols[i].x + cols[i].w / 2 + cols[i + 1].x + cols[i + 1].w / 2) / 2);
      }
    }
    b.push(Infinity);
    return b;
  };

  let boundaries = buildBoundaries(headerItems);
  const findColIdx = (sp: PdfTableSpan): number => {
    const anchor = sp.x + Math.min(sp.w, 14) * 0.25;
    for (let c = 0; c < boundaries.length - 1; c++) {
      if (anchor >= boundaries[c] && anchor < boundaries[c + 1]) return c;
    }
    return boundaries.length - 2;
  };

  // Stitch wrapped 2nd header line (e.g. "教师名" + "称" -> "教师名称")
  const nextHeaderCandidate = headerPageLines[headerLineIdx + 1];
  if (
    nextHeaderCandidate &&
    nextHeaderCandidate.y - headerBottomY <= 20 &&
    !nextHeaderCandidate.items.some((it) => /^\d{1,3}$/.test(it.text.trim()) && findColIdx(it) === 0) &&
    nextHeaderCandidate.items.every((it) => it.text.trim().length <= 8 && !/\d{1,2}[:：]\d{2}/.test(it.text))
  ) {
    for (const frag of nextHeaderCandidate.items) {
      const ci = findColIdx(frag);
      const target = headerItems[ci];
      if (target) {
        target.text = `${target.text}${frag.text.trim()}`;
        const newRight = Math.max(target.x + target.w, frag.x + frag.w);
        target.x = Math.min(target.x, frag.x);
        target.w = newRight - target.x;
      }
    }
    headerBottomY = nextHeaderCandidate.y;
    headerLineIdx += 1;
    boundaries = buildBoundaries(headerItems);
  }

  const colCount = headerItems.length;
  const headers = headerItems.map((it) => it.text.replace(/\s+/g, '').trim());
  const hasIndexCol = /^(?:序号|编号|no\.?)$/i.test(headers[0]);
  const courseColIdx = headers.findIndex((h) => /课程|科目/.test(h));
  const timeColIdx = headers.findIndex((h) => /考试时间|考试日期|时间|日期/.test(h));

  // Collect visual rows across all pages
  const rawVisualRows: Array<{ page: number; y: number; cells: string[] }> = [];
  for (const p of sortedPages) {
    if (p < headerPage) continue;
    const lines = byPage.get(p) || [];
    const pageH = pageHeights[p - 1] || 842;
    const startIdx = p === headerPage ? headerLineIdx + 1 : 0;

    for (let li = startIdx; li < lines.length; li++) {
      const line = lines[li];
      const joinedLine = line.items.map((it) => it.text).join(' ').trim();
      if (!joinedLine) continue;
      // Skip page footers (e.g. "第 2 页 共 6 页", "- 2 -")
      if (line.y > pageH * 0.92 && /^(?:第\s*\d+\s*页|-\s*\d+\s*-|\d+\s*\/\s*\d+)$/.test(joinedLine)) {
        continue;
      }
      // Skip repeated table header rows on subsequent pages
      const repeatedKwHits = line.items.filter((it) => HEADER_KEYWORD_RE.test(it.text)).length;
      if (p > headerPage && repeatedKwHits >= 3 && line.items.length >= Math.max(4, colCount - 2)) {
        continue;
      }

      const cells = Array.from({ length: colCount }, () => '');
      for (const sp of line.items) {
        const ci = findColIdx(sp);
        const piece = normalizePdfClockSpacing(sp.text.trim());
        if (!piece) continue;
        cells[ci] = cells[ci] ? `${cells[ci]} ${piece}` : piece;
      }
      if (cells.some(Boolean)) {
        rawVisualRows.push({ page: p, y: line.y, cells });
      }
    }
  }

  if (rawVisualRows.length < 2) return null;

  // Estimate normal line gap for non-indexed tables
  const gaps: number[] = [];
  for (let i = 1; i < rawVisualRows.length; i++) {
    if (rawVisualRows[i].page === rawVisualRows[i - 1].page) {
      const dy = rawVisualRows[i].y - rawVisualRows[i - 1].y;
      if (dy > 2 && dy < 80) gaps.push(dy);
    }
  }
  gaps.sort((a, b) => a - b);
  const medianGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : 14;

  // Merge multi-line wrapped rows into logical records
  const logicalRows: string[][] = [];
  let prevVisual: { page: number; y: number } | null = null;

  for (const vr of rawVisualRows) {
    const filledCols = vr.cells.filter(Boolean).length;
    const isNewRow = (() => {
      if (logicalRows.length === 0) return true;
      if (hasIndexCol) {
        return /^\d{1,4}$/.test(vr.cells[0].trim());
      }
      const hasCourse = courseColIdx >= 0 && vr.cells[courseColIdx].trim().length > 0;
      const hasTime = timeColIdx >= 0 && vr.cells[timeColIdx].trim().length > 0;
      const bigGap =
        prevVisual !== null &&
        prevVisual.page === vr.page &&
        vr.y - prevVisual.y > medianGap * 1.45;
      return (hasCourse && (hasTime || filledCols >= 3)) || (bigGap && filledCols >= 2);
    })();

    if (isNewRow) {
      logicalRows.push([...vr.cells]);
    } else {
      const cur = logicalRows[logicalRows.length - 1];
      for (let c = 0; c < colCount; c++) {
        if (vr.cells[c]) {
          cur[c] = joinCellContinuation(cur[c], vr.cells[c]);
        }
      }
    }
    prevVisual = { page: vr.page, y: vr.y };
  }

  if (logicalRows.length < 2) return null;

  const allMatrixRows = [headers, ...logicalRows];
  const grid: TableCellNode[][] = allMatrixRows.map((row, rIdx) =>
    row.map((val, cIdx) => ({
      text: normalizeCellMultilineText(val),
      row: rIdx,
      col: cIdx,
      rowSpan: 1,
      colSpan: 1,
      covered: false,
    })),
  );

  return {
    name: 'PDF 表格还原',
    rows: grid,
  };
}

/**
 * 将结构化表格矩阵转为按行对齐的 TSV 文本（便于本地规则解析器复用，展开纵向合并的关键列）
 */
export function structuredSheetToTsvText(sheet: StructuredTableSheet): string {
  const { rows } = sheet;
  if (rows.length === 0) return '';
  const colCount = rows[0].length;
  const activeVerticalText = Array.from({ length: colCount }, () => '');
  const activeVerticalUntil = Array.from({ length: colCount }, () => -1);

  const outLines: string[] = [];
  for (let r = 0; r < rows.length; r++) {
    const cols: string[] = [];
    let hasAny = false;
    for (let c = 0; c < colCount; c++) {
      const cell = rows[r]?.[c];
      let val = '';
      if (cell && !cell.covered) {
        val = cell.text.replace(/\n+/g, ' ').trim();
        if (cell.rowSpan > 1 && val) {
          activeVerticalText[c] = val;
          activeVerticalUntil[c] = r + cell.rowSpan - 1;
        }
      } else if (cell?.covered && r <= activeVerticalUntil[c]) {
        val = activeVerticalText[c];
      }
      if (val) hasAny = true;
      cols.push(val);
    }
    if (hasAny) outLines.push(cols.join('\t'));
  }
  return outLines.join('\n');
}
