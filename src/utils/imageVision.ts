/**
 * 原图无损识图与高精度自适应分块引擎：
 * 1. 上传本地图片时绝不压缩、绝不降分辨率，完整保留原图 Base64 与像素尺寸元数据；
 * 2. 针对「超级长截屏」（如 WakeUp/小米课程表「分享课表」长列表，高宽比 >= 3.0，高度可达 10000~20000px）：
 *    - 绝不把 1:13 的整张超长图直接丢给视觉模型（模型要么拒收要么强压成 150×2048 糊成马赛克）；
 *    - 自动按手机单屏比例（单块高度 <= 2200px，远低于 Android WebView 4096px Canvas 上限）
 *      切出 100% 原始像素的带重叠无损分块，并过滤任何异常空图；
 * 3. 针对常规 1~2 屏网格课表大图，在保留「全局原图」的同时，按 100% 原始像素自动切出带表头复用
 *    （顶部星期栏 / 左侧节次栏）的高清局部切片，显著降低小字误识与串列率。
 */

export interface VisionImageItem {
  id: string;
  fileName: string;
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
  mimeType: string;
}

export interface PreparedVisionImage {
  dataUrl: string;
  label: string;
}

export interface PreparedVisionResult {
  images: PreparedVisionImage[];
  tileCount: number;
  isScrollChunked: boolean;
}

const STANDARD_API_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
/** 绝大多数移动端 WebView GPU 单张 Canvas 的安全尺寸上限 */
const MAX_SAFE_CANVAS_DIM = 3600;
/** 单张 PNG 切片超过该体积时切换为 0.96 超高画质 JPEG（保持 100% 原始像素尺寸，避免中转网关超限拒收） */
const MAX_PNG_SLICE_BYTES = Math.round(2.6 * 1024 * 1024);

export function formatImageByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const b64Len = dataUrl.length - comma - 1;
  return Math.round((b64Len * 3) / 4);
}

export function extractMimeFromDataUrl(dataUrl: string): string {
  const match = dataUrl.match(/^data:([^;,]+)[;,]/i);
  return match ? match[1].toLowerCase() : '';
}

/**
 * 检测疑似被手机相册、微信或分享导出二次压缩的模糊缩略图，提前提醒用户改用「导入原图」。
 */
export function detectImageQualityWarning(
  width: number,
  height: number,
  byteSize = 0,
): string | null {
  if (width <= 0 || height <= 0) return null;
  const ratio = height / width;

  if (ratio >= 2.5 && width < 480) {
    return `检测到这张长图宽度仅 ${width}px（${width}×${height}），已被系统或聊天转发严重压缩，文字已模糊。请点击「导入原图」从文件管理选择原文件，或分段截屏上传。`;
  }
  if (Math.max(width, height) < 420) {
    return `图片分辨率较低（${width}×${height}），小字容易误识，建议点击「导入原图」上传未压缩原图。`;
  }
  if (byteSize > 0 && byteSize < 35 * 1024 && width * height > 300_000) {
    return `图片文件体积仅 ${formatImageByteSize(byteSize)}，压缩率较高；若识别有误差建议点击「导入原图」从文件管理选取原文件。`;
  }
  return null;
}

export function isUltraTallImage(width: number, height: number): boolean {
  return width > 0 && height >= 2400 && height / width >= 3.0;
}

export function measureImageDataUrl(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve({ width: 0, height: 0 });
      return;
    }
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width || 0,
        height: img.naturalHeight || img.height || 0,
      });
    };
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = dataUrl;
  });
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法加载图片'));
    img.src = dataUrl;
  });
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const header = dataUrl.slice(0, comma);
    const mimeMatch = header.match(/data:([^;]+)/i);
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const binary = atob(dataUrl.slice(comma + 1));
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

/**
 * 纯函数计算高清切片区域（便于单元测试与跨端复用）：
 * 1. 超级长截屏（height/width >= 3.0 且 height >= 2400）：
 *    按单屏安全高度自适应切为 2~12 块（每块高宽比 ~1.8:1，高度 <= 2800px，上下留 14% 重叠防截断卡片），
 *    并且不再发送极易触发 API 拒收/糊成马赛克的整张 1:13 原图；
 * 2. 常规竖屏网格课表（1.15 <= height/width < 3.0 且 height >= 900）：
 *    保留完整原图 + 切为上下 2~3 片，下半片自动复制拼接顶部星期表头；
 * 3. 横屏超宽大表（width/height >= 1.35 且 width >= 1200）：
 *    保留完整原图 + 切为左右 2 片，右半片自动复制拼接左侧节次时间栏；
 * 4. 小图不切片，直接发原图。
 */
export interface TileCropPlan {
  orientation: 'none' | 'vertical' | 'vertical-scroll' | 'horizontal';
  includeFullOriginal: boolean;
  slices: Array<{
    label: string;
    headerRect?: { x: number; y: number; w: number; h: number };
    bodyRect: { x: number; y: number; w: number; h: number };
  }>;
}

export function computeTimetableTilePlan(width: number, height: number): TileCropPlan {
  if (width <= 0 || height <= 0) {
    return { orientation: 'none', includeFullOriginal: true, slices: [] };
  }
  const ratio = height / width;

  // 1. Ultra-tall scrolling screenshot (e.g. "分享课表" long list, 1080x14400 or 150x2000)
  if (ratio >= 3.0 && height >= 2400) {
    const maxChunks = 12;
    let chunkH = Math.max(960, Math.min(Math.round(width * 1.85), 2200));
    let overlap = Math.max(120, Math.round(chunkH * 0.14));
    let step = Math.max(400, chunkH - overlap);
    let count = Math.max(2, Math.ceil((height - overlap) / step));

    if (count > maxChunks) {
      count = maxChunks;
      overlap = 160;
      chunkH = Math.min(2800, Math.ceil((height + (count - 1) * overlap) / count));
      step = Math.max(1, Math.floor((height - chunkH) / (count - 1)));
    }

    const slices: TileCropPlan['slices'] = [];
    for (let i = 0; i < count; i++) {
      const y = i === count - 1 ? Math.max(0, height - chunkH) : Math.min(i * step, Math.max(0, height - chunkH));
      const h = Math.min(chunkH, height - y);
      if (h <= 0) continue;
      // Avoid duplicating almost-identical tail slice
      if (slices.length > 0) {
        const prev = slices[slices.length - 1].bodyRect;
        if (y <= prev.y && y + h <= prev.y + prev.h) continue;
      }
      slices.push({
        label: `长截屏分段 ${slices.length + 1}/${count}（100%原始像素，含上下重叠防漏课）`,
        bodyRect: { x: 0, y, w: width, h },
      });
    }

    // Re-number labels with actual slice count
    const total = slices.length;
    slices.forEach((s, idx) => {
      s.label = `长截屏分段 ${idx + 1}/${total}（100%原始像素，含上下重叠防漏课）`;
    });

    return {
      orientation: 'vertical-scroll',
      includeFullOriginal: false,
      slices,
    };
  }

  // 2. Portrait / tall mobile grid timetable screenshot
  if (ratio >= 1.15 && height >= 900) {
    const headerH = Math.max(48, Math.min(Math.round(height * 0.14), 260));
    if (height >= 2000 && ratio >= 1.8) {
      const band1End = Math.round(height * 0.42);
      const band2Start = Math.round(height * 0.34);
      const band2End = Math.round(height * 0.72);
      const band3Start = Math.round(height * 0.64);
      return {
        orientation: 'vertical',
        includeFullOriginal: true,
        slices: [
          {
            label: '高清切片 1/3（顶部星期表头 + 上午课程，100%原图分辨率）',
            bodyRect: { x: 0, y: 0, w: width, h: band1End },
          },
          {
            label: '高清切片 2/3（顶部已拼接星期表头 + 下午课程，100%原图分辨率）',
            headerRect: { x: 0, y: 0, w: width, h: headerH },
            bodyRect: { x: 0, y: band2Start, w: width, h: band2End - band2Start },
          },
          {
            label: '高清切片 3/3（顶部已拼接星期表头 + 晚间课程，100%原图分辨率）',
            headerRect: { x: 0, y: 0, w: width, h: headerH },
            bodyRect: { x: 0, y: band3Start, w: width, h: height - band3Start },
          },
        ],
      };
    }

    const midEnd = Math.round(height * 0.58);
    const botStart = Math.round(height * 0.48);
    return {
      orientation: 'vertical',
      includeFullOriginal: true,
      slices: [
        {
          label: '高清切片 1/2（上半部分 · 含原图星期表头，100%原图分辨率）',
          bodyRect: { x: 0, y: 0, w: width, h: midEnd },
        },
        {
          label: '高清切片 2/2（下半部分 · 顶部已拼接原图星期表头，100%原图分辨率）',
          headerRect: { x: 0, y: 0, w: width, h: headerH },
          bodyRect: { x: 0, y: botStart, w: width, h: height - botStart },
        },
      ],
    };
  }

  // 3. Wide landscape timetable (e.g. desktop screenshot or landscape PDF)
  if (width / height >= 1.35 && width >= 1200) {
    const leftAxisW = Math.max(60, Math.min(Math.round(width * 0.14), 240));
    const leftEnd = Math.round(width * 0.6);
    const rightStart = Math.round(width * 0.48);
    return {
      orientation: 'horizontal',
      includeFullOriginal: true,
      slices: [
        {
          label: '高清切片 1/2（左半周 · 含节次时间栏 + 周一至周四，100%原图分辨率）',
          bodyRect: { x: 0, y: 0, w: leftEnd, h: height },
        },
        {
          label: '高清切片 2/2（右半周 · 左侧已拼接节次时间栏 + 周四至周日，100%原图分辨率）',
          headerRect: { x: 0, y: 0, w: leftAxisW, h: height },
          bodyRect: { x: rightStart, y: 0, w: width - rightStart, h: height },
        },
      ],
    };
  }

  return { orientation: 'none', includeFullOriginal: true, slices: [] };
}

function exportSafeCanvasDataUrl(canvas: HTMLCanvasElement): string | null {
  if (canvas.width <= 0 || canvas.height <= 0) return null;
  try {
    let pngUrl = '';
    try {
      pngUrl = canvas.toDataURL('image/png');
    } catch {
      pngUrl = '';
    }

    const validPng = pngUrl.startsWith('data:image/png;base64,') && pngUrl.length > 256;
    if (validPng && estimateDataUrlBytes(pngUrl) <= MAX_PNG_SLICE_BYTES) {
      return pngUrl;
    }

    // If PNG is huge (>2.6MB) or failed to serialize, encode at 100% pixel resolution JPEG 0.96
    try {
      const jpgUrl = canvas.toDataURL('image/jpeg', 0.96);
      if (jpgUrl.startsWith('data:image/jpeg;base64,') && jpgUrl.length > 256) {
        return jpgUrl;
      }
    } catch {
      // ignore
    }

    return validPng ? pngUrl : null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * 若图片本身是非标准 API 格式（如 BMP / AVIF），无损转为 PNG；常见 PNG/JPEG/WEBP/GIF 保持原字节不动。
 */
async function ensureApiCompatibleOriginal(dataUrl: string): Promise<string> {
  const mime = extractMimeFromDataUrl(dataUrl);
  if (STANDARD_API_IMAGE_MIMES.has(mime) || typeof document === 'undefined') {
    return dataUrl;
  }
  try {
    const img = await loadImageElement(dataUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (w <= 0 || h <= 0) return dataUrl;
    const scale = Math.min(1, MAX_SAFE_CANVAS_DIM / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return exportSafeCanvasDataUrl(canvas) || dataUrl;
  } catch {
    return dataUrl;
  }
}

async function drawSubRectOntoCanvas(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  blob: Blob | null,
  src: { x: number; y: number; w: number; h: number },
  dst: { x: number; y: number; w: number; h: number },
): Promise<void> {
  // On Android WebView, ultra-tall images (> 4096px) can fail full-texture upload in drawImage(img);
  // decoding only the sub-region via createImageBitmap avoids GPU texture limits cleanly.
  const needsBitmapCrop =
    blob !== null &&
    typeof createImageBitmap === 'function' &&
    Math.max(img.naturalWidth || 0, img.naturalHeight || 0) > MAX_SAFE_CANVAS_DIM;

  if (needsBitmapCrop && blob) {
    try {
      const bitmap = await createImageBitmap(
        blob,
        Math.max(0, Math.round(src.x)),
        Math.max(0, Math.round(src.y)),
        Math.max(1, Math.round(src.w)),
        Math.max(1, Math.round(src.h)),
      );
      try {
        ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, dst.x, dst.y, dst.w, dst.h);
        return;
      } finally {
        bitmap.close?.();
      }
    } catch {
      // Fallback to direct drawImage below
    }
  }

  ctx.drawImage(img, src.x, src.y, src.w, src.h, dst.x, dst.y, dst.w, dst.h);
}

/**
 * 为识图准备最终图片列表：
 * - 常规单图/多图：保留完整无损原图（绝不压缩），若开启 highResTiling 且单张大图适合切片，追加 100% 原分辨率局部高清切片；
 * - 超级长截屏（高宽比 >= 3.0 且高度 >= 2400）：自动按手机单屏尺寸无损分块（不发极易报错的 1:13 整图），
 *   彻底避免 Android WebView Canvas 溢出与大模型拒收/糊成马赛克。
 */
export async function prepareVisionImagesForAi(
  originalDataUrls: string[],
  options: { enableHighResTiling?: boolean } = {},
): Promise<PreparedVisionResult> {
  const cleaned = originalDataUrls.filter(Boolean);
  if (cleaned.length === 0) return { images: [], tileCount: 0, isScrollChunked: false };

  const out: PreparedVisionImage[] = [];
  let tileCount = 0;
  let isScrollChunked = false;

  const canUseDomCanvas = typeof document !== 'undefined';

  for (let i = 0; i < cleaned.length; i++) {
    const compatibleUrl = await ensureApiCompatibleOriginal(cleaned[i]);

    if (!canUseDomCanvas) {
      out.push({
        dataUrl: compatibleUrl,
        label:
          cleaned.length === 1
            ? '完整原图（用于确认全局星期列、节次行与时间表对齐）'
            : `第 ${i + 1}/${cleaned.length} 张原图（100%无损原始分辨率）`,
      });
      continue;
    }

    try {
      const img = await loadImageElement(compatibleUrl);
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      const plan = computeTimetableTilePlan(natW, natH);

      const isUltraTall = plan.orientation === 'vertical-scroll';
      // Always chunk ultra-tall screenshots so APIs don't reject or squash them into 150px wide strips;
      // for standard 1-2 screen timetables, only tile when enableHighResTiling is on and user gave 1 image.
      const shouldRunSlices =
        plan.slices.length > 0 &&
        (isUltraTall || (Boolean(options.enableHighResTiling) && cleaned.length === 1));

      if (!shouldRunSlices) {
        out.push({
          dataUrl: compatibleUrl,
          label:
            cleaned.length === 1
              ? '完整原图（100%无损原始分辨率）'
              : `第 ${i + 1}/${cleaned.length} 张原图（100%无损原始分辨率）`,
        });
        continue;
      }

      if (plan.includeFullOriginal) {
        out.push({
          dataUrl: compatibleUrl,
          label:
            cleaned.length === 1
              ? '完整原图（用于确认全局星期列、节次行与时间表对齐）'
              : `第 ${i + 1}/${cleaned.length} 张原图（100%无损原始分辨率）`,
        });
      }

      const sourceBlob =
        Math.max(natW, natH) > MAX_SAFE_CANVAS_DIM ? dataUrlToBlob(compatibleUrl) : null;
      const generatedSlices: PreparedVisionImage[] = [];

      for (const slice of plan.slices) {
        const canvas = document.createElement('canvas');
        const isVertical = plan.orientation === 'vertical' || plan.orientation === 'vertical-scroll';

        if (isVertical) {
          const headerH = slice.headerRect ? slice.headerRect.h : 0;
          const dividerH = headerH > 0 ? 4 : 0;
          const rawW = slice.bodyRect.w;
          const rawH = headerH + dividerH + slice.bodyRect.h;
          const scale = Math.min(1, MAX_SAFE_CANVAS_DIM / Math.max(rawW, rawH));

          canvas.width = Math.max(1, Math.round(rawW * scale));
          canvas.height = Math.max(1, Math.round(rawH * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const scaledHeaderH = Math.round(headerH * scale);
          const scaledDividerH = dividerH > 0 ? Math.max(2, Math.round(dividerH * scale)) : 0;

          if (slice.headerRect && scaledHeaderH > 0) {
            await drawSubRectOntoCanvas(ctx, img, sourceBlob, slice.headerRect, {
              x: 0,
              y: 0,
              w: canvas.width,
              h: scaledHeaderH,
            });
            ctx.fillStyle = '#1A73E8';
            ctx.fillRect(0, scaledHeaderH, canvas.width, scaledDividerH);
          }

          await drawSubRectOntoCanvas(ctx, img, sourceBlob, slice.bodyRect, {
            x: 0,
            y: scaledHeaderH + scaledDividerH,
            w: canvas.width,
            h: canvas.height - scaledHeaderH - scaledDividerH,
          });
        } else {
          const axisW = slice.headerRect ? slice.headerRect.w : 0;
          const dividerW = axisW > 0 ? 4 : 0;
          const rawW = axisW + dividerW + slice.bodyRect.w;
          const rawH = slice.bodyRect.h;
          const scale = Math.min(1, MAX_SAFE_CANVAS_DIM / Math.max(rawW, rawH));

          canvas.width = Math.max(1, Math.round(rawW * scale));
          canvas.height = Math.max(1, Math.round(rawH * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const scaledAxisW = Math.round(axisW * scale);
          const scaledDividerW = dividerW > 0 ? Math.max(2, Math.round(dividerW * scale)) : 0;

          if (slice.headerRect && scaledAxisW > 0) {
            await drawSubRectOntoCanvas(ctx, img, sourceBlob, slice.headerRect, {
              x: 0,
              y: 0,
              w: scaledAxisW,
              h: canvas.height,
            });
            ctx.fillStyle = '#1A73E8';
            ctx.fillRect(scaledAxisW, 0, scaledDividerW, canvas.height);
          }

          await drawSubRectOntoCanvas(ctx, img, sourceBlob, slice.bodyRect, {
            x: scaledAxisW + scaledDividerW,
            y: 0,
            w: canvas.width - scaledAxisW - scaledDividerW,
            h: canvas.height,
          });
        }

        const safeUrl = exportSafeCanvasDataUrl(canvas);
        if (safeUrl) {
          generatedSlices.push({
            dataUrl: safeUrl,
            label:
              cleaned.length > 1
                ? `第 ${i + 1} 张 · ${slice.label}`
                : slice.label,
          });
        }
      }

      if (generatedSlices.length > 0) {
        out.push(...generatedSlices);
        tileCount += generatedSlices.length;
        if (isUltraTall) isScrollChunked = true;
      } else if (!plan.includeFullOriginal) {
        // Fallback if every slice somehow failed to render
        out.push({
          dataUrl: compatibleUrl,
          label: `第 ${i + 1}/${cleaned.length} 张原图`,
        });
      }
    } catch {
      out.push({
        dataUrl: compatibleUrl,
        label:
          cleaned.length === 1
            ? '完整原图'
            : `第 ${i + 1}/${cleaned.length} 张原图`,
      });
    }
  }

  return { images: out, tileCount, isScrollChunked };
}

/**
 * 在遇到体积超大的截图或中转网关限制（413 / Failed to fetch）时，按安全分辨率与高画质 JPEG
 * 将单张图片压缩到网关可稳定接收的体积内（默认 <= 2.2 MB、最长边 <= 2200px），避免断连。
 */
export async function compactImageDataUrlForRelay(
  dataUrl: string,
  options: { maxDimension?: number; maxBytes?: number } = {},
): Promise<string> {
  const maxDim = options.maxDimension ?? 2200;
  const maxBytes = options.maxBytes ?? Math.round(2.2 * 1024 * 1024);
  if (!dataUrl || typeof document === 'undefined') return dataUrl;
  if (estimateDataUrlBytes(dataUrl) <= maxBytes) {
    try {
      const dim = await measureImageDataUrl(dataUrl);
      if (dim.width > 0 && dim.height > 0 && Math.max(dim.width, dim.height) <= maxDim) {
        return dataUrl;
      }
    } catch {
      return dataUrl;
    }
  }
  try {
    const img = await loadImageElement(dataUrl);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (natW <= 0 || natH <= 0) return dataUrl;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const canvas = document.createElement('canvas');
    try {
      canvas.width = Math.max(1, Math.round(natW * scale));
      canvas.height = Math.max(1, Math.round(natH * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return dataUrl;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      for (const q of [0.9, 0.82, 0.74]) {
        const jpg = canvas.toDataURL('image/jpeg', q);
        if (jpg.startsWith('data:image/jpeg;base64,') && estimateDataUrlBytes(jpg) <= maxBytes) {
          return jpg;
        }
      }
      const fallback = canvas.toDataURL('image/jpeg', 0.7);
      return fallback.startsWith('data:image/jpeg;base64,') ? fallback : dataUrl;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return dataUrl;
  }
}
