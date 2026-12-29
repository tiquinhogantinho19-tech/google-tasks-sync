import { useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CalendarCog,
  ChevronDown,
  Images,
  MapPin,
  ScanText,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  WEEKDAY_NAMES_MON,
  type AiConfig,
  type CourseItem,
  type TaskList,
  type TimetableSettings,
} from '../types';
import type { NewTaskInput } from '../hooks/useTasksApp';
import {
  extractDocumentContent,
  readFileAsDataUrl,
  renderPdfFileToImages,
} from '../utils/documentExtractor';
import type { StructuredTableSheet } from '../utils/tableStructure';
import {
  SAMPLE_SOFTWARE_COLLEGE_EXAMS,
  examsToTaskInputs,
  isStructuredExamWorkbook,
  parseExamsLocally,
  parseStructuredExamWorkbook,
  resolveExamDateFields,
  type ExamDraft,
} from '../utils/examParser';
import type { ExcelSheetData } from '../utils/documentExtractor';
import {
  detectImageQualityWarning,
  estimateDataUrlBytes,
  formatImageByteSize,
  measureImageDataUrl,
  type VisionImageItem,
} from '../utils/imageVision';
import { generateId } from '../utils/id';
import { ImportActions, ImportSources } from './ImportControls';
import { StructuredTablePreview } from './StructuredTablePreview';
import { hasAiApiKey, hasGlmOcrReady } from '../services/aiConfigStore';
import { normalizeToMondayYMD } from '../utils/timetable';
import { FirstWeekModal } from './FirstWeekModal';

interface ImportExamModalProps {
  open: boolean;
  lists: TaskList[];
  courses: CourseItem[];
  settings: TimetableSettings;
  aiConfig: AiConfig;
  onClose: () => void;
  onImportTasks: (
    tasks: NewTaskInput[],
    options: { createExamListIfMissing: boolean; targetListId: string },
  ) => void;
  onUpdateSettings: (next: TimetableSettings) => void;
  onOpenAiSettings: () => void;
}

export function ImportExamModal({
  open,
  lists,
  courses,
  settings,
  aiConfig,
  onClose,
  onImportTasks,
  onUpdateSettings,
  onOpenAiSettings,
}: ImportExamModalProps) {
  const [rawText, setRawText] = useState('');
  const [aiStructuredText, setAiStructuredText] = useState<string | null>(null);
  const [structuredTables, setStructuredTables] = useState<StructuredTableSheet[]>([]);
  const [tableSourceBadge, setTableSourceBadge] = useState('');
  const [sourcePdfFile, setSourcePdfFile] = useState<File | null>(null);
  const [showRawText, setShowRawText] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [excelSheets, setExcelSheets] = useState<ExcelSheetData[] | null>(null);
  const [images, setImages] = useState<VisionImageItem[]>([]);
  const [filterKeyword, setFilterKeyword] = useState('');
  const [onlyMatchMyCourses, setOnlyMatchMyCourses] = useState(false);
  const [exams, setExams] = useState<ExamDraft[]>([]);
  const [previewSearch, setPreviewSearch] = useState('');
  const [targetListId, setTargetListId] = useState<string>('__AUTO_EXAM_LIST__');
  const [starExams, setStarExams] = useState(true);
  const [addReviewBefore, setAddReviewBefore] = useState(true);
  const [busy, setBusy] = useState(false);
  const [firstWeekOpen, setFirstWeekOpen] = useState(false);
  const [message, setMessage] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(
    null,
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const rawImageInputRef = useRef<HTMLInputElement>(null);

  const filteredPreviewExams = useMemo(() => {
    const q = previewSearch.trim().toLowerCase();
    if (!q) return exams;
    return exams.filter((e) =>
      `${e.courseName} ${e.targetClass} ${e.location} ${e.notes} 第${e.weekNumber || ''}周`
        .toLowerCase()
        .includes(q),
    );
  }, [exams, previewSearch]);

  const selectedCount = useMemo(() => exams.filter((e) => e.selected).length, [exams]);

  if (!open) return null;

  const handleFilesSelected = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    setBusy(true);
    setExams([]);
    const allImages = fileList.every(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name),
    );
    if (allImages) {
      setSourcePdfFile(null);
      setStructuredTables([]);
      setTableSourceBadge('');
      setShowRawText(false);
      setMessage({ type: 'info', text: `正在无损载入 ${fileList.length} 张考试原图...` });
      try {
        const loaded: VisionImageItem[] = [];
        for (const f of fileList.slice(0, 6)) {
          const doc = await extractDocumentContent(f);
          if (doc.imageDataUrl) {
            loaded.push({
              id: generateId(),
              fileName: f.name,
              dataUrl: doc.imageDataUrl,
              width: doc.imageMeta?.width || 0,
              height: doc.imageMeta?.height || 0,
              byteSize: doc.imageMeta?.byteSize || f.size,
              mimeType: doc.imageMeta?.mimeType || f.type || 'image/png',
            });
          }
        }
        setImages((prev) => [...prev, ...loaded].slice(0, 6));
        const warn = loaded
          .map((item) => detectImageQualityWarning(item.width, item.height, item.byteSize))
          .find(Boolean);
        if (warn) {
          setMessage({ type: 'error', text: warn });
        } else {
          const first = loaded[0];
          const dimText =
            first && first.width > 0 && first.height > 0
              ? `（${first.width}×${first.height}${first.byteSize ? ` · ${formatImageByteSize(first.byteSize)}` : ''}）`
              : '';
          setMessage({
            type: 'info',
            text: `已无损载入 ${loaded.length} 张原图${loaded.length === 1 ? dimText : ''}（高清直传），请点「AI 识别」。`,
          });
        }
      } catch (err) {
        setMessage({
          type: 'error',
          text: `图片读取失败：${err instanceof Error ? err.message : '请检查图片格式'}`,
        });
      } finally {
        setBusy(false);
      }
      return;
    }

    const file = fileList[0];
    setImages([]);
    setExcelSheets(null);
    setAiStructuredText(null);
    setStructuredTables([]);
    setTableSourceBadge('');
    setSourcePdfFile(null);
    setShowRawText(false);
    setMessage({ type: 'info', text: `正在读取 ${file.name}...` });

    try {
      const doc = await extractDocumentContent(file);
      if (doc.isPdf && doc.sourceFile) {
        setSourcePdfFile(doc.sourceFile);
      }
      if (doc.kind === 'image' && (doc.imageDataUrls?.length || doc.imageDataUrl)) {
        const urls = doc.imageDataUrls?.length ? doc.imageDataUrls : [doc.imageDataUrl!];
        const pdfImgs: VisionImageItem[] = [];
        for (let i = 0; i < urls.length; i++) {
          const { width, height } = await measureImageDataUrl(urls[i]);
          pdfImgs.push({
            id: generateId(),
            fileName: urls.length > 1 ? `${file.name} 第${i + 1}页` : file.name,
            dataUrl: urls[i],
            width,
            height,
            byteSize: estimateDataUrlBytes(urls[i]),
            mimeType: 'image/png',
          });
        }
        setImages(pdfImgs);
        setRawText(doc.text || '');
        setMessage({
          type: 'info',
          text: doc.isScannedPdf
            ? `已将扫描版 PDF 转为 ${pdfImgs.length} 张高清无损原图，可点「GLM-OCR 精准还原」或「AI 识别」。`
            : '已载入无损原图，请用 AI 识别。',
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
      if (doc.excelSheets && isStructuredExamWorkbook(doc.excelSheets)) {
        setExcelSheets(doc.excelSheets);
        const structRes = parseStructuredExamWorkbook(doc.excelSheets, settings, {
          filterKeyword,
          onlyMatchMyCourses,
          myCourses: courses,
        });
        setExams(structRes.exams);
        setMessage({
          type: structRes.exams.length > 0 ? 'success' : 'info',
          text:
            structRes.exams.length > 0
              ? `识别到 ${structRes.exams.length} 场考试，可按班级筛选。`
              : `共 ${structRes.totalBeforeFilter} 场考试，请输入班级号再解析。`,
        });
        return;
      }

      const localRes = parseExamsLocally(doc.text, settings, {
        filterKeyword,
        onlyMatchMyCourses,
        myCourses: courses,
      });

      if (localRes.exams.length > 0) {
        setExams(localRes.exams);
        setMessage({
          type: 'success',
          text: `识别到 ${localRes.exams.length} 场考试，请核对日期。`,
        });
      } else {
        setMessage({
          type: 'info',
          text: `已读取 ${doc.formatLabel}，请核对内容或用 AI 识别。`,
        });
      }
    } catch (err) {
      setMessage({
        type: 'error',
        text: `文件读取失败：${err instanceof Error ? err.message : '请检查文件格式'}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLocalExtract = () => {
    if (excelSheets && isStructuredExamWorkbook(excelSheets)) {
      const res = parseStructuredExamWorkbook(excelSheets, settings, {
        filterKeyword,
        onlyMatchMyCourses,
        myCourses: courses,
      });
      setExams(res.exams);
      if (res.exams.length > 0) {
        setMessage({
          type: 'success',
          text: `从 ${res.examSheetsScanned} 个表中找到 ${res.exams.length} 场考试。`,
        });
      } else {
        setMessage({
          type: 'error',
          text: res.warnings[0] || '未匹配到符合条件的考试，请检查班级号后重试。',
        });
      }
      return;
    }

    if (!rawText.trim()) {
      setMessage({ type: 'error', text: '请先上传考试安排文件或粘贴考试通知文字' });
      return;
    }
    const res = parseExamsLocally(rawText, settings, {
      filterKeyword,
      onlyMatchMyCourses,
      myCourses: courses,
    });
    setExams(res.exams);
    if (res.exams.length > 0) {
      setMessage({
        type: 'success',
        text: `识别到 ${res.exams.length} 场考试，请核对日期。`,
      });
    } else {
      setMessage({
        type: 'error',
        text: res.warnings[0] || '未识别到考试，请核对内容或用 AI 识别。',
      });
    }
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
      const rendered: VisionImageItem[] = [];
      for (let i = 0; i < urls.length; i++) {
        const { width, height } = await measureImageDataUrl(urls[i]);
        rendered.push({
          id: generateId(),
          fileName: `${sourcePdfFile.name} 第${i + 1}页`,
          dataUrl: urls[i],
          width,
          height,
          byteSize: estimateDataUrlBytes(urls[i]),
          mimeType: 'image/png',
        });
      }
      setImages(rendered);
      setMessage({
        type: 'success',
        text: `已将 PDF 转为 ${rendered.length} 张高清无损页图，现在点「AI 识别」会直接看高清图解析！`,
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
        text: '请先在「AI 助手 → 设置」底部开启智谱 GLM-OCR 并填入 API Key（支持直接精准还原 PDF 和复杂表格图片）。',
      });
      onOpenAiSettings();
      return;
    }
    if (!sourcePdfFile && images.length === 0) {
      setMessage({ type: 'error', text: '请先上传 PDF 或考试安排图片。' });
      return;
    }
    setOcrBusy(true);
    setMessage({
      type: 'info',
      text: sourcePdfFile
        ? '正在调用智谱 GLM-OCR 直接解析原 PDF 版面与合并表格...'
        : `正在调用智谱 GLM-OCR 高精度还原 ${images.length} 张图片的表格结构...`,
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
      if (res.tables.length > 0) {
        setStructuredTables(res.tables);
        setTableSourceBadge(`GLM-OCR 高精度还原（${res.pageCount} 页）`);
        setShowRawText(false);
      } else {
        setShowRawText(true);
      }

      const localRes = parseExamsLocally(res.plainText, settings, {
        filterKeyword,
        onlyMatchMyCourses,
        myCourses: courses,
      });
      if (localRes.exams.length > 0) {
        setExams(localRes.exams);
        setMessage({
          type: 'success',
          text: `GLM-OCR 已精准还原 ${res.tables.length} 张表格并提取 ${localRes.exams.length} 场考试！也可点「AI 识别」做智能班级筛选。`,
        });
      } else {
        setMessage({
          type: 'success',
          text: `GLM-OCR 已精准还原文档版面${res.tables.length > 0 ? `（共 ${res.tables.length} 张结构化表格）` : ''}，请点击「AI 识别」智能提取考试！`,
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

  const handleAiExtract = async () => {
    if (!hasAiApiKey(aiConfig)) {
      setMessage({
        type: 'error',
        text: '请先配置 AI 密钥。',
      });
      return;
    }
    if (!rawText.trim() && !aiStructuredText?.trim() && images.length === 0 && !sourcePdfFile) {
      setMessage({ type: 'error', text: '请先上传考试安排表（PDF/Excel/Word/原图）或粘贴文本' });
      return;
    }

    setBusy(true);
    let effectiveRawText = rawText;
    let effectiveStructuredText = aiStructuredText || undefined;
    let effectiveImageUrls = images.map((item) => item.dataUrl);
    let usedGlmOcr = tableSourceBadge.includes('GLM-OCR');

    try {
      // Auto-preprocess PDF / Images with GLM-OCR when enabled and not yet OCR'd
      if (hasGlmOcrReady(aiConfig) && !usedGlmOcr && (sourcePdfFile || effectiveImageUrls.length > 0)) {
        setMessage({
          type: 'info',
          text: '正在先用智谱 GLM-OCR 精准还原版面与表格，再交由 AI 提取考试...',
        });
        try {
          const { parseFileWithGlmOcr, parseBatchWithGlmOcr } = await import('../services/glmOcrService');
          const ocrRes = sourcePdfFile
            ? await parseFileWithGlmOcr(aiConfig, {
                fileDataUrl: await readFileAsDataUrl(sourcePdfFile),
              })
            : await parseBatchWithGlmOcr(aiConfig, effectiveImageUrls);
          effectiveRawText = ocrRes.plainText;
          effectiveStructuredText = ocrRes.aiStructuredText;
          setRawText(ocrRes.plainText);
          setAiStructuredText(ocrRes.aiStructuredText);
          if (ocrRes.tables.length > 0) {
            setStructuredTables(ocrRes.tables);
            setTableSourceBadge(`GLM-OCR 高精度还原（${ocrRes.pageCount} 页）`);
            setShowRawText(false);
          }
          // After GLM-OCR accurately restored the structured tables, text-only models (e.g. DeepSeek) can extract directly!
          effectiveImageUrls = [];
          usedGlmOcr = true;
        } catch {
          // Fall back cleanly to direct vision / text extraction if GLM-OCR fails
        }
      }

      setMessage({
        type: 'info',
        text: `正在调用 ${aiConfig.model}${usedGlmOcr ? '（GLM-OCR 表格增强）' : ''} 高精度分析考试安排表...`,
      });

      const { parseExamsWithAi } = await import('../services/aiService');
      const res = await parseExamsWithAi(aiConfig, {
        text: effectiveRawText || undefined,
        structuredText: effectiveStructuredText,
        imageDataUrls: effectiveImageUrls.length > 0 ? effectiveImageUrls : undefined,
        filterKeyword,
        onlyMatchMyCourses,
        myCourses: courses,
        settings,
      });
      setExams(res.exams);
      if (res.exams.length > 0) {
        setMessage({
          type: 'success',
          text: `AI 成功识别出 ${res.exams.length} 场考试并已换算为具体日期！${
            usedGlmOcr
              ? '（已由 GLM-OCR 精准还原表格）'
              : res.wasPrefiltered
                ? '（原文较长，已按关键词智能筛选关键行后分析）'
                : ''
          }`,
        });
      } else {
        setMessage({
          type: 'error',
          text: 'AI 未在内容中匹配到符合筛选条件的考试，请放宽筛选词后重试。',
        });
      }
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'AI 识别失败，请检查模型与密钥配置',
      });
    } finally {
      setBusy(false);
    }
  };

  const updateExamDate = (id: string, newDate: string) => {
    setExams((prev) =>
      prev.map((e, idx) =>
        e.id === id
          ? resolveExamDateFields(
              { ...e, examDate: newDate || null, weekNumber: null, dayOfWeek: null },
              settings,
              idx,
            )
          : e,
      ),
    );
  };

  const handleSaveFirstWeek = (nextSettings: TimetableSettings) => {
    onUpdateSettings(nextSettings);
    if (exams.length > 0) {
      setExams((prev) =>
        prev.map((e, idx) =>
          e.weekNumber && e.dayOfWeek
            ? resolveExamDateFields({ ...e, examDate: null }, nextSettings, idx)
            : resolveExamDateFields({ ...e, weekNumber: null }, nextSettings, idx),
        ),
      );
      setMessage({
        type: 'success',
        text: `已将第 1 周周一更新为 ${nextSettings.semesterStartDate}，并重新换算了全部 ${exams.length} 场考试日期！`,
      });
    }
  };

  const handleConfirmImport = () => {
    const selected = exams.filter((e) => e.selected);
    if (selected.length === 0) return;

    const autoExamList = targetListId === '__AUTO_EXAM_LIST__';
    const existingExamList = lists.find((l) => /考试/.test(l.name));
    const resolvedListId = autoExamList
      ? existingExamList?.id || '__AUTO_EXAM_LIST__'
      : targetListId;

    const taskInputs = examsToTaskInputs(selected, {
      listId: resolvedListId,
      starExams,
      addReviewDaysBefore: addReviewBefore ? 3 : 0,
    });

    onImportTasks(taskInputs, {
      createExamListIfMissing: autoExamList && !existingExamList,
      targetListId: resolvedListId,
    });

    setExams([]);
    setRawText('');
    setAiStructuredText(null);
    setStructuredTables([]);
    setTableSourceBadge('');
    setSourcePdfFile(null);
    setShowRawText(false);
    setImages([]);
    setMessage(null);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card exam-import" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">导入考试安排</h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <ImportSources
            busy={busy}
            onFile={() => fileInputRef.current?.click()}
            onImage={() => imageInputRef.current?.click()}
            onRawImage={() => rawImageInputRef.current?.click()}
          />
          <details className="settings-section import-help">
            <summary>支持的格式与示例<ChevronDown size={16} /></summary>
            <p>支持 Excel、PDF、Word、CSV、网页和纯文本。截图和扫描件需要 AI 识别。</p>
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
                setExcelSheets(null);
                setRawText(SAMPLE_SOFTWARE_COLLEGE_EXAMS);
                const res = parseExamsLocally(SAMPLE_SOFTWARE_COLLEGE_EXAMS, settings, {
                  filterKeyword,
                  onlyMatchMyCourses,
                  myCourses: courses,
                });
                setExams(res.exams);
                setMessage(
                  res.exams.length > 0
                    ? {
                        type: 'success',
                        text: `示例中有 ${res.exams.length} 场考试。`,
                      }
                    : {
                        type: 'error',
                        text: res.warnings[0] || '当前筛选条件下没有匹配的考试，请调整筛选词后重试。',
                      },
                );
              }}
            >
              载入示例
            </button>
          </details>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.xlsx,.xls,.docx,.csv,.tsv,.txt,.html,.htm"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void handleFilesSelected([f]);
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
              if (files.length > 0) void handleFilesSelected(files);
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
              const imgFiles = files.filter(
                (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif|heic)$/i.test(f.name),
              );
              if (imgFiles.length === 0) {
                setMessage({ type: 'error', text: '请选择 PNG / JPG / WebP 等图片原文件。' });
                return;
              }
              void handleFilesSelected(imgFiles);
            }}
          />

          <button type="button" className="exam-start" onClick={() => setFirstWeekOpen(true)}>
            <CalendarCog size={16} />
            第 1 周周一 · {normalizeToMondayYMD(settings.semesterStartDate)}
            <span>调整</span>
          </button>

          {images.length > 0 && (
            <div className="import-image-grid">
              {images.map((img, idx) => (
                <div key={img.id} className="import-image-card">
                  <img src={img.dataUrl} alt={`考试安排原图 ${idx + 1}`} />
                  <div className="import-image-card-foot">
                    <span className="import-image-meta" title={img.fileName}>
                      原图{img.width > 0 && img.height > 0 ? ` ${img.width}×${img.height}` : ` ${idx + 1}/${images.length}`}
                      {img.byteSize > 0 ? ` · ${formatImageByteSize(img.byteSize)}` : ''}
                    </span>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      onClick={() => setImages((prev) => prev.filter((it) => it.id !== img.id))}
                      aria-label={`移除第 ${idx + 1} 张图片`}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {(images.length > 0 || sourcePdfFile || aiStructuredText) && (
            <div className="import-precision-bar">
              <span className="meta-pill today">
                <ShieldCheck size={12} />
                {tableSourceBadge.includes('GLM-OCR')
                  ? 'GLM-OCR 已还原表格'
                  : structuredTables.length > 0
                    ? '已还原结构化表格 · 防串列'
                    : images.length > 0
                      ? '原图无损直传 · 高清识图'
                      : '结构化解析'}
              </span>
              {(sourcePdfFile || images.length > 0) && (
                <button
                  type="button"
                  className="ocr-action-btn"
                  disabled={busy || ocrBusy}
                  onClick={() => void handleGlmOcrParse()}
                  title={
                    hasGlmOcrReady(aiConfig)
                      ? '直接将原 PDF 或原图送入智谱 GLM-OCR 还原复杂合并表格'
                      : '点击配置智谱 GLM-OCR，彻底解决复杂 PDF 与图片错行'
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
                  disabled={busy || ocrBusy}
                  onClick={() => void handleRenderPdfImages()}
                  title="把文字版 PDF 渲染为高清无损 PNG 页面，交由视觉模型直接看图识别"
                >
                  <Images size={13} />
                  转高清页图
                </button>
              )}
            </div>
          )}

          {structuredTables.length > 0 && (
            <StructuredTablePreview
              tables={structuredTables}
              sourceBadge={tableSourceBadge || '结构化表格'}
              showRawText={showRawText}
              onToggleRawText={() => setShowRawText((v) => !v)}
            />
          )}

          {(structuredTables.length === 0 || showRawText) && (
            <textarea
              className="detail-notes-input"
              rows={3}
              aria-label="考试通知"
              placeholder="或粘贴考试通知"
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                setAiStructuredText(null);
                setStructuredTables([]);
                setTableSourceBadge('');
                setSourcePdfFile(null);
                setExcelSheets(null);
                setExams([]);
                setMessage(null);
              }}
            />
          )}

          {/* Smart Filter Row for Whole-College Exam Sheets */}
          <div className="exam-filter-row">
            <input
              type="text"
              className="field-control"
              placeholder="班级、学院或专业（可选）"
              value={filterKeyword}
              onChange={(e) => setFilterKeyword(e.target.value)}
            />
            <label className="exam-inline-check" title="仅保留与你当前课表课程名称匹配的考试">
              <input
                type="checkbox"
                checked={onlyMatchMyCourses}
                onChange={(e) => setOnlyMatchMyCourses(e.target.checked)}
              />
              <span>仅课表内课程</span>
            </label>
          </div>

          {(images.length > 0 || rawText.trim() || excelSheets?.length) ? (
            <ImportActions
              busy={busy}
              aiConfig={aiConfig}
              hasText={Boolean(rawText.trim() || excelSheets?.length)}
              onLocal={handleLocalExtract}
              onAi={handleAiExtract}
              onOpenAiSettings={onOpenAiSettings}
            />
          ) : null}

          {message && (
            <div
              className={`info-banner ${
                message.type === 'error' ? 'error' : message.type === 'success' ? 'success' : ''
              }`}
            >
              {message.text}
            </div>
          )}

          {/* Exam Preview & Selection List */}
          {exams.length > 0 && (
            <div className="detail-field">
              <div className="exam-preview-toolbar">
                <span className="detail-label">
                  识别到 {exams.length} 场考试（已选 {selectedCount} 场）
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <Search
                      size={12}
                      style={{ position: 'absolute', left: 8, color: 'var(--text-muted)' }}
                    />
                    <input
                      type="text"
                      className="chip-input"
                      style={{ paddingLeft: 24, width: 150 }}
                      placeholder="过滤预览..."
                      value={previewSearch}
                      onChange={(e) => setPreviewSearch(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn-text"
                    style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                    onClick={() => {
                      const allSelected = selectedCount === exams.length;
                      setExams((prev) => prev.map((e) => ({ ...e, selected: !allSelected })));
                    }}
                  >
                    {selectedCount === exams.length ? '全不选' : '全选'}
                  </button>
                </div>
              </div>

              <div className="import-preview-list" style={{ maxHeight: 230 }}>
                {filteredPreviewExams.map((exam) => (
                  <div key={exam.id} className="exam-preview-card">
                    <label className="exam-preview-check">
                      <input
                        type="checkbox"
                        checked={exam.selected}
                        onChange={(e) =>
                          setExams((prev) =>
                            prev.map((item) =>
                              item.id === exam.id ? { ...item, selected: e.target.checked } : item,
                            ),
                          )
                        }
                      />
                    </label>

                    <div className="exam-preview-body">
                      <div className="exam-preview-top">
                        <span className="import-preview-name">{exam.courseName}</span>
                        {exam.startDate && exam.examDate ? (
                          <span className="meta-pill window-pill win-open">
                            限时窗口：{exam.startDate}
                            {exam.startTime ? ` ${exam.startTime}` : ''} → {exam.examDate}
                            {exam.endTime ? ` ${exam.endTime}` : ''}
                          </span>
                        ) : (
                          <>
                            {exam.weekNumber && (
                              <span className="meta-pill today">
                                第{exam.weekNumber}周
                                {exam.dayOfWeek ? ` ${WEEKDAY_NAMES_MON[exam.dayOfWeek - 1]}` : ''}
                              </span>
                            )}
                            {exam.startTime && (
                              <span className="meta-pill subtle">
                                {exam.startTime}
                                {exam.endTime ? `-${exam.endTime}` : ''}
                              </span>
                            )}
                          </>
                        )}
                      </div>

                      <div className="exam-preview-sub">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Calendar size={11} />
                          <input
                            type="date"
                            className="exam-date-inline"
                            value={exam.examDate || ''}
                            onChange={(e) => updateExamDate(exam.id, e.target.value)}
                            title="点击可微调考试日期"
                          />
                        </span>
                        {exam.location && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <MapPin size={11} />
                            {exam.location}
                          </span>
                        )}
                        {exam.targetClass && <span>{exam.targetClass}</span>}
                        {exam.notes && <span>· {exam.notes}</span>}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      onClick={() => setExams((prev) => prev.filter((item) => item.id !== exam.id))}
                      aria-label="删除此条考试"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>

              {/* Import Destinations & Options */}
              <div className="exam-import-options">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>导入到列表：</span>
                  <select
                    className="chip-input"
                    style={{ height: 30 }}
                    value={targetListId}
                    onChange={(e) => setTargetListId(e.target.value)}
                  >
                    <option value="__AUTO_EXAM_LIST__">考试安排（默认）</option>
                    {lists.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                  <label className="exam-inline-check">
                    <input
                      type="checkbox"
                      checked={starExams}
                      onChange={(e) => setStarExams(e.target.checked)}
                    />
                    <span>自动加星标</span>
                  </label>
                  <label className="exam-inline-check">
                    <input
                      type="checkbox"
                      checked={addReviewBefore}
                      onChange={(e) => setAddReviewBefore(e.target.checked)}
                    />
                    <span>提前 3 天提醒复习</span>
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>

        {exams.length > 0 && (
          <div className="modal-footer">
            <button type="button" className="btn-text" onClick={onClose}>取消</button>
            <button type="button" className="btn-primary" disabled={selectedCount === 0 || busy} onClick={handleConfirmImport}>
              导入 {selectedCount} 场考试
            </button>
          </div>
        )}
      </div>

      <FirstWeekModal
        open={firstWeekOpen}
        settings={settings}
        onClose={() => setFirstWeekOpen(false)}
        onSave={handleSaveFirstWeek}
      />
    </div>
  );
}
