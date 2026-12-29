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
  FileSpreadsheet,
  FileText,
  Globe,
  History,
  Image as ImageIcon,
  Lock,
  LogIn,
  QrCode,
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
import { extractDocumentContent } from '../utils/documentExtractor';
import { hasAiApiKey } from '../services/aiConfigStore';
import {
  classifyAndParseQrPayload,
  decodeQrFromImageFile,
  generateTimetableQr,
  loadQrRgbaDecoder,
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
import { ImportActions, ImportSources } from './ImportControls';
import { SchoolPortalPicker, type PortalLaunch } from './SchoolPortalPicker';

type ImportTimetableMode = 'file' | 'portal' | 'qr' | 'share';

interface ImportTimetableModalProps {
  suspended?: boolean;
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
  suspended = false,
  courses,
  settings,
  aiConfig,
  onClose,
  onImport,
  onOpenAiSettings,
}: ImportTimetableModalProps) {
  const [mode, setMode] = useState<ImportTimetableMode>('portal');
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
  const [portalInput, setPortalInput] = useState(recentPortals[0]?.url || '');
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
            ? `，含 ${periods.length} 节作息时间`
            : '';
        setMessage({
          type: 'success',
          text: `识别到 ${parsedCourses.length} 门课${periodNote}，请核对。`,
        });
      } else {
        setMessage({
          type: 'error',
          text: warning || '未识别到课程，请检查内容或用 AI 识别。',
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

  async function handleLaunchPortal(url: string, kind: PortalLaunch = 'manual') {
    if (portalBusy || busy || qrBusy) return;
    const normalized = normalizePortalInputUrl(url);
    if (!normalized) {
      setMessage({ type: 'error', text: '请输入有效的教务网址，请勿在网址中填写账号或密码。' });
      return;
    }

    clearSource();
    if (kind === 'manual') setPortalInput(normalized);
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
              '请使用完整清晰的二维码。课表截图请从「文件」导入。',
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
              ? `扫描版 PDF（${doc.pageCount || 1} 页）已转为图片，请用 AI 识别。`
              : '已载入截图，请用 AI 识别。',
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
    if (suspended || busy || qrBusy || mode === 'share' || mode === 'portal') return;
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
  }, [suspended, busy, qrBusy, mode, handleQrImageSelected, handleFileSelected]);

  const startCameraScan = async () => {
    setCameraError(null);
    setQrOutcome(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('无法调用摄像头，请选择二维码图片。');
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
    } catch {
      stopCamera();
      setCameraError(
        '摄像头不可用，请选择二维码图片。',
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
        text: '请先配置 AI 密钥。',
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
      const { parseTimetableWithAi } = await import('../services/aiService');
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

  const hasText = Boolean((rawHtml || rawText).trim());
  const canOpenQrUrlInPortal =
    portalSupported &&
    qrOutcome?.kind === 'auth_gated' &&
    /^https?:\/\//i.test(qrOutcome.rawText) &&
    qrOutcome.platform !== '完美校园' &&
    qrOutcome.platform !== 'WakeUp 课程表';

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
          <div className="import-mode-tabs" role="tablist" aria-label="课表导入与分享">
            {([['portal', '教务登录'], ['file', '文件'], ['qr', '二维码'], ['share', '分享']] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                disabled={portalBusy || busy || qrBusy}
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
              <ImportSources
                busy={busy}
                onFile={() => fileInputRef.current?.click()}
                onImage={() => imageInputRef.current?.click()}
              />
              <details className="settings-section import-help">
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
                    载入示例
                  </button>
                </div>
              </details>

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
                rows={3}
                aria-label="课表文字"
                placeholder="或粘贴课表文字、截图"
                value={rawText}
                onChange={(e) => {
                  clearPreview();
                  setRawText(e.target.value);
                  setRawHtml(null);
                  setFileName(null);
                  setPortalFallback(false);
                }}
              />

              {(imageDataUrl || hasText) && (
                <ImportActions
                  busy={busy}
                  aiConfig={aiConfig}
                  hasText={hasText}
                  onLocal={handleLocalParse}
                  onAi={handleAiParse}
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
                    {portalRuntime === 'android'
                      ? '部分跨域嵌入的课表无法读取。请改用整周截图或 PDF，也可以切换电脑版后重新提取。'
                      : '请确认已打开个人课表并加载完毕，也可以改用截图或 PDF。'}
                  </span>
                  {(rawText.trim() || imageDataUrl) && (
                    <button type="button" className="btn-tonal" onClick={() => setMode('file')}>
                      检查提取内容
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
              <div className="info-banner">
                支持离线课表二维码。需要登录的链接请通过「教务登录」导入。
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
                  <strong>{qrBusy ? '正在识别二维码...' : '拖入或粘贴二维码'}</strong>
                </div>
                <div className="qr-dropzone-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => qrImageInputRef.current?.click()}
                    disabled={qrBusy}
                  >
                    <ImageIcon size={14} />
                    选择图片
                  </button>
                  <button
                    type="button"
                    className="btn-tonal"
                    onClick={() => (cameraActive ? stopCamera() : void startCameraScan())}
                    disabled={qrBusy}
                  >
                    {cameraActive ? <CameraOff size={14} /> : <Camera size={14} />}
                    {cameraActive ? '停止扫码' : '扫码'}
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
                  placeholder="粘贴口令或二维码文本"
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

        {mode !== 'share' && drafts.length > 0 && (
          <div className="modal-footer">
            <button type="button" className="btn-text" onClick={onClose}>取消</button>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || qrBusy || portalBusy}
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
