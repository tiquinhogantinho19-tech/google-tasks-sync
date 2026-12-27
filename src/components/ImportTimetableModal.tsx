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
  parsePortalTimetable,
  type ParsedCourseDraft,
} from '../utils/timetableParser';
import { formatCourseWeeksLabel } from '../utils/timetable';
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
  const [portalRuntime] = useState(getPortalRuntimeMode);
  const portalSupported = portalRuntime !== 'web';
  const [recentPortals, setRecentPortals] = useState<SavedPortalEntry[]>(() =>
    loadRecentPortalEntries(),
  );
  const [portalUrl, setPortalUrl] = useState(recentPortals[0]?.url || '');
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalFallback, setPortalFallback] = useState(false);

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

  const feedbackRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const qrImageInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequest = useRef(0);
  const scanRafRef = useRef<number | null>(null);
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScanTsRef = useRef<number>(0);

  useEffect(() => {
    if (mode === 'portal' || message?.type === 'success') {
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
    if (mode !== 'qr') {
      stopCamera();
    }
  }, [mode, stopCamera]);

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
      setApplyDetectedPeriods(periods.length > 0 && !courses.some(c => c.endPeriod > periods.length));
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
    [courses],
  );

  function clearPreview() {
    setDrafts([]);
    setDetectedPeriods([]);
    setDetectedSemester(undefined);
    setDetectedFormat(null);
    setMessage(null);
  }

  function clearSource() {
    clearPreview();
    setPortalFallback(false);
    setRawHtml(null);
    setRawText('');
    setImageDataUrl(null);
    setFileName(null);
    setQrOutcome(null);
  }

  async function handleLaunchPortal(overrideUrl?: string) {
    if (portalBusy || busy || qrBusy) return;
    const normalized = normalizePortalInputUrl(overrideUrl ?? portalUrl);
    if (!normalized) {
      setMessage({ type: 'error', text: '请输入有效的教务网址，请勿在网址中填写账号或密码。' });
      return;
    }

    clearSource();
    setPortalUrl(normalized);
    setReplaceAll(courses.length === 0);
    setRecentPortals(saveRecentPortalEntry(normalized));
    if (!portalSupported) {
      // With noopener a successful open can also return null.
      window.open(normalized, '_blank', 'noopener,noreferrer');
      setMessage({ type: 'info', text: '若未打开新页面，请允许浏览器弹窗，或自行在浏览器中访问教务网址。' });
      return;
    }

    setPortalBusy(true);
    try {
      const result = await launchCampusPortalAndExtract(normalized);
      if (!result.ok) {
        setMessage(result.cancelled
          ? { type: 'info', text: '已关闭教务页面。' }
          : { type: 'error', text: result.error || '提取失败，请重试。' });
        return;
      }
      const html = (result.html || '').trim();
      const text = (result.text || '').trim();
      const parsed = parsePortalTimetable(html, text);
      if (parsed.courses.length) {
        playSoftSwitchTick();
        applyParseResult(parsed.courses, parsed.detectedPeriods, '教务课表');
      } else {
        // Only keep reviewable content for manual fallback, never a redirected login URL.
        setRawText(text);
        setImageDataUrl(result.imageDataUrl || null);
        setPortalFallback(true);
      }
    } catch {
      setMessage({ type: 'error', text: '无法读取教务页面，请重试或改用文件导入。' });
    } finally {
      setPortalBusy(false);
    }
  }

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
      setPortalFallback(false);
      setFileName(file.name);
      setRawText('');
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
            text: result.warnings[0] || '未识别到课程，请检查文件内容或改用整周截图。',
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
    [courses.length, settings, applyParseResult],
  );

  // Support Ctrl+V pasting a QR screenshot or timetable screenshot directly when modal is open
  useEffect(() => {
    if (busy || qrBusy || mode === 'share' || mode === 'portal') return;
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
  }, [busy, qrBusy, mode, handleQrImageSelected, handleFileSelected]);

  const startCameraScan = async () => {
    setCameraError(null);
    setQrOutcome(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('当前浏览器/环境不支持直接调用摄像头，请点左侧「选择二维码图片」从相册或拍照识别。');
      return;
    }

    try {
      const request = ++cameraRequest.current;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (request !== cameraRequest.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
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
    clearSource();
    setMode('file');
    setMessage({
      type: 'info',
      text: '请选择保存的教务网页、PDF 或整周截图。截图识别需要支持识图的 AI 模型。',
    });
    if (triggerPicker === 'image') {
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
      if (rawText.trim() && !portalFallback) {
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
    onClose();
  };

  const switchTab = (nextMode: ImportTimetableMode) => {
    if (nextMode === mode || portalBusy || qrBusy || busy) return;
    if (portalFallback || mode === 'portal' || nextMode === 'portal') clearSource();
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
    <div className="modal-backdrop timetable-import-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card timetable-import" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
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
              ? '教务登录导课'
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
              disabled={portalBusy || busy || qrBusy}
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
              disabled={portalBusy || busy || qrBusy}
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
              disabled={portalBusy || busy || qrBusy}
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
              disabled={portalBusy || busy || qrBusy}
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
                  上传课表文件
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
                    setPortalFallback(false);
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
                disabled={busy}
                className="detail-notes-input"
                rows={4}
                placeholder={`上传 PDF / Excel / Word 会自动提取文本到这里，也可以直接粘贴教务课表文字（或 Ctrl+V 粘贴课表截图）：\n周一 08:30-10:30 高等数学 1-16周 教1-203 张老师\n周二 10:45-12:45 Java Web 1-16周 机房B302 林老师`}
                value={rawText}
                onChange={(e) => {
                  clearPreview();
                  setRawText(e.target.value);
                  setRawHtml(null);
                  setFileName(null);
                  setPortalFallback(false);
                }}
              />

              {(imageDataUrl || rawText.trim()) && (
                <div className="portal-privacy-note">
                  <Lock size={13} />
                  AI 分析会将上方文字和图片发送至所选模型。请先移除个人信息，本地分析无需上传。
                </div>
              )}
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
              <div className="portal-login-card">
                <label className="detail-label" htmlFor="portal-url">
                  学校教务系统或统一登录网址
                </label>
                <input
                  id="portal-url"
                  type="url"
                  className="field-control"
                  placeholder="例如 jw.example.edu"
                  value={portalUrl}
                  disabled={portalBusy}
                  onChange={(e) => {
                    setPortalUrl(e.target.value);
                    clearSource();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && portalUrl.trim()) {
                      e.preventDefault();
                      void handleLaunchPortal();
                    }
                  }}
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <p className="portal-instructions">
                  {portalSupported
                    ? '请自行登录并打开整周课表，点击「提取当前页课表」。核对课程后再确认导入。'
                    : '网页版无法直接读取其他网站。请在新页面登录，保存完整课表网页、PDF 或整周截图，再回到这里导入。'}
                </p>
                <div className="portal-action-row">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!portalUrl.trim() || portalBusy}
                    onClick={() => void handleLaunchPortal()}
                  >
                    {portalSupported ? <LogIn size={16} /> : <ExternalLink size={16} />}
                    {portalBusy ? '等待提取…' : portalSupported ? '打开内嵌教务页' : '新窗口打开教务页'}
                  </button>
                  {!portalSupported && (
                    <button type="button" className="btn-tonal" onClick={() => jumpToScreenshotOrPdfImport()}>
                      导入网页或截图
                    </button>
                  )}
                </div>
                <p className="portal-privacy-note">
                  <Lock size={13} />
                  <span>
                    {/^http:\/\//i.test(portalUrl.trim())
                      ? '此网址使用未加密的 HTTP，请尽量改用学校提供的 HTTPS 地址。'
                      : '登录前请核对学校域名。最近入口仅在本机保留站点地址。'}
                  </span>
                </p>
              </div>

              {portalFallback && (
                <div className="portal-ai-fallback" ref={feedbackRef} role="status">
                  <strong>未识别到完整课表</strong>
                  <span>
                    {portalRuntime === 'android'
                      ? '部分跨域嵌入的课表无法读取。请改用整周截图或 PDF，也可以切换电脑版后重新提取。'
                      : '请确认已打开个人课表并加载完毕，也可以改用截图或 PDF。'}
                  </span>
                  {(rawText.trim() || imageDataUrl) && (
                    <button type="button" className="btn-tonal" onClick={() => setMode('file')}>
                      检查提取内容后再分析
                    </button>
                  )}
                </div>
              )}

              {recentPortals.length > 0 && !drafts.length && !portalFallback && (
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
                          disabled={portalBusy}
                          onClick={() => {
                            clearSource();
                            setPortalUrl(entry.url);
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
                            if (normalizePortalInputUrl(portalUrl)?.startsWith(entry.url)) {
                              setPortalUrl('');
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
              role="status"
              ref={feedbackRef}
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
