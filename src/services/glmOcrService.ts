/**
 * 智谱 GLM-OCR（layout_parsing）高精度文档与表格版面解析服务：
 * - 支持直接上传原 PDF（≤100页 / ≤50MB）与高清图片（PNG/JPG/WebP），无需先压成纯文本；
 * - 精准识别复杂表格、合并单元格（rowspan/colspan）、折行表头，返回结构化 HTML 表格与 Markdown；
 * - 解析产物可直接对接本地表格预览、本地规则提取，或交给任意大模型（含纯文本 DeepSeek）做高精度 JSON 提取。
 */

import type { AiConfig } from '../types';
import { resolveGlmOcrCredentials } from './aiConfigStore.ts';
import {
  extractHtmlTablesToMatrices,
  formatStructuredTablesForAi,
  parseMarkdownPipeTablesToMatrices,
  structuredSheetToTsvText,
  type StructuredTableSheet,
} from '../utils/tableStructure.ts';

export interface GlmOcrParsedResult {
  /** GLM-OCR 原始返回的 Markdown / HTML 混合内容 */
  rawMarkdown: string;
  /** 提取出的全部结构化表格矩阵（用于可视化表格预览） */
  tables: StructuredTableSheet[];
  /** 专供 AI 下游提取的显式坐标 / 无损 Markdown 文本 */
  aiStructuredText: string;
  /** 对齐后的纯文本 / TSV（兼容本地规则解析器） */
  plainText: string;
  /** 若包含 HTML <table>，保留原始 HTML 供课表 HTML 解析器使用 */
  html?: string;
  pageCount: number;
}

interface LayoutDetailBlock {
  label?: string;
  content?: string;
  text?: string;
}

interface GlmOcrApiResponse {
  id?: string;
  model?: string;
  md_results?: string;
  layout_details?: LayoutDetailBlock[][];
  data_info?: {
    num_pages?: number;
  };
  error?: {
    code?: string | number;
    message?: string;
  };
  message?: string;
}

/**
 * 纯函数：把 GLM-OCR 返回的 md_results（含 HTML <table> 或 Markdown 管道表）转为统一的表格矩阵与结构化文本
 */
export function parseGlmOcrStructuredOutput(
  mdResults: string,
  pageCount = 1,
): GlmOcrParsedResult {
  const cleanedMd = (mdResults || '').replace(/\r\n?/g, '\n').trim();
  const hasHtmlTable = /<table[\s>]/i.test(cleanedMd);

  const tables: StructuredTableSheet[] = [];
  if (hasHtmlTable) {
    const htmlTables = extractHtmlTablesToMatrices(cleanedMd);
    htmlTables.forEach((tbl, idx) => {
      tables.push({
        ...tbl,
        name: htmlTables.length > 1 ? `GLM-OCR 表格 ${idx + 1}` : 'GLM-OCR 表格',
      });
    });
  }

  const mdPipeTables = parseMarkdownPipeTablesToMatrices(
    cleanedMd.replace(/<table\b[\s\S]*?<\/table>/gi, ''),
    'GLM-OCR 表格',
  );
  tables.push(...mdPipeTables);

  let aiStructuredText = cleanedMd;
  let plainText = cleanedMd;

  if (tables.length > 0) {
    const formatted = formatStructuredTablesForAi(tables);
    // Keep non-table heading/notes context alongside structured tables
    const proseOutsideTables = cleanedMd
      .replace(/<table\b[\s\S]*?<\/table>/gi, '')
      .replace(/^\|.*\|$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (formatted.text) {
      aiStructuredText = proseOutsideTables
        ? `${proseOutsideTables}\n\n${formatted.text}`
        : formatted.text;
    }

    const tsvJoined = tables
      .map((t) => structuredSheetToTsvText(t))
      .filter(Boolean)
      .join('\n\n');
    if (tsvJoined) {
      plainText = tsvJoined;
    }
  }

  return {
    rawMarkdown: cleanedMd,
    tables,
    aiStructuredText,
    plainText,
    html: hasHtmlTable ? cleanedMd : undefined,
    pageCount: Math.max(1, pageCount),
  };
}

function collectFallbackMarkdownFromLayout(layoutDetails?: LayoutDetailBlock[][]): string {
  if (!Array.isArray(layoutDetails)) return '';
  const pages: string[] = [];
  layoutDetails.forEach((pageBlocks, idx) => {
    if (!Array.isArray(pageBlocks)) return;
    const parts = pageBlocks
      .map((b) => (typeof b?.content === 'string' ? b.content : typeof b?.text === 'string' ? b.text : '').trim())
      .filter(Boolean);
    if (parts.length > 0) {
      if (layoutDetails.length > 1) pages.push(`=== 第 ${idx + 1} 页 ===\n${parts.join('\n')}`);
      else pages.push(parts.join('\n'));
    }
  });
  return pages.join('\n\n').trim();
}

export async function parseFileWithGlmOcr(
  config: AiConfig,
  input: {
    fileDataUrl: string;
    startPageId?: number;
    endPageId?: number;
    timeoutMs?: number;
  },
): Promise<GlmOcrParsedResult> {
  const creds = resolveGlmOcrCredentials(config);
  if (!creds.enabled || !creds.apiKey) {
    throw new Error('请先在「AI 助手 → 模型与 API 设置」中开启并填写智谱 GLM-OCR API Key');
  }

  const controller = new AbortController();
  const timeoutMs = input.timeoutMs ?? 120_000;
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  const payload: Record<string, unknown> = {
    model: 'glm-ocr',
    file: input.fileDataUrl,
    return_crop_images: false,
    need_layout_visualization: false,
  };
  if (input.startPageId && input.startPageId >= 1) {
    payload.start_page_id = input.startPageId;
  }
  if (input.endPageId && input.endPageId >= 1) {
    payload.end_page_id = input.endPageId;
  }

  let resp: Response;
  try {
    resp = await fetch(creds.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`GLM-OCR 解析超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请缩小页数或重试`);
    }
    throw new Error(`GLM-OCR 网络请求失败：${err instanceof Error ? err.message : '请检查网络与接口地址'}`);
  } finally {
    globalThis.clearTimeout(timer);
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    if (resp.status === 401) throw new Error('GLM-OCR API Key 无效或已过期（HTTP 401）');
    if (resp.status === 429) throw new Error('GLM-OCR 请求过于频繁或账户余额不足（HTTP 429）');
    if (resp.status === 413) throw new Error('文件体积超过 GLM-OCR 限制（图片 ≤ 10MB，PDF ≤ 50MB）');
    throw new Error(`GLM-OCR 返回错误（HTTP ${resp.status}）：${errText.slice(0, 160)}`);
  }

  const json = (await resp.json()) as GlmOcrApiResponse;
  if (json.error?.message) {
    throw new Error(`GLM-OCR 错误：${json.error.message}`);
  }

  const md =
    (typeof json.md_results === 'string' && json.md_results.trim()) ||
    collectFallbackMarkdownFromLayout(json.layout_details);

  if (!md) {
    throw new Error('GLM-OCR 未返回有效识别内容，请确认文件清晰未加密');
  }

  const pageCount = Number(json.data_info?.num_pages) || json.layout_details?.length || 1;
  return parseGlmOcrStructuredOutput(md, pageCount);
}

/**
 * 批量用 GLM-OCR 解析多张原图或单份 PDF，并合并所有还原后的表格与 Markdown
 */
export async function parseBatchWithGlmOcr(
  config: AiConfig,
  fileDataUrls: string[],
): Promise<GlmOcrParsedResult> {
  const valid = fileDataUrls.filter(Boolean);
  if (valid.length === 0) {
    throw new Error('没有可供 GLM-OCR 解析的 PDF 或图片');
  }
  if (valid.length === 1) {
    return parseFileWithGlmOcr(config, { fileDataUrl: valid[0] });
  }

  const allMd: string[] = [];
  const allTables: StructuredTableSheet[] = [];
  const allAi: string[] = [];
  const allPlain: string[] = [];
  const allHtml: string[] = [];
  let totalPages = 0;

  for (let i = 0; i < valid.length; i++) {
    const res = await parseFileWithGlmOcr(config, { fileDataUrl: valid[i] });
    totalPages += res.pageCount;
    allMd.push(`<!-- 图片 ${i + 1}/${valid.length} -->\n${res.rawMarkdown}`);
    res.tables.forEach((tbl, tIdx) => {
      allTables.push({
        ...tbl,
        name: `图${i + 1}${res.tables.length > 1 ? `-表${tIdx + 1}` : ''}`,
      });
    });
    if (res.aiStructuredText) allAi.push(`=== 第 ${i + 1} 张图（GLM-OCR）===\n${res.aiStructuredText}`);
    if (res.plainText) allPlain.push(res.plainText);
    if (res.html) allHtml.push(res.html);
  }

  return {
    rawMarkdown: allMd.join('\n\n'),
    tables: allTables,
    aiStructuredText: allAi.join('\n\n'),
    plainText: allPlain.join('\n\n'),
    html: allHtml.length > 0 ? allHtml.join('\n') : undefined,
    pageCount: totalPages,
  };
}

/**
 * 轻量连通性测试：生成一张带文字的小 PNG 测一次 GLM-OCR layout_parsing 接口
 */
export async function testGlmOcrConnection(config: AiConfig): Promise<string> {
  let probeDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAADklEQVQI12P4//8/AwAI/AL+X2z2GQAAAABJRU5ErkJggg==';
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 220;
      canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#111111';
        ctx.font = 'bold 26px sans-serif';
        ctx.fillText('GLM-OCR OK', 24, 42);
        probeDataUrl = canvas.toDataURL('image/png');
      }
    } catch {
      // keep tiny png probe
    }
  }
  const res = await parseFileWithGlmOcr(config, {
    fileDataUrl: probeDataUrl,
    timeoutMs: 25_000,
  });
  return res.rawMarkdown.slice(0, 40) || '连接成功';
}
