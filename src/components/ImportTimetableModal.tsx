import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  CameraOff,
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
  Lock,
  LogIn,
  QrCode,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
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
  parseHtmlTimetable,
  type ParsedCourseDraft,
} from '../utils/timetableParser';
import { extractDocumentContent } from '../utils/documentExtractor';
import { hasAiApiKey, parseTimetableWithAi } from '../services/aiService';
import {
  classifyAndParseQrPayload,
  decodeQrFromImageFile,
  decodeQrFromRgba,
  generateTimetableQr,
  type GeneratedTimetableQr,
  type QrParseOutcome,
  type QrSemesterInfo,
} from '../utils/qrTimetable';
import {
  getPortalRuntimeMode,
  isEmbeddedCampusPortalSupported,
  launchCampusPortalAndExtract,
  loadRecentPortalEntries,
  normalizePortalInputUrl,
  removeRecentPortalEntry,
  saveRecentPortalEntry,
  type SavedPortalEntry,
} from '../utils/campusPortal';
import { playSoftSwitchTick } from '../utils/uiSound';

export type ImportTimetableMode = 'file' | 'portal' | 'qr' | 'share';

interface ImportTimetableModalProps {
  open: boolean;
  initialMode?: ImportTimetableMode;
  courses: CourseItem[];
  settings: TimetableSettings;
  aiConfig: AiConfig;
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
  open,
  initialMode = 'file',
  courses,
  settings,
  aiConfig,
  onClose,
  onImport,
  onOpenAiSettings,
}: ImportTimetableModalProps) {
  const [mode, setMode] = useState<ImportTimetableMode>(initialMode);
  const [rawText, setRawText] = useState('');
  const [rawHtml, setRawHtml] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ParsedCourseDraft[]>([]);
  const [detectedPeriods, setDetectedPeriods] = useState<PeriodTime[]>([]);
  const [detectedSemester, setDetectedSemester] = useState<QrSemesterInfo | undefined>(undefined);
  const [applyDetectedPeriods, setApplyDetectedPeriods] = useState(true);
  const [applyDetectedSemester, setApplyDetectedSemester] = useState(true);
  const [detectedFormat, setDetectedFormat] = useState<string | null>(null);
  const [replaceAll, setReplaceAll] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(
    null,
  );

  // Embedded Campus Portal states
  const portalRuntime = getPortalRuntimeMode();
  const portalSupported = isEmbeddedCampusPortalSupported();
  const [recentPortals, setRecentPortals] = useState<SavedPortalEntry[]>(() =>
    loadRecentPortalEntries(),
  );
  const [portalUrl, setPortalUrl] = useState<string>(() => loadRecentPortalEntries()[0]?.url || '');
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalLastMeta, setPortalLastMeta] = useState<{
    url: string;
    title: string;
    tableCount: number;
    frameCount: number;
  } | null>(null);

  // QR Import states
  const [qrInputText, setQrInputText] = useState('');
  const [qrOutcome, setQrOutcome] = useState<QrParseOutcome | null>(null);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrDragOver, setQrDragOver] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Share QR states
  const [shareQr, setShareQr] = useState<GeneratedTimetableQr | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const qrImageInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanRafRef = useRef<number | null>(null);
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScanTsRef = useRef<number>(0);

  const stopCamera = useCallback(() => {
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

  // Sync initialMode when modal opens; clean up camera when closing
  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setCameraError(null);
      setShareCopied(false);
      setRecentPortals(loadRecentPortalEntries());
    } else {
      stopCamera();
    }
  }, [open, initialMode, stopCamera]);

  // Stop camera if user leaves QR tab or unmounts
  useEffect(() => {
    if (mode !== 'qr') {
      stopCamera();
    }
  }, [mode, stopCamera]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  // Auto-generate share QR whenever user views the 'share' tab
  useEffect(() => {
    if (!open || mode !== 'share') return;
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
  }, [open, mode, courses, settings]);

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
      setApplyDetectedPeriods(periods.length > 0);
      setDetectedSemester(semesterInfo);
      setApplyDetectedSemester(Boolean(semesterInfo));
      setDetectedFormat(format);

      if (parsedCourses.length > 0) {
        const periodNote =
          periods.length > 0
            ? `，并自动识别出动态作息时间表（共 ${periods.length} 节，第1节 ${periods[0].start}-${periods[0].end}）`
            : '';
        setMessage({
          type: 'success',
          text: `解析成功（${format}）：共识别 ${parsedCourses.length} 门课程${periodNote}。`,
        });
      } else {
        setMessage({
          type: 'error',
          text: warning || '本地规则未能识别出课程，可点下方「AI 智能分析」精准提取复杂版式。',
        });
      }
    },
    [],
  );

  const handleLaunchPortal = useCallback(
    async (overrideUrl?: string) => {
      const targetRaw = (overrideUrl ?? portalUrl).trim();
      const normalized = normalizePortalInputUrl(targetRaw);
      if (!normalized) {
        setMessage({
          type: 'error',
          text: '请先输入有效的学校教务系统网址（例如 https://jwxt.xxx.edu.cn 或学校 WebVPN 网址）',
        });
        return;
      }

      setPortalUrl(normalized);
      const updatedRecent = saveRecentPortalEntry(normalized);
      setRecentPortals(updatedRecent);

      if (!portalSupported) {
        window.open(normalized, '_blank', 'noopener,noreferrer');
        setMessage({
          type: 'info',
          text: '已在新标签页打开教务网址。登录后可在课表页按 Ctrl+S 保存网页或截取整周课表图，再切回「截图 / PDF」页一键导入。',
        });
        return;
      }

      setPortalBusy(true);
      setPortalLastMeta(null);
      setDrafts([]);
      setDetectedPeriods([]);
      setDetectedSemester(undefined);
      setMessage({
        type: 'info',
        text: '已打开内置教务页面：请登录并进入「个人课表」页面，然后点击界面上的「提取当前页课表」。',
      });

      try {
        const result = await launchCampusPortalAndExtract(normalized);
        if (!result.ok) {
          if (result.cancelled) {
            setMessage({ type: 'info', text: '已关闭教务登录页面。' });
          } else {
            setMessage({ type: 'error', text: result.error || '教务页面提取失败，请重试。' });
          }
          return;
        }

        const extractedHtml = (result.html || '').trim();
        const extractedText = (result.text || '').trim();
        const extractedImg = result.imageDataUrl || null;
        const pageUrl = result.url || normalized;
        const pageTitle = result.title || '教务课表页面';

        setRecentPortals(saveRecentPortalEntry(normalized, pageTitle || undefined));
        setRawHtml(extractedHtml || null);
        setRawText(extractedText);
        setImageDataUrl(extractedImg);
        setFileName('campus-portal.html');
        setPortalLastMeta({
          url: pageUrl,
          title: pageTitle,
          tableCount: result.tableCount || 0,
          frameCount: result.frameCount || 1,
        });

        // Layer 1: HTML DOM table parser (supports rowspan/colspan, 新正方/旧正方/强智/青果/URP)
        let parsed = extractedHtml ? parseHtmlTimetable(extractedHtml) : null;

        // Layer 2: Plain-text timetable parser fallback
        if (!parsed || parsed.courses.length === 0) {
          if (extractedText) {
            parsed = autoParseTimetable(extractedText, 'campus-portal.txt', settings);
          }
        }

        if (parsed && parsed.courses.length > 0) {
          playSoftSwitchTick();
          applyParseResult(
            parsed.courses,
            parsed.detectedPeriods,
            `教务登录直提 · ${parsed.detectedFormat}`,
          );
        } else {
          setMessage({
            type: 'info',
            text: `已抓取当前教务页面内容（${result.tableCount || 0} 个表格，${extractedText.length} 字${
              extractedImg ? ' + 页面截图' : ''
            }）。如果当前页还没切到课表请重新打开再提取；如果已经是课表页但版式特殊，直接点下方「AI 智能分析」即可精准识别！`,
          });
        }
      } catch (err) {
        setMessage({
          type: 'error',
          text: err instanceof Error ? err.message : '打开内置教务页面失败',
        });
      } finally {
        setPortalBusy(false);
      }
    },
    [portalUrl, portalSupported, settings, applyParseResult],
  );

  const processQrText = useCallback(
    async (rawQr: string) => {
      setQrBusy(true);
      setQrOutcome(null);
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
        } else {
          setDrafts([]);
          setDetectedPeriods([]);
          setDetectedSemester(undefined);
          setMessage(null);
        }
      } catch (err) {
        setQrOutcome({
          kind: 'unsupported',
          title: '二维码内容解析失败',
          message: err instanceof Error ? err.message : '请换一张更清晰的二维码图片重试。',
          rawText: rawQr,
        });
      } finally {
        setQrBusy(false);
      }
    },
    [settings, applyParseResult],
  );

  const handleQrImageSelected = useCallback(
    async (file: File) => {
      stopCamera();
      setQrBusy(true);
      setCameraError(null);
      setQrOutcome(null);
      setDrafts([]);
      setDetectedPeriods([]);
      setDetectedSemester(undefined);
      setMessage(null);

      try {
        const decoded = await decodeQrFromImageFile(file);
        if (!decoded) {
          setQrOutcome({
            kind: 'unsupported',
            title: '未在图片中识别到二维码',
            message:
              '请确认图片中包含完整清晰的二维码；如果你上传的是整周课表截图，直接点下方按钮切换「截图 / PDF 导课」即可。',
            rawText: '',
          });
          return;
        }
        await processQrText(decoded);
      } finally {
        setQrBusy(false);
      }
    },
    [stopCamera, processQrText],
  );

  const handleFileSelected = useCallback(
    async (file: File) => {
      setBusy(true);
      setFileName(file.name);
      setImageDataUrl(null);
      setRawHtml(null);
      setDrafts([]);
      setDetectedPeriods([]);
      setDetectedSemester(undefined);
      setQrOutcome(null);
      setMessage({ type: 'info', text: `正在读取并解析 ${file.name}...` });

      try {
        // Smart pre-check: if the user uploaded a QR screenshot inside the regular screenshot/file tab,
        // auto-detect Perfect Campus or GTS timetable QR instantly (<15ms) before falling back to AI vision!
        if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp)$/i.test(file.name)) {
          const qrText = await decodeQrFromImageFile(file);
          if (qrText) {
            const outcome = await classifyAndParseQrPayload(qrText, settings);
            if (outcome.kind === 'courses') {
              playSoftSwitchTick();
              setQrOutcome(outcome);
              applyParseResult(
                outcome.courses,
                outcome.detectedPeriods,
                outcome.sourceLabel,
                undefined,
                outcome.semesterInfo,
              );
              return;
            }
            if (outcome.kind === 'auth_gated') {
              setMode('qr');
              setQrOutcome(outcome);
              setMessage(null);
              return;
            }
          }
        }

        const doc = await extractDocumentContent(file);

        if (doc.kind === 'image' && doc.imageDataUrl) {
          setImageDataUrl(doc.imageDataUrl);
          setRawText(doc.text || '');
          setMessage({
            type: 'info',
            text: doc.isScannedPdf
              ? `检测到扫描版 PDF（${doc.pageCount || 1} 页），已自动转成清晰图片，点击「AI 智能分析」即可识图提取课表与上下课时间。`
              : '已载入课表截图，点击「AI 智能分析」即可自动识别课程与该校上下课时间。',
          });
          return;
        }

        setRawText(doc.text);
        setRawHtml(doc.html || null);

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
            text: `已成功提取 ${doc.formatLabel} 的文本（共 ${doc.text.length} 字）。因为该校版式特殊，建议直接点下方「AI 智能分析」自动提取课程与动态时间！`,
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
    },
    [settings, applyParseResult],
  );

  // Support Ctrl+V pasting a QR screenshot or timetable screenshot directly when modal is open
  useEffect(() => {
    if (!open || mode === 'share' || mode === 'portal') return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            if (mode === 'qr') {
              void handleQrImageSelected(file);
            } else {
              void handleFileSelected(file);
            }
          }
          return;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, mode, handleQrImageSelected, handleFileSelected]);

  const startCameraScan = async () => {
    setCameraError(null);
    setQrOutcome(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('当前浏览器/环境不支持直接调用摄像头，请点左侧「选择二维码图片」从相册或拍照识别。');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      requestAnimationFrame(() => {
        const video = videoRef.current;
        if (!video || !streamRef.current) return;
        video.srcObject = stream;
        video.play().catch(() => {});

        const tick = (ts: number) => {
          if (!streamRef.current || !videoRef.current) return;
          if (
            ts - lastScanTsRef.current >= 160 &&
            video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
            video.videoWidth > 0 &&
            video.videoHeight > 0
          ) {
            lastScanTsRef.current = ts;
            if (!scanCanvasRef.current) {
              scanCanvasRef.current = document.createElement('canvas');
            }
            const canvas = scanCanvasRef.current;
            const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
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
              const decoded = decodeQrFromRgba(imgData.data, w, h);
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
    } catch {
      stopCamera();
      setCameraError(
        '未能获取摄像头权限（或设备无可用镜头）。可直接点左侧「选择二维码图片」从相册导入，手机端也可直接拍照。',
      );
    }
  };

  const jumpToScreenshotOrPdfImport = (triggerPicker?: 'image' | 'file') => {
    playSoftSwitchTick();
    stopCamera();
    setQrOutcome(null);
    setMode('file');
    setMessage({
      type: 'info',
      text: '已切换至「截图 / PDF 导课」：上传整周课表截图（推荐）或教务导出的 PDF / Excel / Word，即可自动识别课程与上下课时间。',
    });
    if (triggerPicker === 'image') {
      imageInputRef.current?.click();
    } else if (triggerPicker === 'file') {
      fileInputRef.current?.click();
    }
  };

  if (!open) return null;

  const handleLocalParse = () => {
    const src = rawHtml || rawText;
    if (!src.trim()) {
      setMessage({ type: 'error', text: '请先上传课表文件或粘贴课表文本' });
      return;
    }
    const result = autoParseTimetable(src, fileName, settings);
    applyParseResult(result.courses, result.detectedPeriods, result.detectedFormat, result.warnings[0]);
  };

  const handleAiParse = async () => {
    if (!hasAiApiKey(aiConfig)) {
      setMessage({
        type: 'error',
        text: '尚未配置 AI API 密钥。点击右侧按钮填好密钥后即可支持 PDF / Excel / Word / 截图智能解析。',
      });
      return;
    }
    if (!rawText.trim() && !imageDataUrl) {
      setMessage({ type: 'error', text: '请先上传课表文档/截图，或粘贴课表文字' });
      return;
    }
    setBusy(true);
    setMessage({ type: 'info', text: `正在调用 ${aiConfig.model} 自动分析课表与上下课时间...` });
    try {
      const res = await parseTimetableWithAi(aiConfig, {
        text: rawText.slice(0, 24000),
        imageDataUrl: imageDataUrl || undefined,
      });

      let finalCourses = res.courses;
      let supplementedCount = 0;
      if (rawText.trim()) {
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

      const formatSuffix =
        supplementedCount > 0 ? ` · 自动补全 ${supplementedCount} 门同格换课` : '';
      applyParseResult(
        finalCourses,
        res.detectedPeriods,
        (imageDataUrl ? `AI 识图 (${aiConfig.model})` : `AI 智能分析 (${aiConfig.model})`) + formatSuffix,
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
    setDrafts([]);
    setDetectedPeriods([]);
    setDetectedSemester(undefined);
    setRawText('');
    setRawHtml(null);
    setImageDataUrl(null);
    setQrOutcome(null);
    setQrInputText('');
    setPortalLastMeta(null);
    setMessage(null);
    onClose();
  };

  const switchTab = (nextMode: ImportTimetableMode) => {
    if (nextMode === mode) return;
    playSoftSwitchTick();
    setMode(nextMode);
  };

  const canOpenQrUrlInPortal =
    portalSupported &&
    qrOutcome?.kind === 'auth_gated' &&
    /^https?:\/\//i.test(qrOutcome.rawText) &&
    qrOutcome.platform !== '完美校园' &&
    qrOutcome.platform !== 'WakeUp 课程表';

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {mode === 'portal' ? (
              <Globe size={19} color="var(--primary)" />
            ) : mode === 'qr' ? (
              <QrCode size={19} color="var(--primary)" />
            ) : mode === 'share' ? (
              <Share2 size={19} color="var(--primary)" />
            ) : (
              <Upload size={19} color="var(--primary)" />
            )}
            {mode === 'portal'
              ? '教务系统跳转登录导课'
              : mode === 'qr'
                ? '二维码导入课表'
                : mode === 'share'
                  ? '分享当前课表二维码'
                  : '导入并自动分析动态课表'}
          </h3>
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
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void handleFileSelected(f);
          }}
        />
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
          {/* Segmented Mode Tabs (4 cols on desktop, clean 2x2 grid on narrow mobile) */}
          <div className="import-mode-tabs import-mode-tabs-4" role="tablist" aria-label="课表导入方式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'file'}
              className={`import-mode-tab ${mode === 'file' ? 'active' : ''}`}
              onClick={() => switchTab('file')}
            >
              <Upload size={13} />
              <span>截图 / PDF</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'portal'}
              className={`import-mode-tab ${mode === 'portal' ? 'active' : ''}`}
              onClick={() => switchTab('portal')}
            >
              <Globe size={13} />
              <span>教务登录</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'qr'}
              className={`import-mode-tab ${mode === 'qr' ? 'active' : ''}`}
              onClick={() => switchTab('qr')}
            >
              <QrCode size={13} />
              <span>二维码导入</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'share'}
              className={`import-mode-tab ${mode === 'share' ? 'active' : ''}`}
              onClick={() => switchTab('share')}
            >
              <Share2 size={13} />
              <span>分享二维码</span>
            </button>
          </div>

          {/* ======================== TAB 1: FILE / SCREENSHOT IMPORT ======================== */}
          {mode === 'file' && (
            <>
              <div className="info-banner">
                现已支持 <strong>PDF (.pdf)</strong>、<strong>Excel (.xlsx/.xls)</strong>、
                <strong>Word (.docx)</strong>、<strong>.ics</strong>、<strong>教务网页 (.html)</strong>、
                <strong>CSV / JSON</strong>、<strong>课表截图</strong>与<strong>粘贴文字</strong>。自动识别学校作息时间（如{' '}
                <code>08:30-10:30</code> 或 <code>08:00-09:40</code>）并动态调整课表网格。
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="chip-btn active"
                  style={{ height: 34 }}
                  onClick={() => fileInputRef.current?.click()}
                  disabled={busy}
                >
                  <FileText size={14} />
                  上传 PDF / Excel / Word / ICS / HTML / CSV
                </button>

                <button
                  type="button"
                  className="chip-btn"
                  style={{ height: 34 }}
                  onClick={() => imageInputRef.current?.click()}
                  disabled={busy}
                >
                  <ImageIcon size={14} />
                  上传课表截图 (AI 识图)
                </button>

                <button
                  type="button"
                  className="chip-btn"
                  style={{ height: 34 }}
                  onClick={downloadCsvTemplate}
                >
                  <Download size={14} />
                  CSV 模板
                </button>

                <button
                  type="button"
                  className="chip-btn"
                  style={{ height: 34 }}
                  onClick={() => {
                    setImageDataUrl(null);
                    setRawHtml(null);
                    setFileName(null);
                    setQrOutcome(null);
                    setRawText(SAMPLE_TIMETABLE_TEXT);
                    const res = autoParseTimetable(SAMPLE_TIMETABLE_TEXT, null, settings);
                    applyParseResult(res.courses, res.detectedPeriods, res.detectedFormat);
                  }}
                >
                  <FileSpreadsheet size={13} />
                  测试 08:30-10:30 示例
                </button>
              </div>

              {imageDataUrl && (
                <div className="import-image-preview">
                  <img src={imageDataUrl} alt="课表图片预览" />
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    onClick={() => setImageDataUrl(null)}
                    aria-label="移除图片"
                  >
                    <X size={15} />
                  </button>
                </div>
              )}

              <textarea
                className="detail-notes-input"
                rows={4}
                placeholder={`上传 PDF / Excel / Word 会自动提取文本到这里，也可以直接粘贴教务课表文字（或 Ctrl+V 粘贴课表截图）：\n周一 08:30-10:30 高等数学 1-16周 教1-203 张老师\n周二 10:45-12:45 Java Web 1-16周 机房B302 林老师`}
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setRawHtml(null);
                }}
              />

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn-tonal" onClick={handleLocalParse} disabled={busy}>
                  自动分析（本地免费）
                </button>
                <button type="button" className="btn-primary" onClick={handleAiParse} disabled={busy}>
                  <Sparkles size={14} />
                  {busy ? '分析中...' : `AI 智能分析${hasAiApiKey(aiConfig) ? ` (${aiConfig.model})` : ''}`}
                </button>
                {!hasAiApiKey(aiConfig) && (
                  <button type="button" className="btn-text" onClick={onOpenAiSettings}>
                    去配置 AI 密钥与模型 →
                  </button>
                )}
              </div>
            </>
          )}

          {/* ======================== TAB 2: EMBEDDED CAMPUS PORTAL LOGIN ======================== */}
          {mode === 'portal' && (
            <>
              <div className="info-banner">
                在软件内置浏览器中打开学校教务系统（支持<strong>正方 / 新正方 / 强智 / 青果 / URP / WebVPN</strong>），由你本人完成登录后点开<strong>「个人课表」</strong>，再点界面上的<strong>「提取当前页课表」</strong>即可自动导入。
              </div>

              <div className="portal-login-card">
                <div className="portal-url-row">
                  <input
                    type="url"
                    className="modal-input"
                    placeholder="输入本校教务系统或统一身份认证网址，如 https://jwxt.xxx.edu.cn"
                    value={portalUrl}
                    onChange={(e) => setPortalUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && portalUrl.trim()) {
                        e.preventDefault();
                        void handleLaunchPortal();
                      }
                    }}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>

                <div className="portal-action-row">
                  {portalSupported ? (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!portalUrl.trim() || portalBusy}
                      onClick={() => void handleLaunchPortal()}
                    >
                      <LogIn size={14} />
                      {portalBusy ? '等待页面提取中...' : '打开教务页面登录并提取'}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={!portalUrl.trim()}
                        onClick={() => void handleLaunchPortal()}
                      >
                        <ExternalLink size={14} />
                        新窗口打开教务网址
                      </button>
                      <button
                        type="button"
                        className="btn-tonal"
                        onClick={() => jumpToScreenshotOrPdfImport()}
                      >
                        去截图 / PDF 导课
                      </button>
                    </>
                  )}
                  <span className="portal-runtime-pill">
                    <ShieldCheck size={13} />
                    {portalRuntime === 'android'
                      ? 'Android 内嵌浏览器已就绪'
                      : portalRuntime === 'electron'
                        ? 'Windows 内嵌浏览器已就绪'
                        : '内嵌提取需使用 APK / EXE'}
                  </span>
                </div>

                {!portalSupported && (
                  <div className="portal-web-note">
                    网页版受浏览器同源安全策略限制，无法直接读取第三方教务网站内容。你可以：① 下载安装 <strong>Android APK</strong> 或 <strong>Windows 客户端</strong>体验内嵌一键登录抓课；② 或点上方按钮打开教务页后，按 <code>Ctrl+S</code> 保存网页 / 截取整周课表图回「截图 / PDF」页导入。
                  </div>
                )}

                <div className="portal-steps-strip">
                  <span>1. 输入学校教务网址</span>
                  <span className="portal-step-arrow">→</span>
                  <span>2. 自行登录并进入课表页</span>
                  <span className="portal-step-arrow">→</span>
                  <span>3. 点「提取当前页课表」</span>
                </div>

                <p className="portal-privacy-note">
                  <Lock size={12} />
                  <span>
                    账号、密码与验证码仅在学校官网内置页本地提交，本软件不记录、不上传任何教务凭据。
                  </span>
                </p>
              </div>

              {recentPortals.length > 0 && (
                <div className="portal-recent-section">
                  <div className="detail-label" style={{ gap: 5 }}>
                    <History size={13} />
                    <span>最近使用的教务入口</span>
                  </div>
                  <div className="portal-recent-chips">
                    {recentPortals.map((entry) => (
                      <div key={entry.url} className="portal-recent-chip">
                        <button
                          type="button"
                          className="portal-recent-chip-main"
                          onClick={() => setPortalUrl(entry.url)}
                          title={entry.url}
                        >
                          <Globe size={12} />
                          <span>{entry.label}</span>
                        </button>
                        <button
                          type="button"
                          className="portal-recent-chip-del"
                          aria-label={`移除 ${entry.label}`}
                          onClick={() => setRecentPortals(removeRecentPortalEntry(entry.url))}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* If portal extracted page data/screenshot but local table parser didn't match, offer 1-click AI parse right here */}
              {portalLastMeta && drafts.length === 0 && (rawText.trim() || imageDataUrl) && (
                <div className="portal-ai-fallback">
                  <div className="portal-ai-fallback-head">
                    <strong>
                      已捕获「{portalLastMeta.title}」（{portalLastMeta.frameCount} 个页面帧 /{' '}
                      {portalLastMeta.tableCount} 个表格）
                    </strong>
                    <span>本地规则未直接命中该校版式，可用 AI 一键识别已捕获的页面与截图：</span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={handleAiParse}
                      disabled={busy}
                    >
                      <Sparkles size={14} />
                      {busy
                        ? 'AI 识别中...'
                        : `AI 智能分析捕获结果${hasAiApiKey(aiConfig) ? ` (${aiConfig.model})` : ''}`}
                    </button>
                    {!hasAiApiKey(aiConfig) && (
                      <button type="button" className="btn-text" onClick={onOpenAiSettings}>
                        去配置 AI 密钥 →
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-tonal"
                      onClick={() => void handleLaunchPortal(portalLastMeta.url)}
                      disabled={portalBusy}
                    >
                      重新打开教务页
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ======================== TAB 3: QR CODE IMPORT ======================== */}
          {mode === 'qr' && (
            <>
              <div className="info-banner">
                支持离线识别<strong>日程清单分享二维码</strong>、<strong>JSON / ICS / 文本课表二维码</strong>；如识别到<strong>完美校园、学习通、教务内网</strong>等需登录态的二维码，会自动识别并引导一键切换至「截图 / PDF 导课」或「教务登录」。
              </div>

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
                  if (file) void handleQrImageSelected(file);
                }}
              >
                <div className="qr-dropzone-icon">
                  <QrCode size={26} />
                </div>
                <div className="qr-dropzone-text">
                  <strong>{qrBusy ? '正在识别二维码...' : '上传、拖入或 Ctrl+V 粘贴二维码图片'}</strong>
                  <span>支持手机相册截图、微信保存的课表二维码图片，全程本地离线识别</span>
                </div>
                <div className="qr-dropzone-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => qrImageInputRef.current?.click()}
                    disabled={qrBusy}
                  >
                    <ImageIcon size={14} />
                    选择二维码图片
                  </button>
                  <button
                    type="button"
                    className="btn-tonal"
                    onClick={() => (cameraActive ? stopCamera() : void startCameraScan())}
                    disabled={qrBusy}
                  >
                    {cameraActive ? <CameraOff size={14} /> : <Camera size={14} />}
                    {cameraActive ? '停止扫码' : '摄像头扫码'}
                  </button>
                </div>
              </div>

              {cameraActive && (
                <div className="qr-camera-box">
                  <video ref={videoRef} className="qr-camera-video" playsInline muted />
                  <div className="qr-camera-frame" aria-hidden="true" />
                  <span className="qr-camera-hint">请将课表二维码对准取景框，识别成功后自动停止</span>
                </div>
              )}

              {cameraError && <div className="info-banner error">{cameraError}</div>}

              <div className="qr-code-paste-row">
                <input
                  type="text"
                  className="modal-input"
                  placeholder="也可以直接粘贴日程清单分享口令（GTS1:...）或二维码文本"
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
                  disabled={!qrInputText.trim() || qrBusy}
                  onClick={() => void processQrText(qrInputText)}
                >
                  解析内容
                </button>
              </div>

              {/* Auth-Gated QR Notice Card (Perfect Campus / Xuexitong / Campus Portal) */}
              {qrOutcome?.kind === 'auth_gated' && (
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

                  {qrOutcome.rawText && (
                    <div className="qr-raw-preview" title={qrOutcome.rawText}>
                      <span>解码链接：</span>
                      <code>{qrOutcome.rawText}</code>
                    </div>
                  )}

                  <div className="qr-auth-actions">
                    {canOpenQrUrlInPortal && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => {
                          const target = qrOutcome.rawText;
                          setQrOutcome(null);
                          setMode('portal');
                          void handleLaunchPortal(target);
                        }}
                      >
                        <LogIn size={14} />
                        <span>内置页面登录提取</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={canOpenQrUrlInPortal ? 'btn-tonal' : 'btn-primary'}
                      onClick={() => jumpToScreenshotOrPdfImport()}
                    >
                      <span>一键跳转「截图 / PDF 导课」</span>
                      <ArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn-tonal"
                      onClick={() => jumpToScreenshotOrPdfImport('image')}
                    >
                      <ImageIcon size={14} />
                      直接选课表截图
                    </button>
                    <button
                      type="button"
                      className="btn-tonal"
                      onClick={() => jumpToScreenshotOrPdfImport('file')}
                    >
                      <FileText size={14} />
                      选 PDF / Excel
                    </button>
                  </div>
                </div>
              )}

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
                  <strong>当前课表为空，暂无可分享课程</strong>
                  <p>先导入或添加课程后，就可以在这里生成离线课表二维码发给同班同学，或在新设备扫码一键同步。</p>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button type="button" className="btn-primary" onClick={() => switchTab('portal')}>
                      <Globe size={14} />
                      教务登录导课
                    </button>
                    <button type="button" className="btn-tonal" onClick={() => switchTab('qr')}>
                      <QrCode size={14} />
                      扫码导入
                    </button>
                    <button type="button" className="btn-tonal" onClick={() => switchTab('file')}>
                      <Upload size={14} />
                      截图 / PDF
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="info-banner">
                    已将当前课表（<strong>{courses.length} 门课</strong> +{' '}
                    <strong>{settings.periods.length} 节作息时间</strong>）离线压缩打包。同学或你自己的其他设备打开本应用「二维码导入」即可秒级还原，无需登录或联网。
                  </div>

                  {shareBusy ? (
                    <div className="qr-share-loading">正在生成高清课表二维码...</div>
                  ) : shareQr ? (
                    <div className="qr-share-card">
                      {shareQr.qrDataUrl ? (
                        <div className="qr-share-img-frame">
                          <img src={shareQr.qrDataUrl} alt="当前课表离线分享二维码" />
                        </div>
                      ) : (
                        <div className="info-banner error" style={{ width: '100%' }}>
                          当前课表课程数量较多（压缩后 {shareQr.charLength} 字符），超出单张二维码舒适扫码容量，请直接复制下方分享口令发送给对方粘贴导入。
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
              className={`info-banner ${
                message.type === 'error' ? 'error' : message.type === 'success' ? 'success' : ''
              }`}
            >
              {message.text}
            </div>
          )}

          {mode !== 'share' && detectedSemester && (
            <div className="detected-periods-box">
              <div className="detail-label" style={{ justifyContent: 'space-between' }}>
                <span>
                  检测到分享方学期设置：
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
                  同步开学周设置
                </label>
              </div>
            </div>
          )}

          {mode !== 'share' && detectedPeriods.length > 0 && (
            <div className="detected-periods-box">
              <div className="detail-label" style={{ justifyContent: 'space-between' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Clock size={13} color="var(--primary)" />
                  已自动检测到的作息时间表（{detectedPeriods.length} 节）
                </span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 500 }}>
                  <input
                    type="checkbox"
                    checked={applyDetectedPeriods}
                    onChange={(e) => setApplyDetectedPeriods(e.target.checked)}
                  />
                  同步更新课表时间轴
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
              <div className="detail-label" style={{ justifyContent: 'space-between' }}>
                <span>
                  课程预览（{drafts.length} 门
                  {detectedFormat ? ` · ${detectedFormat}` : ''}）
                </span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 400 }}>
                  <input
                    type="checkbox"
                    checked={replaceAll}
                    onChange={(e) => setReplaceAll(e.target.checked)}
                  />
                  替换现有课表
                </label>
              </div>
              <div className="import-preview-list">
                {drafts.map((c, idx) => (
                  <div key={`${c.name}-${idx}`} className="import-preview-row">
                    <div className="import-preview-main">
                      <span className="import-preview-name">{c.name}</span>
                      <span className="import-preview-meta">
                        {WEEKDAY_NAMES_MON[(c.dayOfWeek - 1) % 7]}{' '}
                        {c.startTime && c.endTime
                          ? `${c.startTime}-${c.endTime}`
                          : c.startPeriod === c.endPeriod
                            ? `第${c.startPeriod}节`
                            : `第${c.startPeriod}-${c.endPeriod}节`}{' '}
                        · {c.startWeek}-{c.endWeek}周
                        {c.weekType === 'odd' ? '(单)' : c.weekType === 'even' ? '(双)' : ''}
                        {c.location ? ` · ${c.location}` : ''}
                        {c.teacher ? ` · ${c.teacher}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== idx))}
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

        <div className="modal-footer">
          <button type="button" className="btn-text" onClick={onClose}>
            {mode === 'share' ? '关闭' : '取消'}
          </button>
          {mode !== 'share' && (
            <button
              type="button"
              className="btn-primary"
              disabled={drafts.length === 0 || busy || qrBusy || portalBusy}
              onClick={confirmImport}
            >
              确认导入 {drafts.length > 0 ? `(${drafts.length} 门)` : ''}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
