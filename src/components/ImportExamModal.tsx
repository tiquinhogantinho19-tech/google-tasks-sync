import { useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CalendarCog,
  FileText,
  GraduationCap,
  Image as ImageIcon,
  MapPin,
  Search,
  Sparkles,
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
import { extractDocumentContent } from '../utils/documentExtractor';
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
import { hasAiApiKey, parseExamsWithAi } from '../services/aiService';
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
  const [excelSheets, setExcelSheets] = useState<ExcelSheetData[] | null>(null);
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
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

  const handleFileSelected = async (file: File) => {
    setBusy(true);
    setImageDataUrl(null);
    setExcelSheets(null);
    setExams([]);
    setMessage({ type: 'info', text: `正在读取 ${file.name}...` });

    try {
      const doc = await extractDocumentContent(file);
      if (doc.kind === 'image' && doc.imageDataUrl) {
        setImageDataUrl(doc.imageDataUrl);
        setRawText(doc.text || '');
        setMessage({
          type: 'info',
          text: doc.isScannedPdf
            ? `检测到扫描版 PDF，已自动转成清晰图片，点击「AI 智能识别考试」即可自动识别全部考试与周次。`
            : '已载入考试表截图，点击「AI 智能识别考试」即可自动识别考试日期、周次和考场。',
        });
        return;
      }

      setRawText(doc.text);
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
              ? `已智能解析多工作表考试总表（扫描 ${structRes.examSheetsScanned} 个考试表${
                  structRes.publicCourseSheetUsed ? ' + 公共课考试' : ''
                }），共提取 ${structRes.exams.length} 场考试！填上班级号后点「本地规则提取」可秒筛。`
              : `已载入多工作表考试总表（共 ${structRes.totalBeforeFilter} 场全院考试），请输入班级号（如 2521804）再点提取。`,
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
          text: `已从 ${doc.formatLabel} 中提取出 ${localRes.exams.length} 场考试并自动换算了对应日期，你也可以点「AI 智能识别考试」做更精准的筛选与识别。`,
        });
      } else {
        setMessage({
          type: 'info',
          text: `已提取 ${doc.formatLabel}（共 ${doc.text.length} 字）。点击下方「AI 智能识别考试」可按你的班级/学院精准识别每场考试在第几周并自动换算日期！`,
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
          text: `多表精准提取成功：扫描 ${res.examSheetsScanned} 个周次表，共匹配 ${res.exams.length} 场考试！`,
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
        text: `本地提取成功：共识别 ${res.exams.length} 场考试（已根据开学日期自动换算周次与具体日期）。`,
      });
    } else {
      setMessage({
        type: 'error',
        text: res.warnings[0] || '本地规则未识别出考试，建议使用「AI 智能识别考试」。',
      });
    }
  };

  const handleAiExtract = async () => {
    if (!hasAiApiKey(aiConfig)) {
      setMessage({
        type: 'error',
        text: '尚未配置 AI API 密钥。配置好密钥后即可让 AI 自动识别复杂学院考试 PDF / Excel / 截图并按班级筛选。',
      });
      return;
    }
    if (!rawText.trim() && !imageDataUrl) {
      setMessage({ type: 'error', text: '请先上传考试安排表（PDF/Excel/Word/截图）或粘贴文本' });
      return;
    }

    setBusy(true);
    setMessage({
      type: 'info',
      text: `正在调用 ${aiConfig.model} 分析考试安排表，识别每门考试所在周次、日期与考场...`,
    });

    try {
      const res = await parseExamsWithAi(aiConfig, {
        text: rawText || undefined,
        imageDataUrl: imageDataUrl || undefined,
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
            res.wasPrefiltered ? '（原文较长，已按关键词智能筛选关键行后分析）' : ''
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
    setImageDataUrl(null);
    setMessage(null);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GraduationCap size={20} color="var(--primary)" />
            AI 导入考试安排表（自动识别周次与日期）
          </h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="info-banner">
            上传学院发来的 <strong>Excel (.xlsx/.xls)</strong>、<strong>PDF (.pdf)</strong>、
            <strong>Word (.docx)</strong> 或<strong>截图/通知文本</strong>（如软件学院全部考试安排），
            系统会结合你的开学周一（<code>{normalizeToMondayYMD(settings.semesterStartDate)}</code>）自动把「第几周 周几」换算成真实考试日期并批量加入日程与月历。{' '}
            <button
              type="button"
              className="agenda-week-link"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, verticalAlign: 'baseline' }}
              onClick={() => setFirstWeekOpen(true)}
            >
              <CalendarCog size={12} />
              修改第1周
            </button>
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
              上传考试表 (PDF / Excel / Word / CSV)
            </button>

            <button
              type="button"
              className="chip-btn"
              style={{ height: 34 }}
              onClick={() => imageInputRef.current?.click()}
              disabled={busy}
            >
              <ImageIcon size={14} />
              上传考试表截图 (AI 识图)
            </button>

            <button
              type="button"
              className="chip-btn"
              style={{ height: 34 }}
              onClick={() => {
                setImageDataUrl(null);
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
                        text: `已载入「软件学院期末考试示例」并自动识别出 ${res.exams.length} 场考试及对应周次与日期！`,
                      }
                    : {
                        type: 'error',
                        text: res.warnings[0] || '当前筛选条件下没有匹配的考试，请调整筛选词后重试。',
                      },
                );
              }}
            >
              测试软件学院考试示例
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.xlsx,.xls,.docx,.csv,.tsv,.txt,.html,.htm"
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
              <img src={imageDataUrl} alt="考试安排截图预览" />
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

          {/* Smart Filter Row for Whole-College Exam Sheets */}
          <div className="exam-filter-row">
            <input
              type="text"
              className="field-control"
              placeholder="可选筛选：如 软件学院 / 软件工程 / 2521804（留空则导入全部考试）"
              value={filterKeyword}
              onChange={(e) => setFilterKeyword(e.target.value)}
            />
            <label className="exam-inline-check" title="仅保留与你当前课表课程名称匹配的考试">
              <input
                type="checkbox"
                checked={onlyMatchMyCourses}
                onChange={(e) => setOnlyMatchMyCourses(e.target.checked)}
              />
              <span>仅匹配我课表的课</span>
            </label>
          </div>

          <textarea
            className="detail-notes-input"
            rows={4}
            placeholder={`上传 PDF / Excel / Word 后文本会自动显示在这里，也可直接粘贴学院考试通知：\n软件学院 2521804 数据结构与算法 第18周 周二 09:00-11:00 教3-204 闭卷`}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
          />

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn-tonal" onClick={handleLocalExtract} disabled={busy}>
              本地自动提取（免费）
            </button>
            <button type="button" className="btn-primary" onClick={handleAiExtract} disabled={busy}>
              <Sparkles size={14} />
              {busy ? 'AI 识别中...' : `AI 智能识别考试${hasAiApiKey(aiConfig) ? ` (${aiConfig.model})` : ''}`}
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
                    <option value="__AUTO_EXAM_LIST__">自动归入「考试安排」专属列表</option>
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
                    <span>提前 3 天自动生成「考前复习」提醒</span>
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-text" onClick={onClose}>取消</button>
          <button
            type="button"
            className="btn-primary"
            disabled={selectedCount === 0 || busy}
            onClick={handleConfirmImport}
          >
            一键添加 {selectedCount > 0 ? `${selectedCount} 场考试` : '考试'} 到日程
          </button>
        </div>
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
