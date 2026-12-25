import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CalendarRange,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileSpreadsheet,
  FlaskConical,
  Image as ImageIcon,
  ListChecks,
  MapPin,
  Search,
  Send,
  Sparkles,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  WEEKDAY_NAMES_MON,
  type AiConfig,
  type CourseItem,
  type TimetableSettings,
} from '../types';
import { extractDocumentContent } from '../utils/documentExtractor';
import {
  collegeEntriesToCourseItems,
  parseCollegeSourceDocument,
  queryStructuredCollegeSources,
  type CollegeCourseEntry,
  type ParsedSourceSummary,
  type UnscheduledCourseHint,
} from '../utils/collegeScheduleParser';
import {
  askAboutQueriedScheduleWithAi,
  hasAiApiKey,
  smartQueryScheduleWithAi,
} from '../services/aiService';
import { getTodayYMD } from '../utils/date';
import { getSemesterWeekForDate, pickCourseColor } from '../utils/timetable';
import { findExistingDuplicateCourse } from '../utils/courseDedupe';

const LAST_QUERY_KEY = 'gts_smart_schedule_query_v1';

interface SmartScheduleQueryModalProps {
  open: boolean;
  existingCourses: CourseItem[];
  settings: TimetableSettings;
  aiConfig: AiConfig;
  onClose: () => void;
  onImportCourses: (courses: CourseItem[], replaceAll: boolean) => void;
  onOpenAiSettings: () => void;
}

function entryActiveInWeek(entry: CollegeCourseEntry, week: number): boolean {
  if (entry.weeks && entry.weeks.length > 0) {
    return entry.weeks.includes(week);
  }
  if (week < entry.startWeek || week > entry.endWeek) return false;
  if (entry.weekType === 'odd' && week % 2 === 0) return false;
  if (entry.weekType === 'even' && week % 2 === 1) return false;
  return true;
}

function formatEntryWeeks(entry: CollegeCourseEntry): string {
  if (entry.weeks && entry.weeks.length > 0) {
    return `${entry.weeks.join(',')}周`;
  }
  const suffix = entry.weekType === 'odd' ? '(单)' : entry.weekType === 'even' ? '(双)' : '';
  return entry.startWeek === entry.endWeek
    ? `第${entry.startWeek}周`
    : `${entry.startWeek}-${entry.endWeek}周${suffix}`;
}

function categoryMeta(cat: CollegeCourseEntry['category']): { label: string; cls: string } {
  if (cat === 'design') return { label: '课设/实训', cls: 'cat-design' };
  if (cat === 'lab') return { label: '实验/机房', cls: 'cat-lab' };
  if (cat === 'theory') return { label: '理论课', cls: 'cat-theory' };
  return { label: '课程', cls: 'cat-other' };
}

export function SmartScheduleQueryModal({
  open,
  existingCourses,
  settings,
  aiConfig,
  onClose,
  onImportCourses,
  onOpenAiSettings,
}: SmartScheduleQueryModalProps) {
  const [sources, setSources] = useState<ParsedSourceSummary[]>([]);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedText, setPastedText] = useState('');

  const [queryText, setQueryText] = useState(() => {
    try {
      return localStorage.getItem(LAST_QUERY_KEY) || '';
    } catch {
      return '';
    }
  });
  const [extraFilter, setExtraFilter] = useState('');
  const [weekFilter, setWeekFilter] = useState<string>('');

  const [results, setResults] = useState<CollegeCourseEntry[]>([]);
  const [unscheduledHints, setUnscheduledHints] = useState<UnscheduledCourseHint[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiTips, setAiTips] = useState<string[]>([]);

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'theory' | 'lab' | 'design'>('all');
  const [listKeyword, setListKeyword] = useState('');
  const [replaceAll, setReplaceAll] = useState(false);
  const [focusedEntry, setFocusedEntry] = useState<CollegeCourseEntry | null>(null);

  const realCurrentWeek = useMemo(() => {
    const w = getSemesterWeekForDate(getTodayYMD(), settings);
    return Math.max(1, Math.min(settings.totalWeeks || 20, w));
  }, [settings]);
  const [previewWeek, setPreviewWeek] = useState(realCurrentWeek);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{
    type: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  // Follow-up AI Q&A over queried schedule
  const [followUpQ, setFollowUpQ] = useState('');
  const [followUpAns, setFollowUpAns] = useState<string | null>(null);
  const [followUpBusy, setFollowUpBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const totalStructuredEntries = useMemo(
    () => sources.reduce((sum, s) => sum + s.parsedEntryCount, 0),
    [sources],
  );

  const sampleClasses = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of sources) {
      for (const c of s.sampleClasses) {
        if (!seen.has(c)) {
          seen.add(c);
          out.push(c);
        }
      }
    }
    return out.slice(0, 6);
  }, [sources]);

  const selectedCount = useMemo(() => results.filter((r) => r.selected).length, [results]);

  const filteredByCategory = useMemo(() => {
    return results.filter((r) => {
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
      if (listKeyword.trim()) {
        const q = listKeyword.trim().toLowerCase();
        const text = `${r.name} ${r.teacher} ${r.location} ${r.notes} ${r.classes} ${r.sourceSheet || ''}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [results, categoryFilter, listKeyword]);

  // Weeks that actually have at least one class in the queried result
  const activeWeeks = useMemo(() => {
    const set = new Set<number>();
    const maxW = Math.max(settings.totalWeeks || 20, 20);
    for (let w = 1; w <= maxW; w++) {
      if (filteredByCategory.some((e) => entryActiveInWeek(e, w))) {
        set.add(w);
      }
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [filteredByCategory, settings.totalWeeks]);

  const previewWeekEntries = useMemo(
    () => filteredByCategory.filter((e) => entryActiveInWeek(e, previewWeek)),
    [filteredByCategory, previewWeek],
  );

  // Build 2-period grouped rows for crisp weekly preview grid (1-2, 3-4, 5-6, 7-8, 9-10, 11-12)
  const gridSlots = useMemo(() => {
    const maxP = Math.max(10, ...filteredByCategory.map((e) => e.endPeriod));
    const slots: Array<{ label: string; start: number; end: number }> = [];
    for (let p = 1; p <= Math.min(12, maxP); p += 2) {
      const end = Math.min(12, p + 1);
      slots.push({ label: `${p}-${end}节`, start: p, end });
    }
    return slots;
  }, [filteredByCategory]);

  const existingDupMap = useMemo(() => {
    const map = new Map<string, CourseItem>();
    for (const r of results) {
      const hit = findExistingDuplicateCourse(r, existingCourses);
      if (hit) map.set(r.id, hit);
    }
    return map;
  }, [results, existingCourses]);

  const applySelectionDefaults = (entries: CollegeCourseEntry[], isReplaceMode: boolean) => {
    return entries.map((e) => {
      if (isReplaceMode) return { ...e, selected: true };
      const dup = findExistingDuplicateCourse(e, existingCourses);
      return { ...e, selected: !dup };
    });
  };

  if (!open) return null;

  const rememberQuery = (q: string) => {
    try {
      if (q.trim()) localStorage.setItem(LAST_QUERY_KEY, q.trim());
    } catch {
      // ignore
    }
  };

  const pickBestPreviewWeek = (entries: CollegeCourseEntry[], explicitWeek: number | null) => {
    if (explicitWeek) {
      setPreviewWeek(explicitWeek);
      return;
    }
    if (entries.length === 0) return;
    if (entries.some((e) => entryActiveInWeek(e, realCurrentWeek))) {
      setPreviewWeek(realCurrentWeek);
      return;
    }
    const minWeek = Math.min(...entries.map((e) => e.startWeek));
    setPreviewWeek(Math.max(1, minWeek));
  };

  const handleFilesAdded = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusy(true);
    const files = Array.from(fileList);
    setStatusMsg({ type: 'info', text: `正在解析 ${files.length} 个文件...` });

    const newlyParsed: ParsedSourceSummary[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        const doc = await extractDocumentContent(file);
        const parsed = parseCollegeSourceDocument(file.name, doc);
        newlyParsed.push(parsed);
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : '读取失败'}`);
      }
    }

    if (newlyParsed.length > 0) {
      setSources((prev) => {
        const next = [...prev];
        for (const item of newlyParsed) {
          const existingIdx = next.findIndex((x) => x.fileName === item.fileName);
          if (existingIdx >= 0) next[existingIdx] = item;
          else next.push(item);
        }
        return next;
      });
    }

    const totalNewEntries = newlyParsed.reduce((s, x) => s + x.parsedEntryCount, 0);
    const hasGeneric = newlyParsed.some(
      (x) => x.detectedKind === 'generic-doc' || x.detectedKind === 'image',
    );

    if (errors.length > 0) {
      setStatusMsg({
        type: 'error',
        text: `部分文件解析失败：${errors.join('；')}`,
      });
    } else if (totalNewEntries > 0) {
      setStatusMsg({
        type: 'success',
        text: `已载入 ${newlyParsed.length} 份文件，共解析出 ${totalNewEntries} 条学院排课数据！输入班级、老师、课程或实验室即可秒查。`,
      });
    } else if (hasGeneric) {
      setStatusMsg({
        type: 'info',
        text: `已载入 ${newlyParsed.map((x) => x.fileName).join('、')}，请输入你的班级/课程/姓名后点「AI 智能识别查课表」。`,
      });
    }

    setBusy(false);
  };

  const runLocalQuery = (overrideQuery?: string) => {
    const q = overrideQuery !== undefined ? overrideQuery : queryText;
    rememberQuery(q);
    setFollowUpAns(null);
    setFocusedEntry(null);
    setAiSummary(null);
    setAiTips([]);

    if (sources.length === 0 && !pastedText.trim()) {
      setStatusMsg({ type: 'error', text: '请先上传学院排课总表 / 实验教学安排表（可同时传多份）或粘贴文本' });
      return;
    }

    const parsedWeek = weekFilter ? Number(weekFilter) : null;
    const res = queryStructuredCollegeSources(sources, {
      queryText: q,
      extraFilter,
      weekFilter: parsedWeek,
    });

    const preparedEntries = applySelectionDefaults(res.entries, replaceAll);
    setResults(preparedEntries);
    setUnscheduledHints(res.unscheduledHints);
    setHasSearched(true);
    pickBestPreviewWeek(preparedEntries, res.effectiveWeekFilter);

    if (preparedEntries.length > 0) {
      const dupExistingCnt = preparedEntries.filter((e) => !e.selected).length;
      const theoryCnt = preparedEntries.filter((e) => e.category === 'theory').length;
      const labCnt = preparedEntries.filter((e) => e.category === 'lab').length;
      const designCnt = preparedEntries.filter((e) => e.category === 'design').length;
      const parts = [
        theoryCnt > 0 ? `${theoryCnt} 条理论课` : '',
        labCnt > 0 ? `${labCnt} 条实验/机房课` : '',
        designCnt > 0 ? `${designCnt} 条课设/实训` : '',
      ].filter(Boolean);

      setStatusMsg({
        type: 'success',
        text: `精准匹配完成：共找到 ${preparedEntries.length} 条排课${parts.length > 0 ? `（${parts.join('、')}）` : ''}${
          dupExistingCnt > 0
            ? `，其中 ${dupExistingCnt} 条你的课表里已有（已自动取消勾选防重）`
            : ''
        }${
          res.unscheduledHints.length > 0
            ? `，另有 ${res.unscheduledHints.length} 门总表未排具体节次的实践/机房课`
            : ''
        }。`,
      });
    } else if (sources.some((s) => s.detectedKind === 'generic-doc' || s.detectedKind === 'image') || pastedText.trim()) {
      setStatusMsg({
        type: 'info',
        text: '该文件为非标准表格/截图，请点击「AI 智能识别」让 AI 按你输入的信息自动提取课表。',
      });
    } else {
      setStatusMsg({
        type: 'error',
        text: '未在已上传的表格中匹配到对应排课，请检查班级号/关键词，或清空附加条件后重试。',
      });
    }
  };

  const runAiSmartQuery = async (overrideQuery?: string) => {
    const q = overrideQuery !== undefined ? overrideQuery : queryText;
    rememberQuery(q);
    setFollowUpAns(null);
    setFocusedEntry(null);

    if (sources.length === 0 && !pastedText.trim()) {
      setStatusMsg({ type: 'error', text: '请先上传至少一份课表/实验表文件，或粘贴课表文本' });
      return;
    }

    const parsedWeek = weekFilter ? Number(weekFilter) : null;
    const localRes = queryStructuredCollegeSources(sources, {
      queryText: q,
      extraFilter,
      weekFilter: parsedWeek,
    });

    const hasGenericOrText =
      sources.some((s) => s.detectedKind === 'generic-doc' || s.detectedKind === 'image') ||
      Boolean(pastedText.trim());

    // If user hasn't configured AI API key yet:
    if (!hasAiApiKey(aiConfig)) {
      if (localRes.entries.length > 0 || localRes.unscheduledHints.length > 0) {
        runLocalQuery(q);
        setAiSummary(
          `当前未配置 AI 密钥，已使用本地高精度总表引擎秒出 ${localRes.entries.length} 条匹配排课；配置 AI 密钥后还可支持自然语言筛选、复杂非标表识图与课表智能追问。`,
        );
        return;
      }
      setStatusMsg({
        type: 'error',
        text: '尚未配置 AI API 密钥，无法调用大模型解析非标准文件或截图。点击下方「去配置 AI 密钥」即可开启。',
      });
      return;
    }

    // If structured files exist and local matched 0 items AND there's no generic text/image,
    // pass a broader pool (up to 120 entries matching any token) so AI can still attempt fuzzy/semantic match
    let candidateEntries = localRes.entries;
    if (candidateEntries.length === 0 && !hasGenericOrText && totalStructuredEntries > 0) {
      const allEntries = sources.flatMap((s) => s.entries);
      candidateEntries = allEntries.slice(0, 120);
    }

    setBusy(true);
    setStatusMsg({
      type: 'info',
      text: `正在调用 ${aiConfig.model} 按「${q.trim() || '全部排课'}」智能识别并梳理课表...`,
    });

    try {
      const aiRes = await smartQueryScheduleWithAi(aiConfig, {
        userQuery: q,
        extraFilter,
        weekFilter: localRes.effectiveWeekFilter,
        sources,
        candidateEntries,
        candidateUnscheduled: localRes.unscheduledHints,
        pastedText: pastedText.trim() || undefined,
      });

      const preparedAiEntries = applySelectionDefaults(aiRes.entries, replaceAll);
      const dupExistingCnt = preparedAiEntries.filter((e) => !e.selected).length;
      setResults(preparedAiEntries);
      setUnscheduledHints(localRes.unscheduledHints);
      setAiSummary(aiRes.summary);
      setAiTips(aiRes.tips);
      setHasSearched(true);
      pickBestPreviewWeek(preparedAiEntries, localRes.effectiveWeekFilter);

      setStatusMsg({
        type: preparedAiEntries.length > 0 ? 'success' : 'error',
        text:
          preparedAiEntries.length > 0
            ? `AI 智能识别完成（${aiConfig.model}）：共识别 ${preparedAiEntries.length} 条匹配排课${
                dupExistingCnt > 0 ? `（其中 ${dupExistingCnt} 条课表已有，已自动取消勾选防重）` : ''
              }！`
            : 'AI 未找到符合当前输入信息的排课，请尝试缩短或换一种查询词（如只输入班级号）。',
      });
    } catch (err) {
      // Graceful fallback to exact local result if structured match already succeeded
      if (localRes.entries.length > 0) {
        const preparedFallback = applySelectionDefaults(localRes.entries, replaceAll);
        setResults(preparedFallback);
        setUnscheduledHints(localRes.unscheduledHints);
        setHasSearched(true);
        pickBestPreviewWeek(preparedFallback, localRes.effectiveWeekFilter);
        setStatusMsg({
          type: 'info',
          text: `AI 调用失败（${err instanceof Error ? err.message : '网络异常'}），已自动回退展示本地精准匹配的 ${preparedFallback.length} 条排课。`,
        });
      } else {
        setStatusMsg({
          type: 'error',
          text: err instanceof Error ? err.message : 'AI 识别失败，请检查模型与密钥配置',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followUpQ.trim() || followUpBusy || results.length === 0) return;
    setFollowUpBusy(true);
    setFollowUpAns(null);
    try {
      const ans = await askAboutQueriedScheduleWithAi(aiConfig, {
        question: followUpQ.trim(),
        queryLabel: [queryText.trim(), extraFilter.trim()].filter(Boolean).join(' · '),
        entries: results,
        unscheduled: unscheduledHints,
      });
      setFollowUpAns(ans);
    } catch (err) {
      setFollowUpAns(`追问失败：${err instanceof Error ? err.message : '请检查 AI 配置'}`);
    } finally {
      setFollowUpBusy(false);
    }
  };

  const handleImportSelected = () => {
    const chosen = results.filter((r) => r.selected);
    if (chosen.length === 0) return;
    const courseItems = collegeEntriesToCourseItems(chosen);
    onImportCourses(courseItems, replaceAll);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="modal-card smart-query-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={19} color="var(--primary)" />
            AI 智能查课表（支持学院总表 & 多实验室矩阵表）
          </h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body smart-query-body">
          {/* Step 1: Upload multiple college schedule / lab schedule files */}
          <div className="sq-section">
            <div className="sq-upload-bar">
              <button
                type="button"
                className="chip-btn active"
                style={{ height: 34 }}
                onClick={() => fileInputRef.current?.click()}
                disabled={busy}
              >
                <Upload size={14} />
                上传排课总表 / 实验安排表（可多选 Excel / PDF / Word）
              </button>

              <button
                type="button"
                className="chip-btn"
                style={{ height: 34 }}
                onClick={() => imageInputRef.current?.click()}
                disabled={busy}
              >
                <ImageIcon size={14} />
                上传课表截图
              </button>

              <button
                type="button"
                className={`chip-btn ${showPasteBox ? 'active' : ''}`}
                style={{ height: 34 }}
                onClick={() => setShowPasteBox((v) => !v)}
              >
                <ClipboardList size={14} />
                {showPasteBox ? '收起粘贴框' : '粘贴文本'}
              </button>

              {sources.length > 0 && (
                <button
                  type="button"
                  className="btn-text"
                  style={{ height: 30, fontSize: 12, marginLeft: 'auto' }}
                  onClick={() => {
                    setSources([]);
                    setResults([]);
                    setUnscheduledHints([]);
                    setAiSummary(null);
                    setAiTips([]);
                    setHasSearched(false);
                    setStatusMsg(null);
                  }}
                >
                  清空文件
                </button>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".xlsx,.xls,.pdf,.docx,.csv,.tsv,.txt,.html,.htm"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const files = e.target.files;
                  handleFilesAdded(files);
                  e.target.value = '';
                }}
              />
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const files = e.target.files;
                  handleFilesAdded(files);
                  e.target.value = '';
                }}
              />
            </div>

            {sources.length === 0 ? (
              <div className="info-banner" style={{ marginTop: 8 }}>
                把学院发来的<strong>《实验教学安排表》</strong>（多工作表机房矩阵）和/或
                <strong>《学院排课总表》</strong>（也可上传 PDF / Word / 截图）传进来，输入你的
                <strong>班级号、专业方向、老师、课程或实验室</strong>，系统会自动跨表识别合并，既可直接按周查看，也能一键追加到你的课表。
              </div>
            ) : (
              <div className="sq-source-list">
                {sources.map((src) => (
                  <div key={src.fileName} className="sq-source-chip">
                    <FileSpreadsheet size={14} color="var(--primary)" style={{ flexShrink: 0 }} />
                    <div className="sq-source-chip-info">
                      <span className="sq-source-name">{src.fileName}</span>
                      <span className="sq-source-meta">
                        {src.formatLabel}
                        {src.parsedEntryCount > 0 ? ` · ${src.parsedEntryCount} 条排课` : ''}
                        {src.unscheduledCount > 0 ? ` · ${src.unscheduledCount} 门待查实验` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      style={{ width: 22, height: 22 }}
                      onClick={() =>
                        setSources((prev) => prev.filter((x) => x.fileName !== src.fileName))
                      }
                      aria-label={`移除 ${src.fileName}`}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {showPasteBox && (
              <textarea
                className="detail-notes-input"
                rows={3}
                style={{ marginTop: 8 }}
                placeholder="可以直接粘贴学院排课通知、机房安排或课程表文本..."
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value)}
              />
            )}
          </div>

          {/* Step 2: Enter identity / query criteria */}
          <form
            className="sq-query-box"
            onSubmit={(e) => {
              e.preventDefault();
              runAiSmartQuery();
            }}
          >
            <div className="sq-query-main-row">
              <div className="sq-input-wrap">
                <Search size={15} className="sq-input-icon" />
                <input
                  type="text"
                  className="field-control sq-main-input"
                  placeholder="输入班级号 / 老师 / 课程 / 实验室，或一句话描述（如：2521804 或 2421804 大数据方向）"
                  value={queryText}
                  onChange={(e) => setQueryText(e.target.value)}
                />
                {queryText && (
                  <button
                    type="button"
                    className="sq-clear-inline"
                    onClick={() => setQueryText('')}
                    aria-label="清空输入"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <button
                type="submit"
                className="btn-primary"
                style={{ height: 38, flexShrink: 0 }}
                disabled={busy}
              >
                <Sparkles size={14} />
                {busy ? '识别中...' : hasAiApiKey(aiConfig) ? 'AI 智能识别' : '智能识别查课表'}
              </button>

              {totalStructuredEntries > 0 && hasAiApiKey(aiConfig) && (
                <button
                  type="button"
                  className="btn-tonal"
                  style={{ height: 38, flexShrink: 0 }}
                  onClick={() => runLocalQuery()}
                  disabled={busy}
                  title="不消耗 AI 额度，使用本地精确引擎直接跨表筛选"
                >
                  极速筛选
                </button>
              )}
            </div>

            <div className="sq-query-sub-row">
              <input
                type="text"
                className="field-control sq-sub-input"
                placeholder="可选补充筛选（如方向：应用软件 / 大数据 / 移动开发，或课程名）"
                value={extraFilter}
                onChange={(e) => setExtraFilter(e.target.value)}
              />

              <select
                className="field-control sq-week-select"
                value={weekFilter}
                onChange={(e) => setWeekFilter(e.target.value)}
                aria-label="按周次筛选"
              >
                <option value="">全部周次</option>
                {Array.from({ length: Math.max(settings.totalWeeks || 20, 20) }, (_, i) => i + 1).map(
                  (w) => (
                    <option key={w} value={String(w)}>
                      仅第 {w} 周
                    </option>
                  ),
                )}
              </select>

              {!hasAiApiKey(aiConfig) && (
                <button
                  type="button"
                  className="btn-text"
                  style={{ height: 32, fontSize: 12 }}
                  onClick={onOpenAiSettings}
                >
                  配置 AI 密钥 →
                </button>
              )}
            </div>

            {sampleClasses.length > 0 && (
              <div className="sq-sample-chips">
                <span className="sq-sample-label">表内检测到班级：</span>
                {sampleClasses.map((code) => (
                  <button
                    key={code}
                    type="button"
                    className={`chip-btn ${queryText.trim() === code ? 'active' : ''}`}
                    style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
                    onClick={() => {
                      setQueryText(code);
                      runLocalQuery(code);
                    }}
                  >
                    {code}
                  </button>
                ))}
              </div>
            )}
          </form>

          {statusMsg && (
            <div
              className={`info-banner ${
                statusMsg.type === 'error'
                  ? 'error'
                  : statusMsg.type === 'success'
                    ? 'success'
                    : ''
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          {/* AI Summary Box */}
          {aiSummary && (
            <div className="sq-ai-summary">
              <div className="sq-ai-summary-title">
                <Sparkles size={14} color="var(--primary)" />
                <span>智能识别摘要</span>
              </div>
              <p className="sq-ai-summary-text">{aiSummary}</p>
              {aiTips.length > 0 && (
                <ul className="sq-ai-tips">
                  {aiTips.map((tip, i) => (
                    <li key={i}>{tip}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Step 3: Interactive Schedule Viewer */}
          {hasSearched && (results.length > 0 || unscheduledHints.length > 0) && (
            <div className="sq-results-wrap">
              <div className="sq-results-toolbar">
                <div className="sq-view-tabs">
                  <button
                    type="button"
                    className={`chip-btn ${viewMode === 'grid' ? 'active' : ''}`}
                    style={{ height: 30 }}
                    onClick={() => setViewMode('grid')}
                  >
                    <CalendarRange size={13} />
                    周课表视图
                  </button>
                  <button
                    type="button"
                    className={`chip-btn ${viewMode === 'list' ? 'active' : ''}`}
                    style={{ height: 30 }}
                    onClick={() => setViewMode('list')}
                  >
                    <ListChecks size={13} />
                    明细清单 ({filteredByCategory.length})
                  </button>
                </div>

                <div className="sq-cat-filters">
                  {(
                    [
                      ['all', '全部'],
                      ['theory', '理论'],
                      ['lab', '实验/机房'],
                      ['design', '课设'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`chip-btn ${categoryFilter === key ? 'active' : ''}`}
                      style={{ height: 26, fontSize: 11.5, padding: '0 9px' }}
                      onClick={() => setCategoryFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {viewMode === 'grid' && results.length > 0 && (
                <div className="sq-grid-section">
                  <div className="sq-week-bar">
                    <div className="week-switcher">
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        onClick={() => setPreviewWeek((w) => Math.max(1, w - 1))}
                        aria-label="上一周"
                      >
                        <ChevronLeft size={15} />
                      </button>
                      <span className="week-pill" style={{ cursor: 'default' }}>
                        第 {previewWeek} 周
                        <span className="sq-week-count">({previewWeekEntries.length} 节次)</span>
                      </span>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        onClick={() =>
                          setPreviewWeek((w) => Math.min(Math.max(settings.totalWeeks || 20, 20), w + 1))
                        }
                        aria-label="下一周"
                      >
                        <ChevronRight size={15} />
                      </button>
                    </div>

                    {activeWeeks.length > 0 && (
                      <div className="sq-active-weeks">
                        <span className="sq-sample-label">有课周次：</span>
                        {activeWeeks.map((w) => (
                          <button
                            key={w}
                            type="button"
                            className={`sq-week-dot-btn ${previewWeek === w ? 'active' : ''}`}
                            onClick={() => setPreviewWeek(w)}
                          >
                            {w}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="sq-mini-grid-scroll">
                    <table className="sq-mini-grid">
                      <thead>
                        <tr>
                          <th className="sq-mini-time-col">节次</th>
                          {WEEKDAY_NAMES_MON.map((wd) => (
                            <th key={wd}>{wd}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {gridSlots.map((slot) => (
                          <tr key={slot.label}>
                            <td className="sq-mini-time-cell">{slot.label}</td>
                            {[1, 2, 3, 4, 5, 6, 7].map((day) => {
                              const cellCourses = previewWeekEntries.filter(
                                (e) =>
                                  e.dayOfWeek === day &&
                                  e.startPeriod <= slot.end &&
                                  e.endPeriod >= slot.start,
                              );
                              return (
                                <td key={day} className="sq-mini-cell">
                                  {cellCourses.map((c) => {
                                    const meta = categoryMeta(c.category);
                                    const isFocused = focusedEntry?.id === c.id;
                                    return (
                                      <button
                                        key={c.id}
                                        type="button"
                                        className={`sq-mini-card ${isFocused ? 'focused' : ''}`}
                                        style={{ borderLeftColor: pickCourseColor(c.name) }}
                                        onClick={() => setFocusedEntry(isFocused ? null : c)}
                                        title={`${c.name} · ${c.location || '未填地点'} · ${c.teacher || '未填教师'} · ${formatEntryWeeks(c)}`}
                                      >
                                        <div className="sq-mini-card-head">
                                          <span className={`sq-cat-pill ${meta.cls}`}>{meta.label}</span>
                                        </div>
                                        <div className="sq-mini-card-name">{c.name}</div>
                                        {c.location && (
                                          <div className="sq-mini-card-loc">{c.location}</div>
                                        )}
                                        {c.teacher && (
                                          <div className="sq-mini-card-meta">{c.teacher}</div>
                                        )}
                                      </button>
                                    );
                                  })}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {focusedEntry && (
                    <div className="sq-focused-card">
                      <div className="sq-focused-top">
                        <strong>{focusedEntry.name}</strong>
                        <span className={`sq-cat-pill ${categoryMeta(focusedEntry.category).cls}`}>
                          {categoryMeta(focusedEntry.category).label}
                        </span>
                        <button
                          type="button"
                          className="icon-btn icon-btn-sm"
                          style={{ marginLeft: 'auto', width: 22, height: 22 }}
                          onClick={() => setFocusedEntry(null)}
                          aria-label="收起详情"
                        >
                          <X size={13} />
                        </button>
                      </div>
                      <div className="sq-focused-meta">
                        <span>
                          {WEEKDAY_NAMES_MON[(focusedEntry.dayOfWeek - 1) % 7]} 第
                          {focusedEntry.startPeriod}-{focusedEntry.endPeriod}节 ·{' '}
                          {formatEntryWeeks(focusedEntry)}
                        </span>
                        {focusedEntry.location && (
                          <span>
                            <MapPin size={11} /> {focusedEntry.location}
                          </span>
                        )}
                        {focusedEntry.teacher && (
                          <span>
                            <User size={11} /> {focusedEntry.teacher}
                          </span>
                        )}
                      </div>
                      {focusedEntry.classes && (
                        <div className="sq-focused-sub">班级：{focusedEntry.classes}</div>
                      )}
                      <div className="sq-focused-sub">
                        来源：{focusedEntry.sourceFile}
                        {focusedEntry.sourceSheet ? ` / ${focusedEntry.sourceSheet}` : ''}
                        {focusedEntry.notes ? ` · ${focusedEntry.notes}` : ''}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {viewMode === 'list' && results.length > 0 && (
                <div className="sq-list-section">
                  <div className="sq-list-controls">
                    <input
                      type="text"
                      className="chip-input"
                      style={{ width: 210 }}
                      placeholder="在结果中二次搜索课程/教室/老师..."
                      value={listKeyword}
                      onChange={(e) => setListKeyword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-text"
                      style={{ height: 26, fontSize: 12 }}
                      onClick={() => {
                        const allChecked = selectedCount === results.length;
                        setResults((prev) => prev.map((r) => ({ ...r, selected: !allChecked })));
                      }}
                    >
                      {selectedCount === results.length ? '全不选' : '全选'}
                    </button>
                  </div>

                  <div className="import-preview-list" style={{ maxHeight: 270 }}>
                    {filteredByCategory.map((entry) => {
                      const meta = categoryMeta(entry.category);
                      const existingDup = existingDupMap.get(entry.id);
                      return (
                        <div key={entry.id} className="exam-preview-card">
                          <label className="exam-preview-check">
                            <input
                              type="checkbox"
                              checked={entry.selected}
                              onChange={(e) =>
                                setResults((prev) =>
                                  prev.map((item) =>
                                    item.id === entry.id
                                      ? { ...item, selected: e.target.checked }
                                      : item,
                                  ),
                                )
                              }
                            />
                          </label>
                          <div className="exam-preview-body">
                            <div className="exam-preview-top">
                              <span className={`sq-cat-pill ${meta.cls}`}>{meta.label}</span>
                              <span className="import-preview-name">{entry.name}</span>
                              <span className="meta-pill today">
                                {WEEKDAY_NAMES_MON[(entry.dayOfWeek - 1) % 7]} 第
                                {entry.startPeriod}-{entry.endPeriod}节
                              </span>
                              <span className="meta-pill subtle">{formatEntryWeeks(entry)}</span>
                              {existingDup && (
                                <span
                                  className="sq-cat-pill cat-other"
                                  title={`当前课表里已有同名同时段课程（${existingDup.location || '未填教室'}）`}
                                >
                                  课表已有{existingDup.location ? `·${existingDup.location}` : ''}
                                </span>
                              )}
                            </div>
                            <div className="exam-preview-sub">
                              {entry.location && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                  <MapPin size={11} />
                                  {entry.location}
                                </span>
                              )}
                              {entry.teacher && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                  <User size={11} />
                                  {entry.teacher}
                                </span>
                              )}
                              {entry.notes && <span>· {entry.notes}</span>}
                              {entry.sourceSheet && (
                                <span style={{ opacity: 0.8 }}>· 表:{entry.sourceSheet}</span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            onClick={() =>
                              setResults((prev) => prev.filter((item) => item.id !== entry.id))
                            }
                            aria-label="移除该条"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Unscheduled / Lab-linked Hints */}
              {unscheduledHints.length > 0 && (
                <div className="sq-unscheduled-box">
                  <div className="sq-unscheduled-head">
                    <FlaskConical size={13} color="var(--primary)" />
                    <span>
                      总表中标注「不排课 / 实践机房」的课程（{unscheduledHints.length} 门）
                    </span>
                  </div>
                  <div className="sq-unscheduled-list">
                    {unscheduledHints.map((u) => (
                      <div key={u.id} className="sq-unscheduled-row">
                        {u.matchedInLabSheet ? (
                          <CheckCircle2 size={13} color="var(--success)" style={{ flexShrink: 0 }} />
                        ) : (
                          <AlertCircle size={13} color="var(--warning, #E37400)" style={{ flexShrink: 0 }} />
                        )}
                        <span className="sq-unscheduled-name">{u.name}</span>
                        <span className="meta-pill subtle">{u.weeksLabel}</span>
                        {u.teacher && <span className="sq-unscheduled-meta">{u.teacher}</span>}
                        <span
                          className={`sq-unscheduled-status ${u.matchedInLabSheet ? 'resolved' : ''}`}
                        >
                          {u.matchedInLabSheet
                            ? '已在实验安排表中补齐机房与节次'
                            : '未排具体节次（可同时上传实验安排表补齐）'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Follow-up AI Ask Bar */}
              {hasAiApiKey(aiConfig) && results.length > 0 && (
                <div className="sq-followup-box">
                  <form className="sq-followup-form" onSubmit={handleFollowUp}>
                    <BookOpen size={14} color="var(--primary)" style={{ flexShrink: 0 }} />
                    <input
                      type="text"
                      className="sq-followup-input"
                      placeholder="对这份查出的课表继续追问 AI（如：第11周去哪个机房？周四下午有哪些实验？）"
                      value={followUpQ}
                      onChange={(e) => setFollowUpQ(e.target.value)}
                      disabled={followUpBusy}
                    />
                    <button
                      type="submit"
                      className="btn-tonal"
                      style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                      disabled={followUpBusy || !followUpQ.trim()}
                    >
                      <Send size={12} />
                      {followUpBusy ? '思考中...' : '追问 AI'}
                    </button>
                  </form>
                  {followUpAns && <div className="sq-followup-answer">{followUpAns}</div>}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-footer sq-footer">
          {results.length > 0 ? (
            <label className="sq-import-mode">
              <input
                type="checkbox"
                checked={replaceAll}
                onChange={(e) => {
                  const nextReplace = e.target.checked;
                  setReplaceAll(nextReplace);
                  setResults((prev) => applySelectionDefaults(prev, nextReplace));
                }}
              />
              <span>替换全部现有课表（默认关闭：追加合并并自动跳过已有课程）</span>
            </label>
          ) : (
            <span className="fw-hint">可纯查看不导入，也可一键合并进你的个人课表与日历</span>
          )}

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-text" onClick={onClose}>
              关闭
            </button>
            {results.length > 0 && (
              <button
                type="button"
                className="btn-primary"
                disabled={selectedCount === 0 || busy}
                onClick={handleImportSelected}
              >
                <Check size={15} />
                {replaceAll
                  ? `替换导入 ${selectedCount} 条`
                  : `追加导入 ${selectedCount} 条到课表`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
