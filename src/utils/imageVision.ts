/**
 * 原图无损识图与高精度切片引擎：
 * 1. 上传本地图片时绝不压缩、绝不降分辨率，完整保留原图 Base64 与像素尺寸元数据；
 * 2. 对高密度课表大图（手机长图或宽屏横表），在保留「全局原图」的同时，按 100% 原始像素
 *    自动切出带表头复用（顶部星期栏 / 左侧节次栏）的无损 PNG 高清切片，大幅降低小字误识与串列率。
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

/**
 * 纯函数计算高清切片区域（便于单元测试与跨端复用）：
 * - 竖屏高密长图（height/width >= 1.15 且 height >= 900）：切为上下 2~3 片，下半片自动复制拼接顶部星期表头；
 * - 横屏超宽大表（width/height >= 1.35 且 width >= 1200）：切为左右 2 片，右半片自动复制拼接左侧节次时间栏；
 * - 小图不切片，直接发原图。
 */
export interface TileCropPlan {
  orientation: 'none' | 'vertical' | 'horizontal';
  slices: Array<{
    label: string;
    headerRect?: { x: number; y: number; w: number; h: number };
    bodyRect: { x: number; y: number; w: number; h: number };
  }>;
}

export function computeTimetableTilePlan(width: number, height: number): TileCropPlan {
  if (width <= 0 || height <= 0) return { orientation: 'none', slices: [] };
  const ratio = height / width;

  // Portrait / tall mobile timetable screenshot
  if (ratio >= 1.15 && height >= 900) {
    const headerH = Math.max(48, Math.min(Math.round(height * 0.14), 260));
    if (height >= 2000 && ratio >= 1.8) {
      // Very tall screenshot -> 3 overlapping vertical bands with header repeated on bands 2 & 3
      const band1End = Math.round(height * 0.42);
      const band2Start = Math.round(height * 0.34);
      const band2End = Math.round(height * 0.72);
      const band3Start = Math.round(height * 0.64);
      return {
        orientation: 'vertical',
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

  // Wide landscape timetable (e.g. desktop screenshot or landscape PDF)
  if (width / height >= 1.35 && width >= 1200) {
    const leftAxisW = Math.max(60, Math.min(Math.round(width * 0.14), 240));
    const leftEnd = Math.round(width * 0.6);
    const rightStart = Math.round(width * 0.48);
    return {
      orientation: 'horizontal',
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

  return { orientation: 'none', slices: [] };
}

/**
 * 为识图准备最终图片列表：
 * - 永远首先保留完整无损原图（绝不压缩）；
 * - 若开启 highResTiling 且单张大图适合切片，自动追加 100% 原分辨率的无损 PNG 局部高清切片（带表头拼接）。
 */
export async function prepareVisionImagesForAi(
  originalDataUrls: string[],
  options: { enableHighResTiling?: boolean } = {},
): Promise<{ images: PreparedVisionImage[]; tileCount: number }> {
  const cleaned = originalDataUrls.filter(Boolean);
  if (cleaned.length === 0) return { images: [], tileCount: 0 };

  const out: PreparedVisionImage[] = [];
  let tileCount = 0;

  // When user already provided multiple separate screenshots (e.g. morning + afternoon or multi-page PDF),
  // send every original image directly at full resolution without redundant tiling.
  const shouldTile = Boolean(options.enableHighResTiling) && cleaned.length === 1 && typeof document !== 'undefined';

  for (let i = 0; i < cleaned.length; i++) {
    const url = cleaned[i];
    out.push({
      dataUrl: url,
      label:
        cleaned.length === 1
          ? '完整原图（用于确认全局星期列、节次行与时间表对齐）'
          : `第 ${i + 1}/${cleaned.length} 张原图（100%无损原始分辨率）`,
    });

    if (!shouldTile) continue;

    try {
      const img = await loadImageElement(url);
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      const plan = computeTimetableTilePlan(natW, natH);
      if (plan.orientation === 'none' || plan.slices.length === 0) continue;

      for (const slice of plan.slices) {
        const canvas = document.createElement('canvas');
        if (plan.orientation === 'vertical') {
          const headerH = slice.headerRect ? slice.headerRect.h : 0;
          const dividerH = headerH > 0 ? 4 : 0;
          canvas.width = slice.bodyRect.w;
          canvas.height = headerH + dividerH + slice.bodyRect.h;
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          if (slice.headerRect) {
            ctx.drawImage(
              img,
              slice.headerRect.x,
              slice.headerRect.y,
              slice.headerRect.w,
              slice.headerRect.h,
              0,
              0,
              slice.headerRect.w,
              slice.headerRect.h,
            );
            ctx.fillStyle = '#1A73E8';
            ctx.fillRect(0, headerH, canvas.width, dividerH);
          }
          ctx.drawImage(
            img,
            slice.bodyRect.x,
            slice.bodyRect.y,
            slice.bodyRect.w,
            slice.bodyRect.h,
            0,
            headerH + dividerH,
            slice.bodyRect.w,
            slice.bodyRect.h,
          );
        } else {
          const axisW = slice.headerRect ? slice.headerRect.w : 0;
          const dividerW = axisW > 0 ? 4 : 0;
          canvas.width = axisW + dividerW + slice.bodyRect.w;
          canvas.height = slice.bodyRect.h;
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          if (slice.headerRect) {
            ctx.drawImage(
              img,
              slice.headerRect.x,
              slice.headerRect.y,
              slice.headerRect.w,
              slice.headerRect.h,
              0,
              0,
              slice.headerRect.w,
              slice.headerRect.h,
            );
            ctx.fillStyle = '#1A73E8';
            ctx.fillRect(axisW, 0, dividerW, canvas.height);
          }
          ctx.drawImage(
            img,
            slice.bodyRect.x,
            slice.bodyRect.y,
            slice.bodyRect.w,
            slice.bodyRect.h,
            axisW + dividerW,
            0,
            slice.bodyRect.w,
            slice.bodyRect.h,
          );
        }

        // Lossless PNG keeps crisp small text with zero JPEG artifacts
        out.push({
          dataUrl: canvas.toDataURL('image/png'),
          label: slice.label,
        });
        tileCount += 1;
      }
    } catch {
      // If canvas slicing fails for any reason, original image is still intact in `out`
    }
  }

  return { images: out, tileCount };
}
