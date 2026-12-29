import type { CourseItem, PeriodTime, TimetableSettings, WeekParity } from '../types';
import { normalizePortalInputUrl } from './campusPortal.ts';
import {
  autoParseTimetable,
  buildDynamicPeriodsFromCourses,
  type ParsedCourseDraft,
} from './timetableParser.ts';

export type QrRgbaDecoder = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
) => string | null;

let cachedQrDecoderPromise: Promise<QrRgbaDecoder> | null = null;

/**
 * 按需加载 jsqr 解码器（避免进入首页或普通文件导课时预下载二维码解码库）
 */
export function loadQrRgbaDecoder(): Promise<QrRgbaDecoder> {
  if (!cachedQrDecoderPromise) {
    cachedQrDecoderPromise = import('jsqr').then(({ default: jsQR }) => {
      return (data: Uint8ClampedArray, width: number, height: number): string | null => {
        if (!width || !height || data.length < width * height * 4) return null;
        const hit = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
        return hit?.data ? hit.data.trim() : null;
      };
    });
  }
  return cachedQrDecoderPromise;
}

export const GTS_QR_COMPRESSED_PREFIX = 'GTS1:';
export const GTS_QR_PLAIN_PREFIX = 'GTS0:';
const MAX_QR_TEXT_LENGTH = 2300;

export interface QrSemesterInfo {
  semesterName?: string;
  semesterStartDate?: string;
  totalWeeks?: number;
}

export type QrParseOutcome =
  | {
      kind: 'courses';
      sourceLabel: string;
      courses: ParsedCourseDraft[];
      detectedPeriods: PeriodTime[];
      semesterInfo?: QrSemesterInfo;
      rawText: string;
    }
  | {
      kind: 'auth_gated';
      platform: string;
      badge: string;
      title: string;
      message: string;
      tip: string;
      rawText: string;
      portalUrl?: string;
      autoOpenPortal?: boolean;
      preferNativeApp?: 'perfect_campus';
    }
  | {
      kind: 'unsupported';
      title: string;
      message: string;
      rawText: string;
    };

export interface GeneratedTimetableQr {
  shareCode: string;
  qrDataUrl: string | null;
  charLength: number;
  courseCount: number;
  tooLargeForQr: boolean;
}

interface CompactQrPayload {
  v: 1;
  n?: string;
  s?: string;
  w?: number;
  p?: Array<[string, string]>;
  // [name, dayOfWeek, startPeriod, endPeriod, startWeek, endWeek, parityCode(0/1/2), location?, teacher?, startTime?, endTime?, weeks?]
  c: Array<unknown[]>;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const cleaned = str.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = cleaned.length % 4 === 0 ? '' : '='.repeat(4 - (cleaned.length % 4));
  const binary = atob(cleaned + pad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function compressDeflateRaw(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    const writePromise = writer.write(copy).then(() => writer.close());
    const resp = new Response(cs.readable);
    const [buf] = await Promise.all([resp.arrayBuffer(), writePromise]);
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function decompressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持解压分享码（缺少 DecompressionStream）');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const writePromise = writer.write(copy).then(() => writer.close());
  const resp = new Response(ds.readable);
  const [buf] = await Promise.all([resp.arrayBuffer(), writePromise]);
  return new Uint8Array(buf);
}

function encodeParity(weekType: WeekParity): number {
  if (weekType === 'odd') return 1;
  if (weekType === 'even') return 2;
  return 0;
}

function decodeParity(code: unknown): WeekParity {
  if (code === 1 || code === 'odd') return 'odd';
  if (code === 2 || code === 'even') return 'even';
  return 'all';
}

function trimTrailingEmpty(arr: unknown[]): unknown[] {
  const out = [...arr];
  while (out.length > 7) {
    const last = out[out.length - 1];
    if (last === '' || last === undefined || last === null) {
      out.pop();
    } else {
      break;
    }
  }
  return out;
}

/**
 * 将当前课表压缩编码为离线分享码（GTS1:...），不依赖任何云端接口，跨设备离线扫码即可还原。
 */
export async function encodeTimetableShareCode(
  courses: CourseItem[],
  settings: TimetableSettings,
): Promise<string> {
  const payload: CompactQrPayload = {
    v: 1,
    n: settings.semesterName || undefined,
    s: settings.semesterStartDate || undefined,
    w: settings.totalWeeks || undefined,
    p:
      settings.periods.length > 0
        ? settings.periods.map((p) => [p.start || '', p.end || ''])
        : undefined,
    c: courses.map((c) =>
      trimTrailingEmpty([
        c.name.trim(),
        c.dayOfWeek,
        c.startPeriod,
        c.endPeriod,
        c.startWeek,
        c.endWeek,
        encodeParity(c.weekType),
        c.location.trim(),
        c.teacher.trim(),
        c.startTime || '',
        c.endTime || '',
        c.weeks && c.weeks.length > 0 ? c.weeks : undefined,
      ]),
    ),
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = await compressDeflateRaw(jsonBytes);
  if (compressed && compressed.length < jsonBytes.length) {
    return GTS_QR_COMPRESSED_PREFIX + bytesToBase64Url(compressed);
  }
  return GTS_QR_PLAIN_PREFIX + bytesToBase64Url(jsonBytes);
}

/**
 * 解码本应用离线课表分享码（GTS1:... 或 GTS0:...）
 */
export async function decodeTimetableShareCode(raw: string): Promise<{
  courses: ParsedCourseDraft[];
  detectedPeriods: PeriodTime[];
  semesterInfo?: QrSemesterInfo;
}> {
  const trimmed = raw.trim();
  let jsonText = '';

  if (trimmed.startsWith(GTS_QR_COMPRESSED_PREFIX)) {
    const bytes = base64UrlToBytes(trimmed.slice(GTS_QR_COMPRESSED_PREFIX.length));
    const plain = await decompressDeflateRaw(bytes);
    jsonText = new TextDecoder().decode(plain);
  } else if (trimmed.startsWith(GTS_QR_PLAIN_PREFIX)) {
    const bytes = base64UrlToBytes(trimmed.slice(GTS_QR_PLAIN_PREFIX.length));
    jsonText = new TextDecoder().decode(bytes);
  } else {
    throw new Error('非日程清单分享码格式');
  }

  const parsed = JSON.parse(jsonText) as Partial<CompactQrPayload>;
  if (!parsed || !Array.isArray(parsed.c)) {
    throw new Error('课表分享码数据不完整');
  }

  const explicitPeriods: PeriodTime[] = Array.isArray(parsed.p)
    ? parsed.p
        .map((pair, idx) =>
          Array.isArray(pair) && pair.length >= 2
            ? { period: idx + 1, start: String(pair[0] || ''), end: String(pair[1] || '') }
            : null,
        )
        .filter((p): p is PeriodTime => Boolean(p && p.start && p.end))
    : [];

  const drafts: ParsedCourseDraft[] = [];
  for (const row of parsed.c) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const name = String(row[0] || '').trim();
    if (!name) continue;
    const dayOfWeek = Math.max(1, Math.min(7, Number(row[1]) || 1));
    const startPeriod = Math.max(1, Math.min(14, Number(row[2]) || 1));
    const endPeriod = Math.max(startPeriod, Math.min(14, Number(row[3]) || startPeriod));
    const startWeek = Math.max(1, Math.min(25, Number(row[4]) || 1));
    const endWeek = Math.max(startWeek, Math.min(25, Number(row[5]) || 16));
    const weekType = decodeParity(row[6]);
    const location = typeof row[7] === 'string' ? row[7].trim() : '';
    const teacher = typeof row[8] === 'string' ? row[8].trim() : '';
    const startTime = typeof row[9] === 'string' && row[9].trim() ? row[9].trim() : undefined;
    const endTime = typeof row[10] === 'string' && row[10].trim() ? row[10].trim() : undefined;
    const weeks =
      Array.isArray(row[11]) && row[11].length > 0
        ? Array.from(
            new Set(
              row[11]
                .map((n) => Number(n))
                .filter((n) => Number.isFinite(n) && n >= 1 && n <= 25),
            ),
          ).sort((a, b) => a - b)
        : undefined;

    drafts.push({
      name,
      dayOfWeek,
      startPeriod,
      endPeriod,
      startWeek,
      endWeek,
      weekType,
      location,
      teacher,
      startTime,
      endTime,
      hasExplicitPeriod: true,
      weeks,
    });
  }

  const aligned = buildDynamicPeriodsFromCourses(drafts, explicitPeriods);
  const semesterInfo: QrSemesterInfo | undefined =
    parsed.n || parsed.s || parsed.w
      ? {
          semesterName: typeof parsed.n === 'string' ? parsed.n : undefined,
          semesterStartDate: typeof parsed.s === 'string' ? parsed.s : undefined,
          totalWeeks: typeof parsed.w === 'number' && parsed.w >= 1 ? parsed.w : undefined,
        }
      : undefined;

  return {
    courses: aligned.courses,
    detectedPeriods: aligned.detectedPeriods,
    semesterInfo,
  };
}

/**
 * 为当前课表生成高清离线二维码 DataURL（超大课表自动降级为仅分享口令模式）
 */
export async function generateTimetableQr(
  courses: CourseItem[],
  settings: TimetableSettings,
): Promise<GeneratedTimetableQr> {
  const shareCode = await encodeTimetableShareCode(courses, settings);
  const charLength = shareCode.length;

  if (charLength > MAX_QR_TEXT_LENGTH) {
    return {
      shareCode,
      qrDataUrl: null,
      charLength,
      courseCount: courses.length,
      tooLargeForQr: true,
    };
  }

  const { default: QRCode } = await import('qrcode');
  const errorCorrectionLevel = charLength > 1000 ? 'L' : 'M';
  const qrDataUrl = await QRCode.toDataURL(shareCode, {
    errorCorrectionLevel,
    margin: 2,
    width: 520,
    color: {
      dark: '#111827',
      light: '#FFFFFF',
    },
  });

  return {
    shareCode,
    qrDataUrl,
    charLength,
    courseCount: courses.length,
    tooLargeForQr: false,
  };
}

/**
 * 从 RGBA 像素数组异步解码二维码（按需加载 jsqr）
 */
export async function decodeQrFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<string | null> {
  const decode = await loadQrRgbaDecoder();
  return decode(data, width, height);
}

function renderAndDecodeOnCanvas(
  source: HTMLImageElement,
  maxDim: number,
  highContrast: boolean,
  decode: QrRgbaDecoder,
): string | null {
  const natW = source.naturalWidth || source.width;
  const natH = source.naturalHeight || source.height;
  if (!natW || !natH) return null;

  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  if (highContrast) {
    const d = imgData.data;
    // Compute average luminance to adaptively binarize low-contrast / screenshot QRs
    let lumSum = 0;
    const totalPixels = w * h;
    for (let i = 0; i < d.length; i += 4) {
      lumSum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    }
    const threshold = Math.min(205, Math.max(95, (lumSum / totalPixels) * 0.88));
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      const v = lum >= threshold ? 255 : 0;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
  }

  return decode(imgData.data, w, h);
}

/**
 * 从用户上传/粘贴的图片 File 解码二维码（支持带中心 Logo 的手机截图与高分辨率照片）
 */
export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)) {
    return null;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const [img, decode] = await Promise.all([
      new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('无法读取图片'));
        el.src = objectUrl;
      }),
      loadQrRgbaDecoder(),
    ]);

    // Pass 1: sharp native/near-native scale
    const pass1 = renderAndDecodeOnCanvas(img, 1400, false, decode);
    if (pass1) return pass1;

    // Pass 2: downscaled pass (improves noisy phone camera photos / screenshot artifacts)
    const pass2 = renderAndDecodeOnCanvas(img, 760, false, decode);
    if (pass2) return pass2;

    // Pass 3: adaptive high-contrast binarization pass
    const pass3 = renderAndDecodeOnCanvas(img, 900, true, decode);
    if (pass3) return pass3;

    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * 从二维码内容或分享文案中安全提取可打开的 http(s) 网址
 */
export function extractHttpUrlFromQrText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Direct URL
  if (/^https?:\/\//i.test(trimmed) && !/\s/.test(trimmed)) {
    return normalizePortalInputUrl(trimmed);
  }

  // 2. Embedded URL inside share text (e.g. "我在完美校园分享了课表 https://h5.59wanmei.com/...")
  const urlMatch = trimmed.match(/https?:\/\/[^\s<>"'{}|\\^`【】（）()]+/i);
  if (urlMatch) {
    const cleaned = urlMatch[0].replace(/[.,;!?，。；！？、]+$/g, '');
    const normalized = normalizePortalInputUrl(cleaned);
    if (normalized) return normalized;
  }

  // 3. Bare host/path without spaces (e.g. "jwxt.ecut.edu.cn/login")
  if (!/\s/.test(trimmed) && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[:/?#]|$)/i.test(trimmed)) {
    return normalizePortalInputUrl(trimmed);
  }

  return null;
}

/**
 * 智能识别二维码内容：
 * 1. 本应用离线课表分享码（GTS1: / GTS0:）→ 直接解压导入
 * 2. 完美校园 / 学习通 / 超级课程表 / WakeUp / 教务系统 / 任意网页链接 → 优先支持自动跳转内置浏览器登录并自动识别课表
 * 3. 开放格式（JSON / ICS / 文本课表）→ 自动本地解析
 * 4. 其他非课表二维码 → 清晰展示识别结果并引导使用截图 / PDF 导课
 */
export async function classifyAndParseQrPayload(
  rawText: string,
  settings: TimetableSettings,
): Promise<QrParseOutcome> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      kind: 'unsupported',
      title: '二维码内容为空',
      message: '未读取到有效内容，请更换清晰的二维码图片后重试。',
      rawText: '',
    };
  }

  // 1. Native compressed/plain timetable share code (GTS1: / GTS0:)
  if (trimmed.startsWith(GTS_QR_COMPRESSED_PREFIX) || trimmed.startsWith(GTS_QR_PLAIN_PREFIX)) {
    try {
      const decoded = await decodeTimetableShareCode(trimmed);
      if (decoded.courses.length > 0) {
        return {
          kind: 'courses',
          sourceLabel: '日程清单课表分享码',
          courses: decoded.courses,
          detectedPeriods: decoded.detectedPeriods,
          semesterInfo: decoded.semesterInfo,
          rawText: trimmed,
        };
      }
      return {
        kind: 'unsupported',
        title: '分享码中暂无课程',
        message: '已识别为日程清单课表分享码，但里面没有包含任何课程条目。',
        rawText: trimmed,
      };
    } catch (err) {
      return {
        kind: 'unsupported',
        title: '课表分享码解析失败',
        message: err instanceof Error ? err.message : '分享码可能不完整或已损坏，请重新扫码或完整复制。',
        rawText: trimmed,
      };
    }
  }

  const portalUrl = extractHttpUrlFromQrText(trimmed) ?? undefined;

  // 2. Auth-gated / campus app QR detection (Perfect Campus first!)
  if (
    /(?:59wanmei|17wanxiao|wanxiao)\.com/i.test(trimmed) ||
    /^wanxiao:\/\//i.test(trimmed) ||
    /shareCoursePreview/i.test(trimmed) ||
    /完美校园/.test(trimmed)
  ) {
    const isInAppOnlyCoursePage =
      !portalUrl ||
      /(?:^https?:\/\/course\.59wanmei\.com|shareCoursePreview)/i.test(portalUrl);
    if (portalUrl) {
      return {
        kind: 'auth_gated',
        platform: '完美校园',
        badge: isInAppOnlyCoursePage ? '一键跳转完美校园 App' : '支持跳转完美校园 / 内置打开',
        title: '已识别完美校园课表链接',
        message: isInAppOnlyCoursePage
          ? '完美校园课表页强校验 App 登录态（外部网页打开会提示“获取TOKEN为空”）。可直接一键跳转到完美校园 App 查看课表。'
          : '已识别完美校园链接：可一键跳转完美校园 App 查看，或尝试在内置浏览器打开。',
        tip: '跳转到完美校园打开课表后，直接截屏并点系统「分享 → 日程清单」，即可自动无损回传并识别全部课程！',
        rawText: trimmed,
        portalUrl,
        autoOpenPortal: !isInAppOnlyCoursePage,
        preferNativeApp: 'perfect_campus',
      };
    }
    return {
      kind: 'auth_gated',
      platform: '完美校园',
      badge: '一键跳转完美校园 App',
      title: '已识别完美校园专属链接',
      message:
        '该二维码使用完美校园 App 专属协议，支持直接跳转到本机安装的完美校园 App 打开。',
      tip: '在完美校园打开课表并截屏后，点系统「分享 → 日程清单」，即可一步自动无损识别导入！',
      rawText: trimmed,
      autoOpenPortal: false,
      preferNativeApp: 'perfect_campus',
    };
  }

  if (/(?:chaoxing|xuexitong)\.com/i.test(trimmed) || /学习通/.test(trimmed)) {
    return {
      kind: 'auth_gated',
      platform: '超星学习通',
      badge: portalUrl ? '支持内置登录识别' : '需学习通登录态',
      title: portalUrl ? '已识别超星学习通链接' : '该二维码需超星学习通登录态',
      message: portalUrl
        ? '将在内置页面打开超星 / 学习通，完成登录后进入课表页即可自动提取。'
        : '已识别为超星 / 学习通分享内容，需在原 App 内查看。',
      tip: '如页面无法直接提取，也可截取整周课表原图或导出 PDF 后导入。',
      rawText: trimmed,
      portalUrl,
      autoOpenPortal: Boolean(portalUrl),
    };
  }

  if (/(?:super\.cn|supercurriculum)/i.test(trimmed) || /超级课程表/.test(trimmed)) {
    return {
      kind: 'auth_gated',
      platform: '超级课程表',
      badge: portalUrl ? '支持内置打开识别' : '需原 App 登录态',
      title: portalUrl ? '已识别超级课程表链接' : '该二维码需超级课程表登录态',
      message: portalUrl
        ? '将在内置页面尝试打开超级课程表链接，进入课表后自动识别课程。'
        : '已识别为超级课程表分享内容，受限于平台鉴权无法直接免登读取。',
      tip: '若页面限制仅在原 App 内打开，可在课表页截取整周原图导入。',
      rawText: trimmed,
      portalUrl,
      autoOpenPortal: Boolean(portalUrl),
    };
  }

  if (/wakeup\.fun/i.test(trimmed) || /WakeUp课程表/i.test(trimmed)) {
    return {
      kind: 'auth_gated',
      platform: 'WakeUp 课程表',
      badge: portalUrl ? '支持内置打开识别' : '需 WakeUp 口令/ICS',
      title: portalUrl ? '已识别 WakeUp 分享链接' : '该二维码为 WakeUp 专属口令',
      message: portalUrl
        ? '将在内置页面打开 WakeUp 链接并尝试自动识别课表内容。'
        : 'WakeUp 云端口令依赖其专属接口，你可以从 WakeUp 导出 .ics 日历文件或直接截整周课表图导入。',
      tip: '也可点下方直接导入 .ics 文件或课表原图。',
      rawText: trimmed,
      portalUrl,
      autoOpenPortal: Boolean(portalUrl),
    };
  }

  if (
    portalUrl &&
    /(?:jwxt|jwgl|zfsoft|urp|edu\.cn|coursetable|curriculum|schedule|sso|cas|auth|login|shareCourse)/i.test(
      portalUrl,
    )
  ) {
    return {
      kind: 'auth_gated',
      platform: '校园教务 / 统一认证',
      badge: '自动跳转登录并识别',
      title: '已识别校园教务链接',
      message:
        '将自动在内置浏览器打开该链接；完成登录并进入个人课表页后，应用会自动检测并提取课表。',
      tip: '若学校限制仅限校内网访问，可先连接校园 VPN 或使用 PDF / 原图导入。',
      rawText: trimmed,
      portalUrl,
      autoOpenPortal: true,
    };
  }

  // 3. Open-format timetable inside QR (JSON / ICS / CSV / plain text schedule)
  const localParsed = autoParseTimetable(trimmed, 'qrcode.txt', settings);
  if (localParsed.courses.length > 0) {
    return {
      kind: 'courses',
      sourceLabel: `二维码 · ${localParsed.detectedFormat}`,
      courses: localParsed.courses,
      detectedPeriods: localParsed.detectedPeriods,
      rawText: trimmed,
    };
  }

  // 4. Any other valid HTTP(S) web URL → allow opening in embedded portal browser & auto-detecting timetable!
  if (portalUrl) {
    return {
      kind: 'auth_gated',
      platform: '网页课表链接',
      badge: '支持内置登录识别',
      title: '已识别网页链接',
      message:
        '将自动在内置页面打开该链接；若页面需要登录，登录后进入课表页即可自动识别课程。',
      tip: '如果打开后不是标准表格，应用会自动结合 AI 识别整页内容；也可改用原图/PDF 导入。',
      rawText: trimmed,
      portalUrl,
      autoOpenPortal: true,
    };
  }

  // 5. Other non-timetable plain text QR
  return {
    kind: 'unsupported',
    title: '已识别二维码，但未检测到课表或网页链接',
    message: '该二维码内容不是本应用分享码、网址链接，也不是可解析的 JSON / ICS / 文本课表。',
    rawText: trimmed,
  };
}
