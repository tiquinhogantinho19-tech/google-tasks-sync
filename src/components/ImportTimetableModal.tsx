import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  CameraOff,
  ChevronDown,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Globe,
  History,
  Image as ImageIcon,
  Images,
  Lock,
  LogIn,
  Plus,
  QrCode,
  ScanText,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  WEEKDAY_NAMES_MON,
  type AiConfig,
  type CourseItem,
  type PeriodTime,
  type TimetableSettings,
} from '../types';
import {
  SAMPLE_CSV_TEMPLATE,
  SAMPLE_TIMETABLE_TEXT,
  autoParseTimetable,
  draftsToCourseItems,
  parsePortalTimetable,
  type ParsedCourseDraft,
} from '../utils/timetableParser';
import { formatCourseWeeksLabel } from '../utils/timetable';
import {
  extractDocumentContent,
  readFileAsDataUrl,
  renderPdfFileToImages,
} from '../utils/documentExtractor';
import {
  detectImageQualityWarning,
  estimateDataUrlBytes,
  measureImageDataUrl,
  type VisionImageItem,
} from '../utils/imageVision';
import {
  extractHtmlTablesToMatrices,
  formatStructuredTablesForAi,
  type StructuredTableSheet,
} from '../utils/tableStructure';
import { hasAiApiKey, hasGlmOcrReady } from '../services/aiConfigStore';
import { StructuredTablePreview } from './StructuredTablePreview';
import { generateId } from '../utils/id';
import {
  classifyAndParseQrPayload,
  extractHttpUrlFromQrText,
  extractPerfectCampusLink,
  generateTimetableQr,
  inspectTimetableImage,
  loadQrRgbaDecoder,
  type GeneratedTimetableQr,
  type QrParseOutcome,
  type QrSemesterInfo,
} from '../utils/qrTimetable';
import {
  getPortalRuntimeMode,
  isAppOnlyCampusLink,
  isPerfectCampusLaunchSupported,
  launchCampusPortalAndExtract,
  loadRecentPortalEntries,
  normalizePortalInputUrl,
  openPerfectCampusApp,
  removeRecentPortalEntry,
  saveRecentPortalEntry,
  type NativeSharedImage,
  type NativeSharedPayload,
  type SavedPortalEntry,
} from '../utils/campusPortal';
import { playSoftSwitchTick } from '../utils/uiSound';
import { CampusImport, ImportActions, ImportSources } from './ImportControls';
import { SchoolPortalPicker, type PortalLaunch } from './SchoolPortalPicker';

type ImportTimetableMode = 'file' | 'portal' | 'qr' | 'share';
type ImageSource = 'file' | 'qr' | 'capture' | 'share';
type ImportImage = VisionImageItem & { maskedQr?: boolean; campusPoster?: boolean };
const CAMPUS_SCREENSHOT_HINT = '在完美校园打开整周课表，截屏后分享给「日程清单」。';

interface ImportTimetableModalProps {
  suspended?: boolean;
  courses: CourseItem[];
  settings: TimetableSettings;
  aiConfig: AiConfig;
  initialSharedPayload?: NativeSharedPayload | null;
  onConsumedSharedPayload?: () => void;
  onClose: () => void;
  onImport: (
    courses: CourseItem[],
    replaceAll: boolean,
    detectedPeriods?: PeriodTime[],
    semesterPatch?: QrSemesterInfo,
  ) => void;
  onOpenAiSettings: () => void;
}

export function ImportTimetableModal({
  suspended = false,
  courses,
  settings,
  aiConfig,
  initialSharedPayload = null,
  onConsumedSharedPayload,
  onClose,
  onImport,
  onOpenAiSettings,
}: ImportTimetableModalProps) {
  const [mode, setMode] = useState<ImportTimetableMode>('portal');
  const [rawText, setRawText] = useState('');
  const [aiStructuredText, setAiStructuredText] = useState<string | null>(null);
  const [structuredTables, setStructuredTables] = useState<StructuredTableSheet[]>([]);
  const [tableSourceBadge, setTableSourceBadge] = useState('');
  const [sourcePdfFile, setSourcePdfFile] = useState<File | null>(null);
  const [showRawText, setShowRawText] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [rawHtml, setRawHtml] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [images, setImages] = useState<ImportImage[]>([]);
  const campusPoster = images.some(image => image.campusPoster);
  const [highResTiling, setHighResTiling] = useState(true);
  const [autoDoubleCheck, setAutoDoubleCheck] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [auditNotes, setAuditNotes] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<ParsedCourseDraft[]>([]);
  const [detectedPeriods, setDetectedPeriods] = useState<PeriodTime[]>([]);
  const [detectedSemester, setDetectedSemester] = useState<QrSemesterInfo | undefined>(undefined);
  const [applyDetectedPeriods, setApplyDetectedPeriods] = useState(true);
  const [applyDetectedSemester, setApplyDetectedSemester] = useState(true);
  const [detectedFormat, setDetectedFormat] = useState<string | null>(null);
  const [replaceAll, setReplaceAll] = useState(courses.length === 0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(
    null,
  );

  // Embedded Campus Portal states
  const [portalRuntime] = useState(getPortalRuntimeMode);
  const portalSupported = portalRuntime !== 'web';
  const [perfectCampusSupported] = useState(isPerfectCampusLaunchSupported);
  const [recentPortals, setRecentPortals] = useState<SavedPortalEntry[]>(() =>
    loadRecentPortalEntries(),
  );
  const [portalInput, setPortalInput] = useState(recentPortals[0]?.url || '');
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalFallback, setPortalFallback] = useState(false);

  // QR Import states
  const [qrInputText, setQrInputText] = useState('');
  const [qrOutcome, setQrOutcome] = useState<QrParseOutcome | null>(null);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrDragOver, setQrDragOver] = useState(false);
  const [autoJumpQrUrl, setAutoJumpQrUrl] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Share QR states
  const [shareQr, setShareQr] = useState<GeneratedTimetableQr | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  const feedbackRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const rawImageInputRef = useRef<HTMLInputElement>(null);
  const qrImageInputRef = useRef<HTMLInputElement>(null);
  const qrCaptureInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequest = useRef(0);
  const scanRafRef = useRef<number | null>(null);
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScanTsRef = useRef<number>(0);

  useEffect(() => {
    if (mode === 'portal' || message?.type === 'success' || message?.type === 'error') {
      feedbackRef.current?.scrollIntoView({ block: message?.type === 'success' ? 'start' : 'nearest' });
    }
  }, [message, portalFallback, mode]);

  const stopCamera = useCallback(() => {
    cameraRequest.current++;
    if (scanRafRef.current !== null) {
      cancelAnimationFrame(scanRafRef.current);
      scanRafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  // Stop camera if user leaves QR tab or unmounts
  useEffect(() => {
    if (mode !== 'qr' || suspended) {
      stopCamera();
    }
  }, [mode, suspended, stopCamera]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  // Auto-generate share QR whenever user views the 'share' tab
  useEffect(() => {
    if (mode !== 'share') return;
    if (courses.length === 0) {
      setShareQr(null);
      return;
    }
    let cancelled = false;
    setShareBusy(true);
    generateTimetableQr(courses, settings)
      .then((res) => {
        if (!cancelled) setShareQr(res);
      })
      .catch(() => {
        if (!cancelled) setShareQr(null);
      })
      .finally(() => {
        if (!cancelled) setShareBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, courses, settings]);

  const applyParseResult = useCallback(
    (
      parsedCourses: ParsedCourseDraft[],
      periods: PeriodTime[],
      format: string,
      warning?: string,
      semesterInfo?: QrSemesterInfo,
    ) => {
      setDrafts(parsedCourses);
      setDetectedPeriods(periods);
      // A partial timetable can omit the late periods used by existing courses.
      setApplyDetectedPeriods(!campusPoster && periods.length > 0 && !courses.some(c => c.endPeriod > periods.length));
      setDetectedSemester(semesterInfo);
      setApplyDetectedSemester(Boolean(semesterInfo));
      setDetectedFormat(format);

      if (parsedCourses.length > 0) {
        const periodNote =
          periods.length > 0
            ? `，含 ${periods.length} 节作息时间`
            : '';
        setMessage({
          type: 'success',
          text: campusPoster
            ? `从分享图识别到 ${parsedCourses.length} 门课，请核对节次和周次。`
            : `识别到 ${parsedCourses.length} 门课${periodNote}，请核对。`,
        });
      } else {
        setMessage({
          type: 'error',
          text: warning || '未识别到课程，请检查内容或用 AI 识别。',
        });
      }
    },
    [courses, campusPoster],
  );

  function clearPreview() {
    setDrafts([]);
    setDetectedPeriods([]);
    setDetectedSemester(undefined);
    setDetectedFormat(null);
    setAuditNotes([]);
    setMessage(null);
  }

  function clearSource() {
    clearPreview();
    setReplaceAll(courses.length === 0);
    setQrInputText('');
    setCameraError(null);
    setPortalFallback(false);
    setRawHtml(null);
    setAiStructuredText(null);
    setStructuredTables([]);
    setTableSourceBadge('');
    setSourcePdfFile(null);
    setShowRawText(false);
    setRawText('');
    setImages([]);
    setFileName(null);
    setQrOutcome(null);
  }

  async function handleLaunchPortal(
    url: string,
    kind: PortalLaunch | 'qr' = 'manual',
    options?: { autoExtract?: boolean; preserveQrOutcome?: QrParseOutcome | null },
  ) {
    if (portalBusy || busy || qrBusy) return;
    const normalized = normalizePortalInputUrl(url);
    if (!normalized) {
      setMessage({ type: 'error', text: '请输入有效的教务网址，请勿在网址中填写账号或密码。' });
      return;
    }

    if (kind === 'manual' && isAppOnlyCampusLink(normalized)) {
      await processQrText(normalized, false);
      return;
    }
    const savedQrOutcome = options?.preserveQrOutcome ?? null;
    clearSource();
    if (savedQrOutcome) setQrOutcome(savedQrOutcome);
    if (kind === 'manual') setPortalInput(normalized);
    setReplaceAll(courses.length === 0);
    setRecentPortals(saveRecentPortalEntry(normalized));
    if (!portalSupported) {
      // With noopener a successful open can also return null.
      window.open(normalized, '_blank', 'noopener,noreferrer');
      setMessage({ type: 'info', text: '若未打开新页面，请允许浏览器弹窗，或自行在浏览器中访问教务网址。' });
      return;
    }

    const shouldAutoExtract = Boolean(options?.autoExtract ?? kind === 'qr');
    setPortalBusy(true);
    try {
      const result = await launchCampusPortalAndExtract(normalized, {
        autoExtract: shouldAutoExtract,
      });
      if (!result.ok) {
        if (result.openedPerfectCampus) {
          setMessage({ type: 'info', text: CAMPUS_SCREENSHOT_HINT });
        } else if (result.appOnlyBlocked) {
          setMessage({
            type: 'error',
            text: '该链接限制在原 App 内打开，无法在网页完成登录。请直接用「导入原图」上传课表截图。',
          });
        } else {
          setMessage(result.cancelled
            ? { type: 'info', text: '已关闭内置登录页面。' }
            : { type: 'error', text: result.error || '提取失败，请重试。' });
        }
        return;
      }
      const html = (result.html || '').trim();
      const text = (result.text || '').trim();
      const htmlMatrices = html ? extractHtmlTablesToMatrices(html) : [];
      const formattedTables = htmlMatrices.length > 0 ? formatStructuredTablesForAi(htmlMatrices) : null;
      const structuredText = formattedTables?.text || null;

      setRawHtml(html || null);
      setRawText(text);
      if (structuredText) setAiStructuredText(structuredText);
      if (htmlMatrices.length > 0) {
        setStructuredTables(htmlMatrices);
        setTableSourceBadge('内置网页表格');
        setShowRawText(false);
      } else {
        setShowRawText(true);
      }

      let capturedImages: VisionImageItem[] = [];
      if (result.imageDataUrl) {
        const { width, height } = await measureImageDataUrl(result.imageDataUrl);
        capturedImages = [
          {
            id: generateId(),
            fileName: '教务页原图.png',
            dataUrl: result.imageDataUrl,
            width,
            height,
            byteSize: estimateDataUrlBytes(result.imageDataUrl),
            mimeType: 'image/png',
          },
        ];
        setImages(capturedImages);
      }

      const parsed = parsePortalTimetable(html, text);
      if (parsed.courses.length) {
        playSoftSwitchTick();
        const tagPrefix = result.autoExtracted ? '自动提取 · ' : '';
        applyParseResult(
          parsed.courses,
          parsed.detectedPeriods,
          `${tagPrefix}${parsed.detectedFormat || '教务课表'}`,
        );
        return;
      }

      // Local parser didn't match (common for H5 div-card timetables like 完美校园 / mobile portals).
      // If AI is configured and we captured meaningful text or screenshot, auto-run AI recognition!
      const hasUsefulCapture = Boolean(structuredText || text.length >= 20 || capturedImages.length > 0);
      if (hasUsefulCapture && hasAiApiKey(aiConfig)) {
        setBusy(true);
        setMessage({
          type: 'info',
          text: `已抓取网页内容，正在自动调用 ${aiConfig.model} 识别课表...`,
        });
        try {
          let effectiveRawText = text;
          let effectiveStructuredText = structuredText || undefined;
          let effectiveImageUrls = capturedImages.map((img) => img.dataUrl);
          let usedGlmOcr = false;

          if (hasGlmOcrReady(aiConfig) && !effectiveStructuredText && effectiveImageUrls.length > 0 && text.length < 120) {
            setMessage({
              type: 'info',
              text: '正在用智谱 GLM-OCR 还原网页课表截图，再交给 AI 提取课程...',
            });
            try {
              const { parseBatchWithGlmOcr } = await import('../services/glmOcrService');
              const ocrRes = await parseBatchWithGlmOcr(aiConfig, effectiveImageUrls);
              if (ocrRes.plainText.trim()) {
                effectiveRawText = ocrRes.plainText;
                effectiveStructuredText = ocrRes.aiStructuredText;
                setRawText(ocrRes.plainText);
                setAiStructuredText(ocrRes.aiStructuredText);
                if (ocrRes.tables.length > 0) {
                  setStructuredTables(ocrRes.tables);
                  setTableSourceBadge(`GLM-OCR 高精度还原（${ocrRes.pageCount} 页）`);
                  setShowRawText(false);
                }
                effectiveImageUrls = [];
                usedGlmOcr = true;
              }
            } catch {
              // Fall back to direct AI extraction using captured text + image
            }
          }

          const { parseTimetableWithAi } = await import('../services/aiService');
          const aiRes = await parseTimetableWithAi(aiConfig, {
            text: effectiveRawText.slice(0, 28000),
            structuredText: effectiveStructuredText,
            // When full page text is rich (e.g. mobile card list), send text cleanly; also attach screenshot if text is thin or visual layout helps
            imageDataUrls: effectiveImageUrls.length > 0 && (effectiveRawText.length < 240 || !effectiveStructuredText)
              ? effectiveImageUrls
              : undefined,
            highResTiling: false,
          });
          if (aiRes.courses.length > 0) {
            playSoftSwitchTick();
            const prefix = result.autoExtracted ? '自动提取 · ' : '网页提取 · ';
            applyParseResult(
              aiRes.courses,
              aiRes.detectedPeriods,
              `${prefix}${usedGlmOcr ? 'GLM-OCR + AI' : 'AI 识别'} (${aiConfig.model})`,
            );
            return;
          }
        } catch (err) {
          setMessage({
            type: 'error',
            text: `已抓取页面，但 AI 自动识别失败：${err instanceof Error ? err.message : '请检查模型配置'}`,
          });
        } finally {
          setBusy(false);
        }
      }

      setPortalFallback(true);
    } catch {
      setMessage({ type: 'error', text: '无法读取教务页面，请重试或改用文件导入。' });
    } finally {
      setPortalBusy(false);
    }
  }

  const handleOpenPerfectCampus = (targetUrl?: string) => {
    const res = openPerfectCampusApp(targetUrl);
    if (res.ok) {
      playSoftSwitchTick();
      setMessage({
        type: 'info',
        text: CAMPUS_SCREENSHOT_HINT,
      });
    } else {
      setMessage({
        type: 'error',
        text: res.error || '未能跳转到完美校园 App，请确认已安装或改用「教务登录」。',
      });
    }
  };

  const processQrText = async (rawQr: string, allowAutoOpen = true) => {
    stopCamera();
    clearSource();
    setMode('qr');
    setQrBusy(true);
    try {
      const outcome = await classifyAndParseQrPayload(rawQr, settings);
      setQrOutcome(outcome);
      if (outcome.kind === 'courses') {
        playSoftSwitchTick();
        applyParseResult(
          outcome.courses,
          outcome.detectedPeriods,
          outcome.sourceLabel,
          undefined,
          outcome.semesterInfo,
        );
      } else if (
        allowAutoOpen &&
        outcome.kind === 'auth_gated' &&
        outcome.portalUrl &&
        outcome.autoOpenPortal &&
        portalSupported &&
        autoJumpQrUrl
      ) {
        playSoftSwitchTick();
        setMessage({
          type: 'info',
          text: `已识别「${outcome.platform}」链接，正在自动跳转内置登录页（进入课表后自动识别）...`,
        });
        setQrBusy(false);
        await handleLaunchPortal(outcome.portalUrl, 'qr', {
          autoExtract: true,
          preserveQrOutcome: outcome,
        });
      }
    } catch (err) {
      setQrOutcome({
        kind: 'unsupported',
        title: '二维码内容解析失败',
        message: err instanceof Error ? err.message : '请换一张更清晰的二维码图片重试。',
        rawText: '',
      });
    } finally {
      setQrBusy(false);
    }
  };

  async function handleImagesAdded(
    inputs: (File | NativeSharedImage)[],
    append: boolean,
    source: ImageSource = 'file',
  ) {
    if (!inputs.length) return;
    stopCamera();
    if (append) {
      clearPreview();
      setQrOutcome(null);
      setPortalFallback(false);
    } else {
      clearSource();
    }
    const scan = source === 'qr' || source === 'capture';
    setBusy(true);
    setQrBusy(scan);
    setMessage({ type: 'info', text: '正在读取图片…' });
    try {
      const existing = append ? images : [];
      const batch = inputs.slice(0, 6 - existing.length);
      const loaded: ImportImage[] = [];
      for (const input of batch) {
        const file = input instanceof File;
        const original = file ? await readFileAsDataUrl(input) : input.dataUrl;
        const { width, height, qr } = await inspectTimetableImage(original);
        const campusLink = qr && extractPerfectCampusLink(qr.text);
        if (qr && !append && inputs.length === 1 && (
          qr.standalone || source === 'capture' || (scan && !campusLink) || /^GTS[01]:/.test(qr.text)
        )) {
          // An explicit scan can open a regular portal. Incoming shares never launch an app.
          await processQrText(qr.text, scan);
          return;
        }
        if (!qr && source === 'capture') {
          setMessage({ type: 'error', text: '没找到二维码，请对准完整二维码重新拍照。' });
          return;
        }
        // Only the masked copy reaches previews, OCR, vision, tiling and verification.
        const dataUrl = qr ? qr.mask() : original;
        loaded.push({
          id: generateId(),
          fileName: file ? input.name : input.fileName || '分享课表.png',
          dataUrl, width, height,
          byteSize: estimateDataUrlBytes(dataUrl),
          mimeType: qr ? 'image/png' : (file ? input.type : input.mimeType) || 'image/png',
          maskedQr: Boolean(qr),
          campusPoster: Boolean(campusLink),
        });
      }
      const next = [...existing, ...loaded];
      setMode('file');
      setImages(next);
      setFileName(next.length === 1 ? next[0].fileName : `${next.length} 张截图`);
      setReplaceAll(false);
      if (inputs.length > batch.length) {
        setMessage({ type: 'info', text: '每次最多 6 张图片，请分批导入。' });
        return;
      }
      if (next.some(image => image.maskedQr)) {
        setMessage(null);
        return;
      }
      // Simple PNG grids can be tiny despite preserving every original pixel.
      const warning = loaded.map(item => detectImageQualityWarning(
        item.width, item.height, item.mimeType === 'image/png' ? 0 : item.byteSize,
      )).find(Boolean);
      if (warning) {
        setMessage({ type: 'info', text: warning });
      } else if (source === 'share' && hasAiApiKey(aiConfig)) {
        await handleAiParse(loaded);
      } else {
        setMessage(scan ? { type: 'info', text: '没找到二维码，已保留图片，可直接识别课表。' } : null);
      }
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : '图片读取失败，请重新选择。' });
    } finally {
      setBusy(false);
      setQrBusy(false);
    }
  }

  const handleQrImageSelected = (file: File) => handleImagesAdded([file], false, 'qr');

  async function handleFileSelected(file: File) {
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)) {
      await handleImagesAdded([file], false);
      return;
    }

    setBusy(true);
    setPortalFallback(false);
    setFileName(file.name);
    setRawText('');
    setAiStructuredText(null);
    setStructuredTables([]);
    setTableSourceBadge('');
    setSourcePdfFile(null);
    setShowRawText(false);
    setImages([]);
    setRawHtml(null);
    setDrafts([]);
    setDetectedPeriods([]);
    setDetectedSemester(undefined);
    setQrOutcome(null);
    setAuditNotes([]);
    setMessage({ type: 'info', text: `正在读取并还原 ${file.name} 的表格结构...` });

    try {
      const doc = await extractDocumentContent(file);
      if (doc.isPdf && doc.sourceFile) {
        setSourcePdfFile(doc.sourceFile);
      }

      if (doc.kind === 'image' && (doc.imageDataUrls?.length || doc.imageDataUrl)) {
        const urls = doc.imageDataUrls?.length ? doc.imageDataUrls : [doc.imageDataUrl!];
        const pdfImages: VisionImageItem[] = [];
        for (let i = 0; i < urls.length; i++) {
          const { width, height } = await measureImageDataUrl(urls[i]);
          pdfImages.push({
            id: generateId(),
            fileName: urls.length > 1 ? `${file.name} 第${i + 1}页` : file.name,
            dataUrl: urls[i],
            width,
            height,
            byteSize: estimateDataUrlBytes(urls[i]),
            mimeType: 'image/png',
          });
        }
        setImages(pdfImages);
        setRawText(doc.text || '');
        setMessage({
          type: 'info',
          text: doc.isScannedPdf
            ? `扫描版 PDF 已无损转为 ${pdfImages.length} 张高清原图（未裁边），可点「GLM-OCR 精准还原」或「AI 识别」。`
            : '已无损载入原图，请点「AI 识别」。',
        });
        return;
      }

      setRawText(doc.text);
      setAiStructuredText(doc.aiStructuredText || null);
      if (doc.structuredTables && doc.structuredTables.length > 0) {
        setStructuredTables(doc.structuredTables);
        setTableSourceBadge(doc.formatLabel);
        setShowRawText(false);
      } else {
        setShowRawText(true);
      }
      setRawHtml(doc.html || null);
      if (doc.kind === 'html') setReplaceAll(courses.length === 0);

      const parseSource = doc.html || doc.text;
      const result = autoParseTimetable(parseSource, file.name, settings);
      if (result.courses.length > 0) {
        applyParseResult(
          result.courses,
          result.detectedPeriods,
          `${doc.formatLabel} · ${result.detectedFormat}`,
        );
      } else {
        setMessage({
          type: 'info',
          text: doc.aiStructuredText
            ? '已还原表格行列坐标结构，可直接点击「AI 识别」高精度解析。'
            : result.warnings[0] || '未识别到课程，请检查文件内容或点击「AI 识别」。',
        });
      }
    } catch (err) {
      setMessage({
        type: 'error',
        text: `文件读取失败：${err instanceof Error ? err.message : '请检查文件是否损坏或加密'}`,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSharedImport(payload: NativeSharedPayload) {
    if (payload.kind === 'images') {
      setMode('file');
      await handleImagesAdded(payload.images, false, 'share');
      return;
    }
    const text = payload.text.trim();
    if (extractPerfectCampusLink(text) || /^GTS[01]:/.test(text) || /^https?:\/\//i.test(text)) {
      await processQrText(text, false);
      return;
    }
    stopCamera();
    clearSource();
    setMode('file');
    const res = autoParseTimetable(text, '分享课表.txt', settings);
    if (res.courses.length === 0 && extractHttpUrlFromQrText(text)) {
      await processQrText(text, false);
      return;
    }
    setShowRawText(true);
    setRawText(text);
    if (res.courses.length > 0) {
      applyParseResult(res.courses, res.detectedPeriods, `系统分享 · ${res.detectedFormat}`);
    }
  }

  // Defer a second share until the first read finishes. StrictMode can replay effects.
  const consumedShare = useRef<NativeSharedPayload | null>(null);
  useEffect(() => {
    if (!initialSharedPayload) {
      consumedShare.current = null;
      return;
    }
    if (consumedShare.current === initialSharedPayload || busy || portalBusy || qrBusy || ocrBusy || verifying) return;
    consumedShare.current = initialSharedPayload;
    onConsumedSharedPayload?.();
    void handleSharedImport(initialSharedPayload);
  }, [initialSharedPayload, onConsumedSharedPayload, busy, portalBusy, qrBusy, ocrBusy, verifying]);

  // Keep fresh refs for Ctrl+V paste handler without churning event listeners
  const qrImageHandlerRef = useRef(handleQrImageSelected);
  qrImageHandlerRef.current = handleQrImageSelected;
  const imagesAddedHandlerRef = useRef(handleImagesAdded);
  imagesAddedHandlerRef.current = handleImagesAdded;

  // Support Ctrl+V pasting a QR screenshot or timetable screenshot directly when modal is open
  useEffect(() => {
    if (suspended || busy || verifying || qrBusy || portalBusy || ocrBusy || mode === 'share' || mode === 'portal') return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedImages: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) pastedImages.push(file);
        }
      }
      if (pastedImages.length > 0) {
        e.preventDefault();
        if (mode === 'qr') {
          void qrImageHandlerRef.current(pastedImages[0]);
        } else {
          void imagesAddedHandlerRef.current(pastedImages, images.length > 0);
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [suspended, busy, verifying, qrBusy, portalBusy, ocrBusy, mode, images.length]);

  const startCameraScan = async () => {
    if (portalRuntime === 'android') {
      qrCaptureInputRef.current?.click();
      return;
    }
    setCameraError(null);
    setQrOutcome(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('当前环境不支持调用摄像头，请选择二维码图片。');
      return;
    }

    try {
      const request = ++cameraRequest.current;
      const [stream, decodeRgba] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        }),
        loadQrRgbaDecoder(),
      ]);
      if (request !== cameraRequest.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      // Prefer hardware-accelerated BarcodeDetector on Chromium / Android WebView when available
      type NativeBarcodeDetector = {
        detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
      };
      let nativeDetector: NativeBarcodeDetector | null = null;
      try {
        const Ctor = (window as unknown as {
          BarcodeDetector?: new (opts: { formats: string[] }) => NativeBarcodeDetector;
        }).BarcodeDetector;
        if (Ctor) {
          nativeDetector = new Ctor({ formats: ['qr_code'] });
        }
      } catch {
        nativeDetector = null;
      }

      streamRef.current = stream;
      setCameraActive(true);
      let detectingNative = false;

      requestAnimationFrame(() => {
        const video = videoRef.current;
        if (!video || !streamRef.current) return;
        video.srcObject = stream;
        video.play().catch(() => {});

        const tick = (ts: number) => {
          if (!streamRef.current || !videoRef.current) return;
          if (
            ts - lastScanTsRef.current >= 150 &&
            video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
            video.videoWidth > 0 &&
            video.videoHeight > 0
          ) {
            lastScanTsRef.current = ts;
            if (nativeDetector && !detectingNative) {
              detectingNative = true;
              nativeDetector
                .detect(video)
                .then((codes) => {
                  const hit = codes.find((c) => c.rawValue && c.rawValue.trim())?.rawValue?.trim();
                  if (hit && streamRef.current) {
                    stopCamera();
                    void processQrText(hit);
                  }
                })
                .catch(() => {
                  nativeDetector = null;
                })
                .finally(() => {
                  detectingNative = false;
                });
            }

            if (!scanCanvasRef.current) {
              scanCanvasRef.current = document.createElement('canvas');
            }
            const canvas = scanCanvasRef.current;
            const scale = Math.min(1, 760 / Math.max(video.videoWidth, video.videoHeight));
            const w = Math.max(1, Math.round(video.videoWidth * scale));
            const h = Math.max(1, Math.round(video.videoHeight * scale));
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, w, h);
              const imgData = ctx.getImageData(0, 0, w, h);
              const decoded = decodeRgba(imgData.data, w, h);
              if (decoded) {
                stopCamera();
                void processQrText(decoded);
                return;
              }
            }
          }
          scanRafRef.current = requestAnimationFrame(tick);
        };
        scanRafRef.current = requestAnimationFrame(tick);
      });
    } catch (err) {
      stopCamera();
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraError('未获得摄像头权限，请在系统设置中允许相机权限，或点击「选择图片」识别二维码。');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCameraError('未检测到可用摄像头，请点击「选择图片」从相册识别二维码。');
      } else {
        setCameraError('摄像头启动失败，请点击「选择图片」从相册识别二维码。');
      }
    }
  };

  const jumpToScreenshotOrPdfImport = (triggerPicker?: 'image' | 'rawImage' | 'file') => {
    playSoftSwitchTick();
    stopCamera();
    clearSource();
    setMode('file');
    setMessage({
      type: 'info',
      text: '请选择保存的教务网页、PDF 或课表原图。长截图建议点击「导入原图」防止压缩。',
    });
    if (triggerPicker === 'rawImage') {
      rawImageInputRef.current?.click();
    } else if (triggerPicker === 'image') {
      imageInputRef.current?.click();
    } else if (triggerPicker === 'file') {
      fileInputRef.current?.click();
    }
  };

  const handleLocalParse = () => {
    const src = rawHtml || rawText;
    if (!src.trim()) {
      setMessage({ type: 'error', text: '请先上传课表文件或粘贴课表文本' });
      return;
    }
    const result = portalFallback
      ? parsePortalTimetable('', rawText)
      : autoParseTimetable(src, fileName, settings);
    applyParseResult(result.courses, result.detectedPeriods, result.detectedFormat, result.warnings[0]);
  };

  const handleRenderPdfImages = async () => {
    if (!sourcePdfFile) return;
    setBusy(true);
    setMessage({ type: 'info', text: '正在将 PDF 页面渲染为无损高清原图...' });
    try {
      const urls = await renderPdfFileToImages(sourcePdfFile, 6);
      if (urls.length === 0) {
        setMessage({ type: 'error', text: '未能渲染 PDF 页面，请检查文件是否损坏。' });
        return;
      }
      const pdfImgs: VisionImageItem[] = [];
      for (let i = 0; i < urls.length; i++) {
        const { width, height } = await measureImageDataUrl(urls[i]);
        pdfImgs.push({
          id: generateId(),
          fileName: `${sourcePdfFile.name} 第${i + 1}页`,
          dataUrl: urls[i],
          width,
          height,
          byteSize: estimateDataUrlBytes(urls[i]),
          mimeType: 'image/png',
        });
      }
      setImages(pdfImgs);
      setMessage({
        type: 'success',
        text: `已将 PDF 转为 ${pdfImgs.length} 张无损高清页图，点击「AI 识别」即可直接看图提取课表。`,
      });
    } catch (err) {
      setMessage({
        type: 'error',
        text: `PDF 转图失败：${err instanceof Error ? err.message : '请重试'}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleGlmOcrParse = async () => {
    if (!hasGlmOcrReady(aiConfig)) {
      setMessage({
        type: 'info',
        text: '请先在「AI 助手 → 设置」底部开启智谱 GLM-OCR 并填写 API Key（支持直接精准还原 PDF 和复杂课表图片）。',
      });
      onOpenAiSettings();
      return;
    }
    if (!sourcePdfFile && images.length === 0) {
      setMessage({ type: 'error', text: '请先上传课表 PDF 或课表原图。' });
      return;
    }
    setOcrBusy(true);
    setAuditNotes([]);
    setMessage({
      type: 'info',
      text: sourcePdfFile
        ? '正在调用智谱 GLM-OCR 直接解析原 PDF 课表与合并单元格...'
        : `正在调用智谱 GLM-OCR 高精度还原 ${images.length} 张课表原图的表格结构...`,
    });
    try {
      const { parseFileWithGlmOcr, parseBatchWithGlmOcr } = await import('../services/glmOcrService');
      const res = sourcePdfFile
        ? await parseFileWithGlmOcr(aiConfig, {
            fileDataUrl: await readFileAsDataUrl(sourcePdfFile),
          })
        : await parseBatchWithGlmOcr(
            aiConfig,
            images.map((item) => item.dataUrl),
          );

      setRawText(res.plainText);
      setAiStructuredText(res.aiStructuredText);
      if (res.html) setRawHtml(res.html);
      if (res.tables.length > 0) {
        setStructuredTables(res.tables);
        setTableSourceBadge(`GLM-OCR 高精度还原（${res.pageCount} 页）`);
        setShowRawText(false);
      } else {
        setShowRawText(true);
      }

      const localRes = autoParseTimetable(res.html || res.plainText, fileName, settings);
      if (localRes.courses.length > 0) {
        applyParseResult(
          localRes.courses,
          localRes.detectedPeriods,
          `GLM-OCR 表格还原 · ${localRes.detectedFormat}`,
        );
      } else {
        setMessage({
          type: 'success',
          text: `GLM-OCR 已精准还原课表结构${res.tables.length > 0 ? `（${res.tables.length} 张表格）` : ''}，请点击「AI 识别」自动提取所有课程！`,
        });
      }
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'GLM-OCR 解析失败',
      });
    } finally {
      setOcrBusy(false);
    }
  };

  const handleAiParse = async (sharedImages?: ImportImage[]) => {
    if (!hasAiApiKey(aiConfig)) {
      setMessage({
        type: 'error',
        text: '请先配置 AI 密钥。',
      });
      return;
    }
    // A warm Android share can arrive while a PDF or another image is open.
    // Do not read the previous render's source when processing the new batch.
    const pdf = sharedImages ? null : sourcePdfFile;
    let effectiveImageUrls = (sharedImages ?? images).map((img) => img.dataUrl);
    let effectiveRawText = sharedImages ? '' : rawText;
    let effectiveStructuredText = sharedImages ? undefined : aiStructuredText || undefined;
    let usedGlmOcr = !sharedImages && tableSourceBadge.includes('GLM-OCR');

    if (!effectiveRawText.trim() && !effectiveStructuredText?.trim() && effectiveImageUrls.length === 0 && !pdf) {
      setMessage({ type: 'error', text: '请先上传课表文档/原图，或粘贴课表文字' });
      return;
    }
    setBusy(true);
    setAuditNotes([]);
    try {
      if (hasGlmOcrReady(aiConfig) && !usedGlmOcr && (pdf || effectiveImageUrls.length > 0)) {
        setMessage({
          type: 'info',
          text: '正在用 GLM-OCR 读取课表…',
        });
        try {
          const { parseFileWithGlmOcr, parseBatchWithGlmOcr } = await import('../services/glmOcrService');
          const ocrRes = pdf
            ? await parseFileWithGlmOcr(aiConfig, {
                fileDataUrl: await readFileAsDataUrl(pdf),
              })
            : await parseBatchWithGlmOcr(aiConfig, effectiveImageUrls);
          if (!ocrRes.plainText.trim() && !ocrRes.aiStructuredText?.trim()) throw new Error('OCR 未识别到内容');
          effectiveRawText = ocrRes.plainText;
          effectiveStructuredText = ocrRes.aiStructuredText;
          setRawText(ocrRes.plainText);
          setAiStructuredText(ocrRes.aiStructuredText);
          if (ocrRes.html) setRawHtml(ocrRes.html);
          if (ocrRes.tables.length > 0) {
            setStructuredTables(ocrRes.tables);
            setTableSourceBadge(`GLM-OCR 高精度还原（${ocrRes.pageCount} 页）`);
            setShowRawText(false);
          }
          if (sharedImages || !campusPoster || ocrRes.tables.length > 0) effectiveImageUrls = [];
          usedGlmOcr = true;
        } catch {
          // Gracefully fall back to direct vision / text extraction
        }
      }

      const modeLabel = usedGlmOcr
        ? 'GLM-OCR 表格坐标'
        : effectiveImageUrls.length > 0
          ? effectiveImageUrls.length === 1 && highResTiling
            ? '原图 + 高清切片'
            : `${effectiveImageUrls.length} 张无损原图`
          : effectiveStructuredText
            ? '结构化表格坐标'
            : '文本';
      setMessage({
        type: 'info',
        text: `正在调用 ${aiConfig.model}（${modeLabel}模式）高精度分析课表与作息时间...`,
      });
      const { parseTimetableWithAi, verifyTimetableWithAi } = await import('../services/aiService');
      const res = await parseTimetableWithAi(aiConfig, {
        text: effectiveRawText.slice(0, 28000),
        structuredText: effectiveStructuredText,
        imageDataUrls: effectiveImageUrls.length > 0 ? effectiveImageUrls : undefined,
        highResTiling,
      });

      let finalCourses = res.courses;
      let finalPeriods = res.detectedPeriods;
      let supplementedCount = 0;
      if (!sharedImages && !campusPoster && rawText.trim() && !portalFallback) {
        const localBackup = autoParseTimetable(rawHtml || rawText, fileName, settings);
        if (localBackup.courses.length > res.courses.length) {
          const merged = [...res.courses];
          for (const lc of localBackup.courses) {
            const exists = merged.some(
              (ac) =>
                ac.dayOfWeek === lc.dayOfWeek &&
                ac.startPeriod === lc.startPeriod &&
                ac.endPeriod === lc.endPeriod &&
                ac.startWeek === lc.startWeek &&
                ac.endWeek === lc.endWeek &&
                ac.weekType === lc.weekType &&
                (ac.name === lc.name || ac.name.includes(lc.name) || lc.name.includes(ac.name)),
            );
            if (!exists) {
              merged.push(lc);
              supplementedCount += 1;
            }
          }
          finalCourses = merged;
        }
      }

      let verifiedTag = '';
      if (autoDoubleCheck && finalCourses.length > 0) {
        setMessage({
          type: 'info',
          text: `初版已识别 ${finalCourses.length} 门课，正在执行第二轮 AI 逐格复核查漏...`,
        });
        const verified = await verifyTimetableWithAi(aiConfig, {
          drafts: finalCourses,
          detectedPeriods: finalPeriods,
          text: effectiveRawText.slice(0, 28000),
          structuredText: effectiveStructuredText,
          imageDataUrls: effectiveImageUrls.length > 0 ? effectiveImageUrls : undefined,
          highResTiling,
        });
        if (verified.courses.length > 0) {
          finalCourses = verified.courses;
          finalPeriods = verified.detectedPeriods;
          setAuditNotes(verified.auditNotes);
          verifiedTag = verified.auditNotes.length > 0
            ? ` · 二次复核修正 ${verified.auditNotes.length} 处`
            : ' · 二次复核无漏';
        }
      }

      const tags: string[] = [];
      if (usedGlmOcr) tags.push('GLM-OCR表格');
      else if (res.usedScrollBatches) tags.push(`超长图${res.usedTileCount}段分批识别`);
      else if (res.usedTileCount > 0) tags.push(`原图+${res.usedTileCount}高清切片`);
      else if (effectiveImageUrls.length > 1) tags.push(`${effectiveImageUrls.length}张原图`);
      else if (effectiveImageUrls.length === 1) tags.push('原图高清');
      if (res.usedStructuredTable && !usedGlmOcr) tags.push('坐标矩阵');
      if (supplementedCount > 0) tags.push(`补全${supplementedCount}门同格换课`);
      const detailLabel = tags.length > 0 ? ` · ${tags.join(' / ')}` : '';

      applyParseResult(
        finalCourses,
        finalPeriods,
        `${usedGlmOcr ? 'GLM-OCR + AI' : effectiveImageUrls.length > 0 ? 'AI 识图' : 'AI 识表'} (${aiConfig.model})${detailLabel}${verifiedTag}`,
        'AI 未从内容中提取到课程，请检查文本或截图是否清晰。',
      );
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'AI 解析失败，请检查模型配置',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAiVerify = async () => {
    if (!hasAiApiKey(aiConfig)) {
      onOpenAiSettings();
      return;
    }
    const imageUrls = images.map((img) => img.dataUrl);
    if (drafts.length === 0 || (!rawText.trim() && !aiStructuredText?.trim() && imageUrls.length === 0)) {
      return;
    }
    setVerifying(true);
    setAuditNotes([]);
    setMessage({
      type: 'info',
      text: `正在调用 ${aiConfig.model} 对照原始课表逐格复核漏课、串列与周次...`,
    });
    try {
      const { verifyTimetableWithAi } = await import('../services/aiService');
      const verified = await verifyTimetableWithAi(aiConfig, {
        drafts,
        detectedPeriods,
        text: rawText.slice(0, 28000),
        structuredText: aiStructuredText || undefined,
        imageDataUrls: imageUrls.length > 0 ? imageUrls : undefined,
        highResTiling,
      });
      if (verified.courses.length > 0) {
        playSoftSwitchTick();
        setDrafts(verified.courses);
        setDetectedPeriods(verified.detectedPeriods);
        setAuditNotes(verified.auditNotes);
        setMessage({
          type: 'success',
          text:
            verified.auditNotes.length > 0
              ? `AI 复核完成（共 ${verified.courses.length} 门）：发现并修正 ${verified.auditNotes.length} 处细节，请查看下方清单。`
              : `AI 复核通过（共 ${verified.courses.length} 门）：对照原表未发现漏课或串列错误。`,
        });
      } else {
        setMessage({ type: 'error', text: '复核未返回有效课程列表，已保留原预览结果。' });
      }
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'AI 复核失败，请稍后重试',
      });
    } finally {
      setVerifying(false);
    }
  };

  const downloadCsvTemplate = () => {
    const blob = new Blob(['\uFEFF' + SAMPLE_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '课表导入模板.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadShareQrPng = () => {
    if (!shareQr?.qrDataUrl) return;
    const a = document.createElement('a');
    a.href = shareQr.qrDataUrl;
    const tag = (settings.semesterName || '课表').replace(/[\\/:*?"<>|\s]+/g, '-');
    a.download = `日程清单-${tag}-二维码.png`;
    a.click();
  };

  const copyShareCode = async () => {
    if (!shareQr?.shareCode) return;
    try {
      await navigator.clipboard.writeText(shareQr.shareCode);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2000);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = shareQr.shareCode;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2000);
    }
  };

  const confirmImport = () => {
    if (drafts.length === 0) return;
    const items = draftsToCourseItems(drafts);
    onImport(
      items,
      replaceAll,
      applyDetectedPeriods && detectedPeriods.length > 0 ? detectedPeriods : undefined,
      applyDetectedSemester && detectedSemester ? detectedSemester : undefined,
    );
    onClose();
  };

  const switchTab = (nextMode: ImportTimetableMode) => {
    if (nextMode === mode || portalBusy || qrBusy || busy || verifying || ocrBusy) return;
    if (portalFallback || mode === 'portal' || nextMode === 'portal') clearSource();
    playSoftSwitchTick();
    setMode(nextMode);
  };

  const hasText = Boolean((rawHtml || rawText).trim());
  const reading = busy || qrBusy || portalBusy || verifying || ocrBusy;
  const qrPortalUrl = qrOutcome?.kind === 'auth_gated' ? qrOutcome.portalUrl : undefined;
  const canOpenQrUrlInPortal = Boolean(portalSupported && qrPortalUrl);

  if (suspended) return null;
  return (
    <div className="modal-backdrop timetable-import-backdrop" role="dialog" aria-modal="true" aria-labelledby="import-heading" onClick={onClose}>
      <div className="modal-card timetable-import" style={{ maxWidth: 580 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title" id="import-heading">{mode === 'share' ? '分享课表' : '导入课表'}</h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        {/* Always-mounted file pickers so 1-click redirect from QR/Portal tabs can open them synchronously */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.xlsx,.xls,.docx,.ics,.html,.htm,.csv,.tsv,.txt,.json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void handleFileSelected(f);
          }}
        />
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            if (files.length > 0) void handleImagesAdded(files, images.length > 0);
          }}
        />
        <input
          ref={rawImageInputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,.bmp,.gif,.heic,application/octet-stream"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            if (files.length === 0) return;
            const imageFiles = files.filter(
              (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif|heic)$/i.test(f.name),
            );
            if (imageFiles.length === 0) {
              setMessage({ type: 'error', text: '请选择 PNG / JPG / WebP 等图片原文件。' });
              return;
            }
            void handleImagesAdded(imageFiles, mode === 'file' && images.length > 0 && !campusPoster);
          }}
        />
        {portalRuntime === 'android' && (
          <input
            ref={qrCaptureInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleImagesAdded([file], false, 'capture');
            }}
          />
        )}
        <input
          ref={qrImageInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void handleQrImageSelected(f);
          }}
        />

        <div className="modal-body">
          <div className="import-mode-tabs" role="tablist" aria-label="课表导入与分享">
            {([['portal', '教务登录'], ['file', '文件'], ['qr', '二维码'], ['share', '分享']] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                disabled={reading}
                aria-selected={mode === key}
                className={`import-mode-tab ${mode === key ? 'active' : ''}`}
                onClick={() => switchTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === 'file' && (
            <>
              {campusPoster ? (
                <CampusImport
                  poster
                  busy={reading}
                  onPick={() => rawImageInputRef.current?.click()}
                  onOpen={perfectCampusSupported ? () => handleOpenPerfectCampus() : undefined}
                />
              ) : (
                <ImportSources
                  busy={reading}
                  onFile={() => fileInputRef.current?.click()}
                  onImage={() => imageInputRef.current?.click()}
                  onRawImage={() => rawImageInputRef.current?.click()}
                />
              )}
              {!images.length && <details className="settings-section import-help">
                <summary>支持的格式与示例<ChevronDown size={16} /></summary>
                <p>支持 PDF、Excel、Word、ICS、教务网页、CSV、JSON 和纯文本。截图和扫描件需要 AI 识别。</p>
                <div className="quick-chips">
                  <button type="button" className="chip-btn" onClick={downloadCsvTemplate}>
                    <Download size={14} />
                    CSV 模板
                  </button>

                  <button
                    type="button"
                    className="chip-btn"
                    disabled={busy}
                    onClick={() => {
                      setImages([]);
                      setAiStructuredText(null);
                      setStructuredTables([]);
                      setTableSourceBadge('');
                      setSourcePdfFile(null);
                      setShowRawText(true);
                      setAuditNotes([]);
                      setRawHtml(null);
                      setFileName(null);
                      setPortalFallback(false);
                      setQrOutcome(null);
                      setRawText(SAMPLE_TIMETABLE_TEXT);
                      const res = autoParseTimetable(SAMPLE_TIMETABLE_TEXT, null, settings);
                      applyParseResult(res.courses, res.detectedPeriods, res.detectedFormat);
                    }}
                  >
                    <FileSpreadsheet size={13} />
                    载入示例
                  </button>
                </div>
              </details>}

              {!campusPoster && images.some(image => image.maskedQr) && (
                <div className="info-banner" role="status">已在本地遮挡图片中的二维码。</div>
              )}

              {images.length > 0 && (
                <div className="import-image-grid">
                  {images.map((img, idx) => (
                    <div key={img.id} className="import-image-card">
                      <img src={img.dataUrl} alt={`课表图片 ${idx + 1}`} />
                      <div className="import-image-card-foot">
                        <span className="import-image-meta" title={img.fileName}>
                          {img.width > 0 && img.height > 0 ? `${img.width}×${img.height}` : '课表图片'}
                        </span>
                        <button
                          type="button"
                          className="icon-btn icon-btn-sm"
                          disabled={reading}
                          onClick={() => {
                            clearPreview();
                            setImages((prev) => prev.filter((item) => item.id !== img.id));
                          }}
                          aria-label={`移除第 ${idx + 1} 张原图`}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                  {images.length < 6 && (
                    <button
                      type="button"
                      className="import-image-add-card"
                      disabled={reading}
                      onClick={() => imageInputRef.current?.click()}
                      title="追加更多局部放大截图一起合并识别"
                    >
                      <Plus size={18} />
                      <span>追加原图</span>
                    </button>
                  )}
                </div>
              )}

              {(images.length > 0 || aiStructuredText || sourcePdfFile) && (
                <details className="settings-section import-help">
                  <summary>识别选项<ChevronDown size={16} /></summary>
                  <div className="import-precision-bar">
                    {(sourcePdfFile || images.length > 0) && (
                      <button
                        type="button"
                        className="ocr-action-btn"
                        disabled={busy || verifying || ocrBusy}
                        onClick={() => void handleGlmOcrParse()}
                        title={
                          hasGlmOcrReady(aiConfig)
                            ? '直接用智谱 GLM-OCR 还原 PDF / 截图合并表格'
                            : '点击开启智谱 GLM-OCR 高精度表格解析'
                        }
                      >
                        <ScanText size={13} />
                        {ocrBusy ? 'GLM-OCR 解析中…' : hasGlmOcrReady(aiConfig) ? 'GLM-OCR 精准还原' : '启用 GLM-OCR'}
                      </button>
                    )}
                    {sourcePdfFile && images.length === 0 && (
                      <button
                        type="button"
                        className="ocr-action-btn secondary"
                        disabled={busy || verifying || ocrBusy}
                        onClick={() => void handleRenderPdfImages()}
                        title="把 PDF 渲染为高清无损页图，交给视觉模型直接识图"
                      >
                        <Images size={13} />
                        转高清页图
                      </button>
                    )}
                    {images.length === 1 && (
                      <label className="exam-inline-check" title="保留完整原图并自动追加原像素高清局部切片（带表头拼接）">
                        <input
                          type="checkbox"
                          checked={highResTiling}
                          disabled={busy || verifying || ocrBusy}
                          onChange={(e) => setHighResTiling(e.target.checked)}
                        />
                        <span>高清切片增强</span>
                      </label>
                    )}
                    <label className="exam-inline-check" title="初版识别完成后自动执行第二轮逐格复核查漏">
                      <input
                        type="checkbox"
                        checked={autoDoubleCheck}
                        disabled={busy || verifying || ocrBusy}
                        onChange={(e) => setAutoDoubleCheck(e.target.checked)}
                      />
                      <span>自动二次复核</span>
                    </label>
                  </div>
                </details>
              )}

              {structuredTables.length > 0 && (
                <StructuredTablePreview
                  tables={structuredTables}
                  sourceBadge={tableSourceBadge || '结构化表格'}
                  showRawText={showRawText}
                  onToggleRawText={() => setShowRawText((v) => !v)}
                />
              )}

              {(structuredTables.length === 0 || showRawText) && (!campusPoster || hasText) && (
                <textarea
                  disabled={busy || verifying || ocrBusy}
                  className="detail-notes-input"
                  rows={3}
                  aria-label="课表文字"
                  placeholder="或粘贴课表文字、截图（支持连续 Ctrl+V 多张原图）"
                  value={rawText}
                  onChange={(e) => {
                    clearPreview();
                    setRawText(e.target.value);
                    setAiStructuredText(null);
                    setStructuredTables([]);
                    setTableSourceBadge('');
                    setSourcePdfFile(null);
                    setRawHtml(null);
                    setFileName(null);
                    setPortalFallback(false);
                  }}
                />
              )}

              {(images.length > 0 || hasText) && (
                <ImportActions
                  busy={reading}
                  aiConfig={aiConfig}
                  hasText={hasText}
                  onLocal={handleLocalParse}
                  onAi={() => void handleAiParse()}
                  onOpenAiSettings={onOpenAiSettings}
                />
              )}
            </>
          )}

          {/* ======================== TAB 2: EMBEDDED CAMPUS PORTAL LOGIN ======================== */}
          {mode === 'portal' && (
            <>
              <SchoolPortalPicker
                value={portalInput}
                onChange={next => {
                  setPortalInput(next);
                  clearSource();
                }}
                onOpen={handleLaunchPortal}
                onImportFile={() => jumpToScreenshotOrPdfImport()}
                embedded={portalSupported}
                busy={portalBusy}
              />

              {portalFallback && (
                <div className="portal-ai-fallback" ref={feedbackRef} role="status">
                  <strong>未识别到完整课表</strong>
                  <span>
                    {hasAiApiKey(aiConfig)
                      ? '请确认已进入个人课表页并加载完成，也可点击下方检查提取文本或改用原图导课。'
                      : '当前页面不是标准表格（如移动端卡片课表）。配置 AI 密钥后可自动识别整页，或检查提取内容/改用原图。'}
                  </span>
                  <div className="portal-fallback-actions">
                    {(rawText.trim() || images.length > 0) && (
                      <button type="button" className="btn-tonal" onClick={() => setMode('file')}>
                        检查提取内容
                      </button>
                    )}
                    {!hasAiApiKey(aiConfig) && (
                      <button type="button" className="btn-primary" onClick={onOpenAiSettings}>
                        <Sparkles size={14} />
                        配置 AI 自动识别
                      </button>
                    )}
                  </div>
                </div>
              )}

              {!drafts.length && !portalFallback && (
                <div className="portal-qr-shortcut">
                  <button
                    type="button"
                    className="btn-tonal"
                    disabled={portalBusy}
                    onClick={() => {
                      switchTab('qr');
                    }}
                  >
                    <QrCode size={14} />
                    <span>扫二维码直达登录</span>
                  </button>
                  {perfectCampusSupported && (
                    <button
                      type="button"
                      className="btn-tonal"
                      disabled={portalBusy}
                      onClick={() => handleOpenPerfectCampus()}
                      title="打开整周课表后，截屏分享给日程清单"
                    >
                      <ExternalLink size={14} />
                      <span>打开完美校园</span>
                    </button>
                  )}
                </div>
              )}

              {recentPortals.length > 0 && !drafts.length && !portalFallback && (
                <div className="portal-recent-section">
                  <div className="detail-label" style={{ gap: 5 }}>
                    <History size={13} />
                    <span>最近使用</span>
                  </div>
                  <div className="portal-recent-chips">
                    {recentPortals.map((entry) => (
                      <div key={entry.url} className="portal-recent-chip">
                        <button
                          type="button"
                          className="portal-recent-chip-main"
                          disabled={portalBusy}
                          onClick={() => {
                            clearSource();
                            setPortalInput(entry.url);
                          }}
                          title={entry.url}
                        >
                          <Globe size={12} />
                          <span>{entry.label}</span>
                        </button>
                        <button
                          type="button"
                          className="portal-recent-chip-del"
                          aria-label={`移除 ${entry.label}`}
                          disabled={portalBusy}
                          onClick={() => {
                            setRecentPortals(removeRecentPortalEntry(entry.url));
                            if (normalizePortalInputUrl(portalInput)?.startsWith(entry.url)) {
                              setPortalInput('');
                              setMessage(null);
                            }
                          }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* ======================== TAB 3: QR CODE IMPORT ======================== */}
          {mode === 'qr' && (
            <>
              <div
                className={`qr-dropzone ${qrDragOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setQrDragOver(true);
                }}
                onDragLeave={() => setQrDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setQrDragOver(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file && !reading) void handleQrImageSelected(file);
                }}
              >
                <div className="qr-dropzone-icon">
                  <QrCode size={26} />
                </div>
                <div className="qr-dropzone-text">
                  <strong>{qrBusy || portalBusy ? '正在识别…' : '扫描或选择课表二维码'}</strong>
                </div>
                <div className="qr-dropzone-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => (cameraActive ? stopCamera() : void startCameraScan())}
                    disabled={reading}
                  >
                    {cameraActive ? <CameraOff size={14} /> : <Camera size={14} />}
                    {cameraActive ? '停止扫码' : portalRuntime === 'android' ? '拍照识码' : '相机扫码'}
                  </button>
                  <button
                    type="button"
                    className="btn-tonal"
                    onClick={() => qrImageInputRef.current?.click()}
                    disabled={reading}
                  >
                    <ImageIcon size={14} />
                    选择图片
                  </button>
                </div>
              </div>

              {cameraActive && (
                <div className="qr-camera-box">
                  <video ref={videoRef} className="qr-camera-video" playsInline muted />
                  <div className="qr-camera-frame" aria-hidden="true" />
                  <span className="qr-camera-hint">将二维码对准取景框</span>
                </div>
              )}

              {cameraError && <div className="info-banner error">{cameraError}</div>}

              <div className="qr-code-paste-row">
                <input
                  type="text"
                  className="field-control"
                  placeholder="粘贴链接或分享口令"
                  aria-label="链接或分享口令"
                  autoComplete="off"
                  disabled={reading}
                  value={qrInputText}
                  onChange={(e) => setQrInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && qrInputText.trim()) {
                      e.preventDefault();
                      void processQrText(qrInputText);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-tonal"
                  style={{ flexShrink: 0 }}
                  disabled={!qrInputText.trim() || reading}
                  onClick={() => void processQrText(qrInputText)}
                >
                  识别
                </button>
              </div>

              {portalSupported && (
                <label className="exam-inline-check qr-auto-jump-row">
                  <input
                    type="checkbox"
                    checked={autoJumpQrUrl}
                    disabled={reading}
                    onChange={(e) => setAutoJumpQrUrl(e.target.checked)}
                  />
                  <span>扫码后自动打开教务网页</span>
                </label>
              )}

              {qrOutcome?.kind === 'auth_gated' && (qrOutcome.preferNativeApp === 'perfect_campus' ? (
                <CampusImport
                  busy={reading}
                  onPick={() => rawImageInputRef.current?.click()}
                  onOpen={perfectCampusSupported ? () => handleOpenPerfectCampus(qrOutcome.rawText) : undefined}
                  onWeb={qrPortalUrl && !isAppOnlyCampusLink(qrPortalUrl)
                    ? () => void handleLaunchPortal(qrPortalUrl, 'qr', { preserveQrOutcome: qrOutcome })
                    : undefined}
                />
              ) : (
                <div className="qr-auth-card" role="alert">
                  <div className="qr-auth-head">
                    <span className="qr-auth-icon" aria-hidden="true">
                      <Lock size={18} />
                    </span>
                    <div className="qr-auth-head-text">
                      <div className="qr-auth-title-row">
                        <strong>{qrOutcome.title}</strong>
                        <span className="qr-auth-badge">{qrOutcome.badge}</span>
                      </div>
                      <span className="qr-auth-platform">识别来源：{qrOutcome.platform}</span>
                    </div>
                  </div>

                  <p className="qr-auth-msg">{qrOutcome.message}</p>
                  <p className="qr-auth-tip">{qrOutcome.tip}</p>

                  {qrPortalUrl && (
                    <div className="qr-raw-preview">
                      <span>域名</span>
                      <code>{new URL(qrPortalUrl).host}</code>
                    </div>
                  )}

                  <div className="qr-auth-actions">
                    {canOpenQrUrlInPortal && qrPortalUrl && (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={portalBusy}
                        onClick={() => {
                          void handleLaunchPortal(qrPortalUrl, 'qr', {
                            autoExtract: true,
                            preserveQrOutcome: qrOutcome,
                          });
                        }}
                      >
                        <LogIn size={14} />
                        <span>{portalBusy ? '正在打开…' : '登录并识别'}</span>
                      </button>
                    )}
                    {!portalSupported && qrPortalUrl && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => {
                          window.open(qrPortalUrl, '_blank', 'noopener,noreferrer');
                        }}
                      >
                        <ExternalLink size={14} />
                        <span>新窗口打开链接</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={
                        canOpenQrUrlInPortal ||
                        (!portalSupported && qrPortalUrl)
                          ? 'btn-tonal'
                          : 'btn-primary'
                      }
                      onClick={() => jumpToScreenshotOrPdfImport('rawImage')}
                    >
                      <ImageIcon size={14} />
                      <span>导入原图（推荐）</span>
                    </button>
                    <button
                      type="button"
                      className="btn-tonal"
                      onClick={() => jumpToScreenshotOrPdfImport('file')}
                    >
                      <FileText size={14} />
                      <span>选 PDF / Excel</span>
                    </button>
                  </div>
                </div>
              ))}

              {qrOutcome?.kind === 'unsupported' && (
                <div className="qr-auth-card is-neutral" role="status">
                  <div className="qr-auth-head">
                    <span className="qr-auth-icon neutral" aria-hidden="true">
                      <QrCode size={18} />
                    </span>
                    <div className="qr-auth-head-text">
                      <strong>{qrOutcome.title}</strong>
                    </div>
                  </div>
                  <p className="qr-auth-msg">{qrOutcome.message}</p>
                  {qrOutcome.rawText && (
                    <div className="qr-raw-preview" title={qrOutcome.rawText}>
                      <span>二维码内容：</span>
                      <code>{qrOutcome.rawText}</code>
                    </div>
                  )}
                  <div className="qr-auth-actions">
                    <button
                      type="button"
                      className="btn-tonal"
                      onClick={() => jumpToScreenshotOrPdfImport()}
                    >
                      <span>改用「截图 / PDF 导课」</span>
                      <ArrowRight size={14} />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ======================== TAB 4: GENERATE SHARE QR ======================== */}
          {mode === 'share' && (
            <div className="qr-share-panel">
              {courses.length === 0 ? (
                <div className="qr-share-empty">
                  <QrCode size={32} color="var(--text-muted)" />
                  <strong>添加课程后即可分享</strong>
                </div>
              ) : (
                <>
                  <div className="portal-instructions">
                    {courses.length} 门课 · {settings.periods.length} 节作息
                    <br />二维码和口令包含课表信息，请仅分享给信任的人。
                  </div>

                  {shareBusy ? (
                    <div className="qr-share-loading">正在生成二维码…</div>
                  ) : shareQr ? (
                    <div className="qr-share-card">
                      {shareQr.qrDataUrl ? (
                        <div className="qr-share-img-frame">
                          <img src={shareQr.qrDataUrl} alt="当前课表离线分享二维码" />
                        </div>
                      ) : (
                        <div className="info-banner error" style={{ width: '100%' }}>
                          课表过大，无法生成单张二维码。请改用分享口令。
                        </div>
                      )}

                      <div className="qr-share-meta">
                        <strong>{settings.semesterName || '当前学期课表'}</strong>
                        <span>
                          共 {shareQr.courseCount} 门课程 · 第 1 周周一 {settings.semesterStartDate} · 压缩体积{' '}
                          {shareQr.charLength} 字符
                        </span>
                      </div>

                      <div className="qr-share-actions">
                        {shareQr.qrDataUrl && (
                          <button type="button" className="btn-primary" onClick={downloadShareQrPng}>
                            <Download size={14} />
                            保存二维码图片
                          </button>
                        )}
                        <button type="button" className="btn-tonal" onClick={() => void copyShareCode()}>
                          {shareCopied ? <Check size={14} /> : <Copy size={14} />}
                          {shareCopied ? '已复制分享口令' : '复制分享口令'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="info-banner error">生成二维码失败，请稍后重试。</div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ======================== SHARED PREVIEW & PERIODS (file, portal & qr tabs) ======================== */}
          {mode !== 'share' && message && (
            <div
              role="status"
              ref={feedbackRef}
              className={`info-banner ${
                message.type === 'error' ? 'error' : message.type === 'success' ? 'success' : ''
              }`}
            >
              {message.text}
            </div>
          )}

          {mode !== 'share' && auditNotes.length > 0 && (
            <div className="import-audit-list" role="status">
              <strong>AI 复核修正明细：</strong>
              <ul>
                {auditNotes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            </div>
          )}

          {mode !== 'share' && detectedSemester && (
            <div className="detected-periods-box">
              <div className="detail-label" style={{ justifyContent: 'space-between' }}>
                <span>
                  学期设置
                  <strong>{detectedSemester.semesterName || '当前学期'}</strong>
                  {detectedSemester.semesterStartDate
                    ? `（第1周周一 ${detectedSemester.semesterStartDate}）`
                    : ''}
                </span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 500 }}>
                  <input
                    type="checkbox"
                    checked={applyDetectedSemester}
                    onChange={(e) => setApplyDetectedSemester(e.target.checked)}
                  />
                  更新开学周
                </label>
              </div>
            </div>
          )}

          {mode !== 'share' && detectedPeriods.length > 0 && (
            <div className="detected-periods-box">
              <div className="detail-label" style={{ justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Clock size={13} color="var(--primary)" />
                  作息时间（{detectedPeriods.length} 节）
                </span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 500 }}>
                  <input
                    type="checkbox"
                    checked={applyDetectedPeriods}
                    onChange={(e) => setApplyDetectedPeriods(e.target.checked)}
                  />
                  更新作息
                </label>
              </div>
              <div className="quick-chips" style={{ marginTop: 6 }}>
                {detectedPeriods.map((p) => (
                  <span key={p.period} className="meta-pill today">
                    第{p.period}节 {p.start}-{p.end}
                  </span>
                ))}
              </div>
            </div>
          )}

          {mode !== 'share' && drafts.length > 0 && (
            <div className="detail-field">
              <div className="detail-label" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                <span>
                  课程预览（{drafts.length} 门
                  {detectedFormat ? ` · ${detectedFormat}` : ''}）
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  {(hasText || images.length > 0) && (
                    <button
                      type="button"
                      className="btn-text"
                      style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                      disabled={busy || verifying}
                      onClick={() => void handleAiVerify()}
                      title="对照原始表格/原图再逐格核查一遍漏课、串列与周次"
                    >
                      <Sparkles size={13} />
                      {verifying ? '复核中…' : 'AI 复核查漏'}
                    </button>
                  )}
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 400 }}>
                    <input
                      type="checkbox"
                      checked={replaceAll}
                      onChange={(e) => setReplaceAll(e.target.checked)}
                    />
                    替换现有课表
                  </label>
                </div>
              </div>
              <div className="import-preview-list">
                {drafts.map((c, idx) => (
                  <div key={`${c.name}-${idx}`} className="import-preview-row">
                    <div className="import-preview-main">
                      <span className="import-preview-name">{c.name}</span>
                      <span className="import-preview-meta">
                        {WEEKDAY_NAMES_MON[(c.dayOfWeek - 1) % 7]}{' '}
                        {c.startPeriod === c.endPeriod
                          ? `第${c.startPeriod}节`
                          : `第${c.startPeriod}-${c.endPeriod}节`}
                        {c.startTime && c.endTime ? ` · ${c.startTime}-${c.endTime}` : ''}{' '}
                        · {formatCourseWeeksLabel(c)}
                        {c.location ? ` · ${c.location}` : ''}
                        {c.teacher ? ` · ${c.teacher}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      onClick={() => {
                        if (drafts.length === 1) clearPreview();
                        else setDrafts((prev) => prev.filter((_, i) => i !== idx));
                      }}
                      aria-label="移除该课程"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {mode !== 'share' && drafts.length > 0 && (
          <div className="modal-footer">
            <button type="button" className="btn-text" onClick={onClose}>取消</button>
            <button
              type="button"
              className="btn-primary"
              disabled={reading}
              onClick={confirmImport}
            >
              {replaceAll && courses.length > 0 ? '替换并导入' : '确认导入'} {drafts.length} 门
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
