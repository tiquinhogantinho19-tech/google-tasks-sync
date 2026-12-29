import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  buildCellMatrixFromExcel,
  extractHtmlTablesToMatrices,
  formatStructuredTablesForAi,
  reconstructGenericPdfTable,
  structuredSheetToTsvText,
  type MergeRange,
  type StructuredTableSheet,
} from './tableStructure';
import { measureImageDataUrl } from './imageVision';

export interface ExcelSheetData {
  name: string;
  rows: string[][];
}

export interface ExtractedDocument {
  kind: 'text' | 'html' | 'image';
  text: string;
  /** 专供 AI 高精度识别的带显式坐标 / 无损 Markdown 表格文本（不丢列、保留单元格内换行与合并跨度） */
  aiStructuredText?: string;
  /** 还原后的可视化结构化表格矩阵（Excel / Word / HTML / PDF 表格预览） */
  structuredTables?: StructuredTableSheet[];
  html?: string;
  imageDataUrl?: string;
  /** 支持多页扫描 PDF 或多张原图直接送入视觉模型 */
  imageDataUrls?: string[];
  imageMeta?: {
    width: number;
    height: number;
    byteSize: number;
    mimeType: string;
  };
  excelSheets?: ExcelSheetData[];
  /** 保留原文件句柄（用于 PDF 按需转高清页图或原文件直传 GLM-OCR） */
  sourceFile?: File;
  isPdf?: boolean;
  formatLabel: string;
  pageCount?: number;
  isScannedPdf?: boolean;
}

/**
 * 统一使用经过 viewport.transform 变换后的「真实视觉屏幕坐标」：
 * - x: 从左到右 (0 .. viewport.width)，自动兼容 0°/90°/180°/270° 旋转横向 PDF！
 * - y: 从上到下 (0 .. viewport.height)，数值越小越靠页面顶部！
 */
interface PdfSpan {
  page: number;
  x: number;
  y: number;
  w: number;
  text: string;
}

const WEEKDAY_HEADER_MAP: Record<string, number> = {
  星期一: 1,
  周一: 1,
  星期二: 2,
  周二: 2,
  星期三: 3,
  周三: 3,
  星期四: 4,
  周四: 4,
  星期五: 5,
  周五: 5,
  星期六: 6,
  周六: 6,
  星期日: 7,
  星期天: 7,
  周日: 7,
  周天: 7,
};

const WEEKDAY_TITLES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('文件读取失败'));
    };
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * 将任意 PDF（含复杂排版的文字版 PDF）逐页渲染为不裁边的高清无损 PNG（默认最多 6 页），
 * 供视觉大模型或 GLM-OCR 直接看图识别。
 */
export async function renderPdfFileToImages(file: File, maxPages = 6): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

  const buffer = await file.arrayBuffer();
  const baseUrl =
    typeof window !== 'undefined'
      ? new URL(import.meta.env.BASE_URL || '/', window.location.href).href
      : '/';

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: `${baseUrl}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${baseUrl}pdfjs/standard_fonts/`,
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;

  const out: string[] = [];
  try {
    const limit = Math.min(pdf.numPages, Math.max(1, maxPages));
    for (let pageNum = 1; pageNum <= limit; pageNum++) {
      let canvas: HTMLCanvasElement | null = null;
      try {
        const renderPage = await pdf.getPage(pageNum);
        const baseViewport = renderPage.getViewport({ scale: 1 });
        const longestSide = Math.max(baseViewport.width, baseViewport.height, 1);
        const fitScale = Math.min(2.5, 2400 / longestSide);
        const viewport = renderPage.getViewport({ scale: fitScale });
        canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await renderPage.render({ canvasContext: ctx, viewport, canvas }).promise;
          out.push(canvas.toDataURL('image/png'));
        }
        renderPage.cleanup?.();
      } catch {
        // ignore individual page render error
      } finally {
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    }
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
  return out;
}

/**
 * 合并同一视觉行内紧邻的字块（防止“星”“期”“一”或课名被拆成单字 span）
 */
function mergeAdjacentSpansOnSameLine(spans: PdfSpan[], yTol = 4.5, maxGap = 10): PdfSpan[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const lines: Array<{ page: number; y: number; items: PdfSpan[] }> = [];

  for (const sp of sorted) {
    const line = lines.find((l) => l.page === sp.page && Math.abs(l.y - sp.y) <= yTol);
    if (line) line.items.push(sp);
    else lines.push({ page: sp.page, y: sp.y, items: [sp] });
  }

  const merged: PdfSpan[] = [];
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    let cur = { ...line.items[0] };
    for (let i = 1; i < line.items.length; i++) {
      const next = line.items[i];
      const gap = next.x - (cur.x + cur.w);
      if (gap <= maxGap) {
        const spacer =
          gap > 2.5 && /[A-Za-z0-9]$/.test(cur.text) && /^[A-Za-z0-9]/.test(next.text) ? ' ' : '';
        cur.text = cur.text + spacer + next.text;
        cur.w = Math.max(cur.w, next.x + next.w - cur.x);
      } else {
        merged.push(cur);
        cur = { ...next };
      }
    }
    merged.push(cur);
  }
  return merged;
}

/**
 * 按视觉从上到下 (y 递增) 拼接同一列内的文字行
 */
function joinSpansByVisualLines(spans: PdfSpan[], yTol = 5): string[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const lines: Array<{ page: number; y: number; items: PdfSpan[] }> = [];

  for (const sp of sorted) {
    const match = lines.find((l) => l.page === sp.page && Math.abs(l.y - sp.y) <= yTol);
    if (match) match.items.push(sp);
    else lines.push({ page: sp.page, y: sp.y, items: [sp] });
  }

  return lines
    .map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      let out = '';
      for (let i = 0; i < line.items.length; i++) {
        const cur = line.items[i];
        if (i > 0) {
          const prev = line.items[i - 1];
          const gap = cur.x - (prev.x + prev.w);
          if (gap > 14) out += ' ';
          else if (gap > 2 && /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(cur.text)) {
            out += ' ';
          }
        }
        out += cur.text;
      }
      return out.trim();
    })
    .filter(Boolean);
}

/**
 * 识别多页教务课表 PDF（含 90°/270° 旋转横向 PDF）的 7 列星期视觉坐标边界，
 * 按「节次作息时间」和「周一~周日」精准分栏并自动跨页无缝拼接课程！
 */
function tryBuildColumnarTimetableText(
  allSpans: PdfSpan[],
  pageWidths: number[],
  pageHeights: number[],
): string | null {
  const page1Raw = allSpans.filter((s) => s.page === 1);
  if (page1Raw.length < 10) return null;

  const page1Merged = mergeAdjacentSpansOnSameLine(page1Raw, 5, 12);

  // 1. Find explicit 星期一..星期日 / 周一..周日 header row on page 1
  const headerCandidates = page1Merged
    .map((s) => {
      const cleaned = s.text.replace(/\s+/g, '');
      const day = WEEKDAY_HEADER_MAP[cleaned];
      return day ? { ...s, day, cx: s.x + s.w / 2 } : null;
    })
    .filter((x): x is PdfSpan & { day: number; cx: number } => Boolean(x));

  let weekdayHeaders: Array<PdfSpan & { day: number; cx: number }> = [];
  for (const cand of headerCandidates) {
    const rowGroup = headerCandidates.filter((other) => Math.abs(other.y - cand.y) <= 16);
    const uniqueDays = new Set(rowGroup.map((r) => r.day));
    if (uniqueDays.size >= 5 && uniqueDays.size > new Set(weekdayHeaders.map((r) => r.day)).size) {
      weekdayHeaders = rowGroup;
    }
  }

  let colBoundaries: number[] | null = null; // length 8: [monLeft, tueLeft, ..., sunLeft, sunRight]
  let headerYOnPage1: number | null = null;

  if (weekdayHeaders.length >= 5) {
    const byDay = new Map<number, { cx: number; y: number }>();
    for (const h of weekdayHeaders) {
      if (!byDay.has(h.day)) byDay.set(h.day, { cx: h.cx, y: h.y });
    }
    const sortedDays = Array.from(byDay.entries()).sort((a, b) => a[0] - b[0]);
    headerYOnPage1 = sortedDays[0][1].y;

    const diffs: number[] = [];
    for (let i = 1; i < sortedDays.length; i++) {
      const dayDelta = sortedDays[i][0] - sortedDays[i - 1][0];
      if (dayDelta > 0) {
        diffs.push((sortedDays[i][1].cx - sortedDays[i - 1][1].cx) / dayDelta);
      }
    }
    diffs.sort((a, b) => a - b);
    const colW = diffs.length > 0 ? diffs[Math.floor(diffs.length / 2)] : 100;
    const firstDay = sortedDays[0][0];
    const monCenter = sortedDays[0][1].cx - (firstDay - 1) * colW;

    const centers = Array.from({ length: 7 }, (_, i) => byDay.get(i + 1)?.cx ?? monCenter + i * colW);
    colBoundaries = [
      centers[0] - colW * 0.5,
      (centers[0] + centers[1]) / 2,
      (centers[1] + centers[2]) / 2,
      (centers[2] + centers[3]) / 2,
      (centers[3] + centers[4]) / 2,
      (centers[4] + centers[5]) / 2,
      (centers[5] + centers[6]) / 2,
      centers[6] + colW * 0.55,
    ];
  } else {
    // 2. Geometric fallback if weekday headers aren't in text layer
    const fullJoined = allSpans.map((s) => s.text).join(' ');
    const looksLikeTimetable =
      /\(\d{1,2}-\d{1,2}节\)/.test(fullJoined) &&
      /(?:场地:|教师:|教学班:|周\([单双]\)|课表)/.test(fullJoined);

    if (looksLikeTimetable) {
      const pageW = pageWidths[0] || 842;
      const clockSpans = allSpans.filter(
        (s) => /\d{2}:\d{2}/.test(s.text.trim()) && s.x < pageW * 0.2,
      );
      if (clockSpans.length >= 4) {
        const timeRight = Math.max(...clockSpans.map((s) => s.x + s.w)) + 6;
        const rightMargin = Math.max(pageW * 0.96, ...allSpans.map((s) => s.x + s.w));
        const colW = (rightMargin - timeRight) / 7;
        colBoundaries = Array.from({ length: 8 }, (_, i) => timeRight + i * colW);
      }
    }
  }

  if (!colBoundaries) return null;

  const monLeft = colBoundaries[0];
  const timeSpans: PdfSpan[] = [];
  const dayBuckets: PdfSpan[][] = Array.from({ length: 7 }, () => []);
  const footerSpans: PdfSpan[] = [];

  const page1H = pageHeights[0] || 595;
  const maxPage = Math.max(...allSpans.map((s) => s.page));
  const lastPageH = pageHeights[maxPage - 1] || 595;

  // Footer in visual screen coordinates is at the BOTTOM (larger y!)
  const lastPageFooterMinY = allSpans
    .filter(
      (s) =>
        s.page === maxPage &&
        s.y > lastPageH * 0.72 &&
        /(?:实践课程|其他课程|打印时间|★[:：]\s*讲课)/.test(s.text),
    )
    .reduce((minY, s) => Math.min(minY, s.y), Infinity);

  for (const sp of allSpans) {
    // Skip page 1 top header/title (smaller y = closer to top of page!)
    if (sp.page === 1 && headerYOnPage1 !== null && sp.y <= headerYOnPage1 + 8) {
      continue;
    }
    if (sp.page === 1 && sp.y < page1H * 0.14 && /(?:学年第\d学期|课表|学号[:：])/.test(sp.text)) {
      continue;
    }
    // Separate footer lines near bottom of last page
    if (sp.page === maxPage && lastPageFooterMinY < Infinity && sp.y >= lastPageFooterMinY - 6) {
      footerSpans.push(sp);
      continue;
    }

    // Use left-biased anchor so wrapped lines inside a cell stay in their exact column
    const anchorX = sp.x + Math.min(sp.w, 16) * 0.25;
    if (anchorX < monLeft) {
      timeSpans.push(sp);
    } else {
      let dayIdx = -1;
      for (let d = 0; d < 7; d++) {
        if (anchorX >= colBoundaries[d] && anchorX < colBoundaries[d + 1]) {
          dayIdx = d;
          break;
        }
      }
      if (dayIdx === -1 && anchorX >= colBoundaries[7]) dayIdx = 6;
      if (dayIdx >= 0) dayBuckets[dayIdx].push(sp);
    }
  }

  const populatedDays = dayBuckets.filter((b) => b.length > 0).length;
  if (populatedDays < 2) return null;

  // Extract left-column period schedule (1 08:00 08:45 .. 12 21:55 22:40)
  const timeTokens = joinSpansByVisualLines(timeSpans)
    .join(' ')
    .split(/\s+/)
    .filter(Boolean);
  const periodLines: string[] = [];
  for (let i = 0; i < timeTokens.length; i++) {
    const tok = timeTokens[i];
    if (/^(?:[1-9]|1[0-4])$/.test(tok)) {
      const pNum = Number(tok);
      const clocks: string[] = [];
      for (let j = i + 1; j < Math.min(timeTokens.length, i + 5); j++) {
        const nextTok = timeTokens[j];
        const range = nextTok.match(/^(\d{2}:\d{2})[-~](\d{2}:\d{2})$/);
        if (range) {
          clocks.push(range[1], range[2]);
          break;
        }
        if (/^\d{2}:\d{2}$/.test(nextTok)) {
          clocks.push(nextTok);
          if (clocks.length === 2) break;
        } else if (/^(?:[1-9]|1[0-4])$/.test(nextTok)) {
          break;
        }
      }
      if (clocks.length === 2) {
        periodLines.push(`第${pNum}节 ${clocks[0]}-${clocks[1]}`);
      }
    }
  }

  const sections: string[] = [];
  if (periodLines.length > 0) {
    sections.push(`【节次作息时间】\n${periodLines.join('\n')}`);
  }

  for (let d = 0; d < 7; d++) {
    const colLines = joinSpansByVisualLines(dayBuckets[d]);
    if (colLines.length === 0) continue;
    sections.push(`【${WEEKDAY_TITLES[d]}】\n${colLines.join('\n')}`);
  }

  const footerLines = joinSpansByVisualLines(footerSpans);
  if (footerLines.length > 0) {
    sections.push(`【其他与实践课程】\n${footerLines.join('\n')}`);
  }

  return sections.join('\n\n');
}

/**
 * 浏览器端本地解析 PDF（完整加载本地 CJK CMap + viewport.transform 兼容 0°/90°/180°/270° 旋转页面）
 */
async function extractPdfFile(file: File): Promise<ExtractedDocument> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

  const buffer = await file.arrayBuffer();
  const baseUrl =
    typeof window !== 'undefined'
      ? new URL(import.meta.env.BASE_URL || '/', window.location.href).href
      : '/';

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: `${baseUrl}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${baseUrl}pdfjs/standard_fonts/`,
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;

  try {
    const allSpans: PdfSpan[] = [];
    const pageWidths: number[] = [];
    const pageHeights: number[] = [];
    const rowPageLines: string[] = [];
    const maxPages = Math.min(pdf.numPages, 30);

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      pageWidths.push(viewport.width);
      pageHeights.push(viewport.height);
      const content = await page.getTextContent();
      page.cleanup?.();

      const pageSpans: PdfSpan[] = [];
      for (const rawItem of content.items) {
        if (!('str' in rawItem)) continue;
        const str = rawItem.str.trim();
        if (!str) continue;

        // Apply viewport.transform so rotated landscape PDFs (90°/270°) map into true screen (x, y)!
        const tx = pdfjs.Util.transform(viewport.transform, rawItem.transform);
        const visualX = Math.round(tx[4] * 10) / 10;
        const visualY = Math.round(tx[5] * 10) / 10;
        const visualW = Math.round(Math.abs('width' in rawItem ? Number(rawItem.width) || 0 : 0) * 10) / 10;

        const sp: PdfSpan = {
          page: pageNum,
          x: visualX,
          y: visualY,
          w: visualW,
          text: str,
        };
        pageSpans.push(sp);
        allSpans.push(sp);
      }

      // Standard row-by-row TSV fallback (visual y ascending = top-to-bottom)
      pageSpans.sort((a, b) => a.y - b.y || a.x - b.x);
      const rows: Array<{ y: number; items: PdfSpan[] }> = [];
      for (const sp of pageSpans) {
        const existing = rows.find((r) => Math.abs(r.y - sp.y) <= 4.5);
        if (existing) existing.items.push(sp);
        else rows.push({ y: sp.y, items: [sp] });
      }

      if (maxPages > 1) rowPageLines.push(`=== 第 ${pageNum} 页 ===`);
      for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        let line = '';
        for (let i = 0; i < row.items.length; i++) {
          if (i > 0) {
            const prev = row.items[i - 1];
            const gap = row.items[i].x - (prev.x + prev.w);
            line += gap > 22 ? '\t' : ' ';
          }
          line += row.items[i].text;
        }
        if (line.trim()) rowPageLines.push(line.trim());
      }
    }

    const columnarText = tryBuildColumnarTimetableText(allSpans, pageWidths, pageHeights);
    const genericPdfTable = !columnarText
      ? reconstructGenericPdfTable(allSpans, pageHeights)
      : null;
    const structuredTables = genericPdfTable ? [genericPdfTable] : undefined;
    const genericFormatted = genericPdfTable
      ? formatStructuredTablesForAi([genericPdfTable]).text
      : undefined;
    const genericTsv = genericPdfTable ? structuredSheetToTsvText(genericPdfTable) : '';
    const combinedText = (columnarText || genericTsv || rowPageLines.join('\n')).trim();
    const cleanCharCount = combinedText.replace(/=== 第 \d+ 页 ===|\s+/g, '').length;

    let imageDataUrl: string | undefined;
    const imageDataUrls: string[] = [];
    let isScannedPdf = false;
    if (cleanCharCount < 25 && pdf.numPages >= 1) {
      isScannedPdf = true;
      const maxRenderPages = Math.min(pdf.numPages, 6);
      for (let pageNum = 1; pageNum <= maxRenderPages; pageNum++) {
        let canvas: HTMLCanvasElement | null = null;
        try {
          const renderPage = await pdf.getPage(pageNum);
          const baseViewport = renderPage.getViewport({ scale: 1 });
          // Scale proportionally to crisp high-res without cropping wide landscape pages
          const longestSide = Math.max(baseViewport.width, baseViewport.height, 1);
          const fitScale = Math.min(2.5, 2400 / longestSide);
          const viewport = renderPage.getViewport({ scale: fitScale });
          canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await renderPage.render({ canvasContext: ctx, viewport, canvas }).promise;
            imageDataUrls.push(canvas.toDataURL('image/png'));
          }
          renderPage.cleanup?.();
        } catch {
          // ignore individual page render failure
        } finally {
          if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
          }
        }
      }
      imageDataUrl = imageDataUrls[0];
    }

    return {
      kind: isScannedPdf && imageDataUrl ? 'image' : 'text',
      text: combinedText,
      aiStructuredText: (columnarText || genericFormatted)?.trim() || undefined,
      structuredTables,
      imageDataUrl,
      imageDataUrls: imageDataUrls.length > 0 ? imageDataUrls : undefined,
      sourceFile: file,
      isPdf: true,
      formatLabel: isScannedPdf
        ? `扫描版 PDF (${imageDataUrls.length}/${pdf.numPages} 页 · 已转高清无损原图)`
        : columnarText
          ? `教务课表 PDF (${pdf.numPages} 页 · 已自动按星期分栏拼接)`
          : genericPdfTable
            ? `PDF 表格 (${pdf.numPages} 页 · 已按列坐标还原)`
            : `PDF 文档 (${pdf.numPages} 页)`,
      pageCount: pdf.numPages,
      isScannedPdf,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

async function extractExcelFile(file: File): Promise<ExtractedDocument> {
  const XLSX = await import('xlsx');
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });

  const sheetBlocks: string[] = [];
  const excelSheets: ExcelSheetData[] = [];
  const structuredSheets = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
    });

    const merges = sheet['!merges'] as MergeRange[] | undefined;

    // Build full lossless cell matrix (keeps internal linebreaks & all row/col merges) for AI
    structuredSheets.push(buildCellMatrixFromExcel(rawRows, merges, sheetName));

    const grid: string[][] = rawRows.map((r) =>
      Array.isArray(r) ? r.map((c) => String(c ?? '').replace(/\s+/g, ' ').trim()) : [],
    );

    // Unmerge vertical (single-column) merged cells such as weekday columns (A4:A9 = "一")
    if (Array.isArray(merges)) {
      for (const m of merges) {
        if (m.s.c === m.e.c && m.e.r > m.s.r) {
          const val = grid[m.s.r]?.[m.s.c] ?? '';
          if (!val) continue;
          for (let r = m.s.r + 1; r <= m.e.r; r++) {
            if (!grid[r]) continue;
            while (grid[r].length <= m.s.c) grid[r].push('');
            if (!grid[r][m.s.c]) grid[r][m.s.c] = val;
          }
        }
      }
    }

    const nonEmptyRows = grid.filter((r) => r.some((cell) => cell.length > 0));
    if (nonEmptyRows.length === 0) continue;

    excelSheets.push({ name: sheetName, rows: nonEmptyRows });

    if (workbook.SheetNames.length > 1) {
      sheetBlocks.push(`=== 工作表: ${sheetName} ===`);
    }
    for (const r of nonEmptyRows) {
      sheetBlocks.push(r.join('\t'));
    }
  }

  const structuredAi = formatStructuredTablesForAi(structuredSheets);

  const nonEmptyStructured = structuredSheets.filter((s) =>
    s.rows.some((r) => r.some((c) => !c.covered && c.text.length > 0)),
  );

  return {
    kind: 'text',
    text: sheetBlocks.join('\n').trim(),
    aiStructuredText: structuredAi.text || undefined,
    structuredTables: nonEmptyStructured.length > 0 ? nonEmptyStructured : undefined,
    excelSheets,
    sourceFile: file,
    formatLabel: structuredAi.isWeeklyCoordinate
      ? `Excel 课表 (${workbook.SheetNames.length} 个工作表 · 已还原星期节次坐标)`
      : `Excel 表格 (${workbook.SheetNames.length} 个工作表 · 已还原单元格结构)`,
  };
}

async function extractDocxFile(file: File): Promise<ExtractedDocument> {
  const mammoth = await import('mammoth');
  const buffer = await file.arrayBuffer();
  const [htmlRes, rawRes] = await Promise.all([
    mammoth.convertToHtml({ arrayBuffer: buffer }),
    mammoth.extractRawText({ arrayBuffer: buffer }),
  ]);

  const html = htmlRes.value || '';
  const hasTable = /<table[\s>]/i.test(html);

  let structuredText = rawRes.value.trim();
  let aiStructuredText: string | undefined;
  let structuredTables: StructuredTableSheet[] | undefined;
  if (hasTable) {
    const matrices = extractHtmlTablesToMatrices(html);
    if (matrices.length > 0) structuredTables = matrices;
    const formatted = formatStructuredTablesForAi(matrices);
    if (formatted.text) aiStructuredText = formatted.text;

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const lines: string[] = [];
    doc.querySelectorAll('table tr').forEach((tr) => {
      const cells = Array.from(tr.querySelectorAll('th,td')).map((td) =>
        (td.textContent || '').replace(/\s+/g, ' ').trim(),
      );
      if (cells.some(Boolean)) lines.push(cells.join('\t'));
    });
    if (lines.length > 0) {
      structuredText = lines.join('\n');
    }
  }

  return {
    kind: hasTable ? 'html' : 'text',
    text: structuredText,
    aiStructuredText,
    structuredTables,
    html: hasTable ? html : undefined,
    sourceFile: file,
    formatLabel: hasTable ? 'Word 表格文档 (.docx · 已还原表格结构)' : 'Word 文档 (.docx)',
  };
}

export async function extractDocumentContent(file: File): Promise<ExtractedDocument> {
  const name = file.name.toLowerCase();

  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(name)) {
    // Lossless original image read: zero resizing, zero re-encoding compression
    const imageDataUrl = await readFileAsDataUrl(file);
    const { width, height } = await measureImageDataUrl(imageDataUrl);
    return {
      kind: 'image',
      text: '',
      imageDataUrl,
      imageDataUrls: [imageDataUrl],
      imageMeta: {
        width,
        height,
        byteSize: file.size,
        mimeType: file.type || 'image/png',
      },
      formatLabel:
        width > 0 && height > 0
          ? `原图 (${width}×${height})`
          : '图片原图',
    };
  }

  if (name.endsWith('.pdf') || file.type === 'application/pdf') {
    return extractPdfFile(file);
  }

  if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
    return extractExcelFile(file);
  }

  if (name.endsWith('.docx')) {
    return extractDocxFile(file);
  }

  let text = await file.text();
  const isHtml = /\.html?$/.test(name) || file.type === 'text/html' || /<table[\s>]/i.test(text);
  // 部分旧教务系统仍以 GB2312/GBK 导出网页。优先保留浏览器另存为的有效 UTF-8。
  if (isHtml && text.includes('\uFFFD') &&
      /charset\s*=\s*["']?(?:gb2312|gbk|gb18030)/i.test(text.slice(0, 4096))) {
    text = new TextDecoder('gb18030').decode(await file.arrayBuffer());
  }
  let preview = text;
  let aiStructuredText: string | undefined;
  let structuredTables: StructuredTableSheet[] | undefined;
  if (isHtml) {
    const matrices = extractHtmlTablesToMatrices(text);
    if (matrices.length > 0) {
      structuredTables = matrices;
      const formatted = formatStructuredTablesForAi(matrices);
      if (formatted.text) aiStructuredText = formatted.text;
    }

    // 保留原始表格供本地解析，文字预览只使用正文。
    const template = document.createElement('template');
    template.innerHTML = text;
    const body = template.content;
    body.querySelectorAll(
      'script, style, title, noscript, iframe, input, textarea, select, button, [hidden], ' +
      '[aria-hidden="true"], .sr-only, [style*="display:none" i], [style*="display: none" i]',
    ).forEach(el => el.remove());
    body.querySelectorAll('td, th').forEach(el => el.after('\t'));
    body.querySelectorAll('tr, br, div, p').forEach(el => el.after('\n'));
    preview = (body.textContent || '').replace(/\n\s*\n/g, '\n').trim();
  }
  return {
    kind: isHtml ? 'html' : 'text',
    text: preview,
    aiStructuredText,
    structuredTables,
    html: isHtml ? text : undefined,
    sourceFile: file,
    formatLabel: name.endsWith('.ics')
      ? 'iCalendar (.ics)'
      : name.endsWith('.csv')
        ? 'CSV 表格'
        : name.endsWith('.json')
          ? 'JSON 文件'
          : isHtml
            ? (aiStructuredText ? 'HTML 课表网页（已还原行列坐标）' : 'HTML 网页')
            : '文本文件',
  };
}
