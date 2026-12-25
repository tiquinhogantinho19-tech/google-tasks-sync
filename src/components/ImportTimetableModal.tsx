import { useRef, useState } from 'react';
import {
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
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
  type ParsedCourseDraft,
} from '../utils/timetableParser';
import { extractDocumentContent } from '../utils/documentExtractor';
import { hasAiApiKey, parseTimetableWithAi } from '../services/aiService';

interface ImportTimetableModalProps {
  open: boolean;
  settings: TimetableSettings;
  aiConfig: AiConfig;
  onClose: () => void;
  onImport: (courses: CourseItem[], replaceAll: boolean, detectedPeriods?: PeriodTime[]) => void;
  onOpenAiSettings: () => void;
}

export function ImportTimetableModal({
  open,
  settings,
  aiConfig,
  onClose,
  onImport,
  onOpenAiSettings,
}: ImportTimetableModalProps) {
  const [rawText, setRawText] = useState('');
  const [rawHtml, setRawHtml] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ParsedCourseDraft[]>([]);
  const [detectedPeriods, setDetectedPeriods] = useState<PeriodTime[]>([]);
  const [applyDetectedPeriods, setApplyDetectedPeriods] = useState(true);
  const [detectedFormat, setDetectedFormat] = useState<string | null>(null);
  const [replaceAll, setReplaceAll] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(
    null,
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const applyParseResult = (
    courses: ParsedCourseDraft[],
    periods: PeriodTime[],
    format: string,
    warning?: string,
  ) => {
    setDrafts(courses);
    setDetectedPeriods(periods);
    setApplyDetectedPeriods(periods.length > 0);
    setDetectedFormat(format);

    if (courses.length > 0) {
      const periodNote =
        periods.length > 0
          ? `，并自动识别出动态作息时间表（共 ${periods.length} 节，第1节 ${periods[0].start}-${periods[0].end}）`
          : '';
      setMessage({
        type: 'success',
        text: `解析成功（${format}）：共识别 ${courses.length} 门课程${periodNote}。`,
      });
    } else {
      setMessage({
        type: 'error',
        text: warning || '本地规则未能识别出课程，可点下方「AI 智能分析」精准提取复杂版式。',
      });
    }
  };

  const handleFileSelected = async (file: File) => {
    setBusy(true);
    setFileName(file.name);
    setImageDataUrl(null);
    setRawHtml(null);
    setDrafts([]);
    setDetectedPeriods([]);
    setMessage({ type: 'info', text: `正在读取并解析 ${file.name}...` });

    try {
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
  };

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

      // Smart completeness safeguard: if local parser detected additional courses in the text
      // (e.g. half-semester swapped courses in the same slot that a fast model skipped), merge them in!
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

  const confirmImport = () => {
    if (drafts.length === 0) return;
    const items = draftsToCourseItems(drafts);
    onImport(
      items,
      replaceAll,
      applyDetectedPeriods && detectedPeriods.length > 0 ? detectedPeriods : undefined,
    );
    setDrafts([]);
    setDetectedPeriods([]);
    setRawText('');
    setRawHtml(null);
    setImageDataUrl(null);
    setMessage(null);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Upload size={19} color="var(--primary)" />
            导入并自动分析动态课表
          </h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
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
                setRawText(SAMPLE_TIMETABLE_TEXT);
                const res = autoParseTimetable(SAMPLE_TIMETABLE_TEXT, null, settings);
                applyParseResult(res.courses, res.detectedPeriods, res.detectedFormat);
              }}
            >
              <FileSpreadsheet size={13} />
              测试 08:30-10:30 示例
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.xlsx,.xls,.docx,.ics,.html,.htm,.csv,.tsv,.txt,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) handleFileSelected(f);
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
                if (f) handleFileSelected(f);
              }}
            />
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
            placeholder={`上传 PDF / Excel / Word 会自动提取文本到这里，也可以直接粘贴教务课表文字：\n周一 08:30-10:30 高等数学 1-16周 教1-203 张老师\n周二 10:45-12:45 Java Web 1-16周 机房B302 林老师`}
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

          {message && (
            <div
              className={`info-banner ${
                message.type === 'error' ? 'error' : message.type === 'success' ? 'success' : ''
              }`}
            >
              {message.text}
            </div>
          )}

          {detectedPeriods.length > 0 && (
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

          {drafts.length > 0 && (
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
          <button type="button" className="btn-text" onClick={onClose}>取消</button>
          <button
            type="button"
            className="btn-primary"
            disabled={drafts.length === 0 || busy}
            onClick={confirmImport}
          >
            确认导入 {drafts.length > 0 ? `(${drafts.length} 门)` : ''}
          </button>
        </div>
      </div>
    </div>
  );
}
