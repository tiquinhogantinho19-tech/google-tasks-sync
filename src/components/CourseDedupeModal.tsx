import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { WEEKDAY_NAMES_MON, type AiConfig, type CourseItem } from '../types';
import {
  formatCourseWeeksLabel,
  formatWeeksCompact,
  getCourseActiveWeeks,
} from '../utils/timetable';
import {
  buildLocalDedupeDecisions,
  detectDuplicateCourseGroups,
  getCourseOverlapWeeksInGroup,
  type DedupeDecision,
} from '../utils/courseDedupe';
import { hasAiApiKey } from '../services/aiConfigStore';

export interface CourseDedupePlan {
  deleteIds: string[];
  trimCourses: Array<{ id: string; weeksToRemove: number[] }>;
}

type CourseCleanupAction = 'keep' | 'trim' | 'delete';

interface CourseDedupeModalProps {
  open: boolean;
  courses: CourseItem[];
  aiConfig: AiConfig;
  onClose: () => void;
  onApplyPlan: (plan: CourseDedupePlan) => void;
  onOpenAiSettings: () => void;
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}/${day} ${hh}:${mm}`;
}

export function CourseDedupeModal({
  open,
  courses,
  aiConfig,
  onClose,
  onApplyPlan,
  onOpenAiSettings,
}: CourseDedupeModalProps) {
  const groups = useMemo(() => detectDuplicateCourseGroups(courses), [courses]);

  // Per-course overlap metadata so we know when a course has non-overlapping weeks to preserve
  const overlapMetaById = useMemo(() => {
    const map = new Map<
      string,
      { overlapWeeks: number[]; totalWeeks: number; canTrim: boolean; groupKind: 'same_course' | 'slot_conflict' }
    >();
    for (const g of groups) {
      for (const c of g.courses) {
        const totalWeeks = getCourseActiveWeeks(c).length;
        const overlapWeeks = getCourseOverlapWeeksInGroup(c, g.courses);
        const canTrim = overlapWeeks.length > 0 && overlapWeeks.length < totalWeeks;
        map.set(c.id, { overlapWeeks, totalWeeks, canTrim, groupKind: g.kind });
      }
    }
    return map;
  }, [groups]);

  const [actionById, setActionById] = useState<Record<string, CourseCleanupAction>>({});
  const [reasonByGroup, setReasonByGroup] = useState<Record<string, { text: string; source: 'ai' | 'local' }>>({});
  const [overallSummary, setOverallSummary] = useState<string>('');
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const applyDecisions = (decisions: DedupeDecision[], summary: string) => {
    const nextActions: Record<string, CourseCleanupAction> = {};
    const nextReasons: Record<string, { text: string; source: 'ai' | 'local' }> = {};
    for (const d of decisions) {
      for (const id of d.removeIds) {
        const meta = overlapMetaById.get(id);
        // Whenever a course has non-overlapping weeks outside the conflict, default to trimming ONLY the conflicting week(s)
        nextActions[id] = meta?.canTrim ? 'trim' : 'delete';
      }
      nextReasons[d.groupId] = { text: d.reason, source: d.source };
    }
    setActionById(nextActions);
    setReasonByGroup(nextReasons);
    setOverallSummary(summary);
  };

  const runAnalysis = async (preferAi: boolean) => {
    if (groups.length === 0) {
      setActionById({});
      setReasonByGroup({});
      setOverallSummary('当前课表非常干净，没有检测到重复或撞车课程。');
      return;
    }

    // Apply fast local preview immediately so user never stares at blank screen
    const localDecisions = buildLocalDedupeDecisions(groups);
    const localRmCount = localDecisions.reduce((s, d) => s + d.removeIds.length, 0);
    applyDecisions(
      localDecisions,
      localRmCount > 0
        ? `已检测到 ${groups.length} 组重叠课程，推荐清理 ${localRmCount} 条重复项。`
        : `检测到 ${groups.length} 组部分周次重叠课程，可点击卡片选择「仅移出冲突周」保留其余周次。`,
    );
    setErrorMsg(null);

    if (!preferAi || !hasAiApiKey(aiConfig)) return;

    setAnalyzing(true);
    try {
      const { analyzeDuplicateCoursesWithAi } = await import('../services/aiService');
      const res = await analyzeDuplicateCoursesWithAi(aiConfig, groups);
      applyDecisions(res.decisions, res.overallSummary);
    } catch (err) {
      setErrorMsg(
        `AI 分析暂时不可用（${err instanceof Error ? err.message : '网络异常'}），已自动使用本地智能规则给出推荐方案。`,
      );
    } finally {
      setAnalyzing(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    runAnalysis(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, groups.length]);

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

  const plan = useMemo<CourseDedupePlan>(() => {
    const existingIds = new Set(courses.map((c) => c.id));
    const deleteIds: string[] = [];
    const trimCourses: Array<{ id: string; weeksToRemove: number[] }> = [];

    for (const [id, act] of Object.entries(actionById)) {
      if (!existingIds.has(id) || act === 'keep') continue;
      if (act === 'delete') {
        deleteIds.push(id);
      } else if (act === 'trim') {
        const meta = overlapMetaById.get(id);
        if (meta && meta.overlapWeeks.length > 0) {
          trimCourses.push({ id, weeksToRemove: meta.overlapWeeks });
        }
      }
    }
    return { deleteIds, trimCourses };
  }, [actionById, courses, overlapMetaById]);

  const totalActionsCount = plan.deleteIds.length + plan.trimCourses.length;

  if (!open) return null;

  const cycleCourseAction = (groupCourses: CourseItem[], courseId: string) => {
    const meta = overlapMetaById.get(courseId);
    const canTrim = Boolean(meta?.canTrim);

    setActionById((prev) => {
      const cur: CourseCleanupAction = prev[courseId] || 'keep';
      let nextAct: CourseCleanupAction;
      if (canTrim) {
        nextAct = cur === 'keep' ? 'trim' : cur === 'trim' ? 'delete' : 'keep';
      } else {
        nextAct = cur === 'keep' ? 'delete' : 'keep';
      }

      // Safety guard: keep at least 1 course present on the conflicting slot
      if (nextAct !== 'keep') {
        const remainingKept = groupCourses.filter(
          (c) => c.id !== courseId && (prev[c.id] || 'keep') === 'keep',
        );
        if (remainingKept.length === 0) {
          return prev;
        }
      }

      return { ...prev, [courseId]: nextAct };
    });
  };

  const handleConfirm = () => {
    if (totalActionsCount === 0) {
      onClose();
      return;
    }
    onApplyPlan(plan);
    onClose();
  };

  const confirmLabel = (() => {
    if (plan.deleteIds.length > 0 && plan.trimCourses.length > 0) {
      return `一键清理（删 ${plan.deleteIds.length} 条 · 移出 ${plan.trimCourses.length} 门冲突周）`;
    }
    if (plan.trimCourses.length > 0) {
      return `一键清理（仅移出 ${plan.trimCourses.length} 门课的冲突周）`;
    }
    return `一键清理（删除 ${plan.deleteIds.length} 条重复）`;
  })();

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card dedupe-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={19} color="var(--primary)" />
            AI 一键课表去重
          </h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {groups.length === 0 ? (
            <div className="empty-state" style={{ padding: '44px 16px' }}>
              <CheckCircle2 size={34} color="var(--success)" />
              <h2 className="empty-title" style={{ marginTop: 8 }}>当前课表没有重复课程</h2>
              <p className="empty-desc">所有同一星期、同节次、同周次的排课都没有发现重复或撞车。</p>
            </div>
          ) : (
            <>
              <div className="dedupe-top-bar">
                <div className="dedupe-summary-text">
                  {analyzing ? (
                    <span>正在调用 {aiConfig.model} 逐组研判保留哪一条最准确...</span>
                  ) : (
                    <span>{overallSummary}</span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {hasAiApiKey(aiConfig) ? (
                    <button
                      type="button"
                      className="chip-btn active"
                      style={{ height: 30 }}
                      onClick={() => runAnalysis(true)}
                      disabled={analyzing}
                    >
                      <RefreshCw size={13} className={analyzing ? 'spin' : ''} />
                      {analyzing ? 'AI 分析中...' : '重新 AI 研判'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-text"
                      style={{ height: 30, fontSize: 12 }}
                      onClick={onOpenAiSettings}
                    >
                      配置 AI 密钥 →
                    </button>
                  )}
                </div>
              </div>

              {errorMsg && <div className="info-banner error">{errorMsg}</div>}

              <div className="dedupe-group-list">
                {groups.map((g, idx) => {
                  const wd = WEEKDAY_NAMES_MON[(g.dayOfWeek - 1) % 7];
                  const reasonInfo = reasonByGroup[g.groupId];
                  const earliestTs = Math.min(...g.courses.map((c) => Date.parse(c.createdAt) || 0));
                  const overlapLabel = formatWeeksCompact(g.overlapWeeks);
                  const hasPartialTrim = g.courses.some((c) => overlapMetaById.get(c.id)?.canTrim);

                  return (
                    <div key={g.groupId} className="dedupe-group-card">
                      <div className="dedupe-group-head">
                        <span className="dedupe-group-title">
                          第 {idx + 1} 组 · {wd} {g.periodLabel}
                          {overlapLabel ? `（仅 ${overlapLabel} 重叠）` : ''}
                        </span>
                        <span
                          className={`sq-cat-pill ${
                            g.kind === 'same_course' ? 'cat-design' : 'cat-other'
                          }`}
                        >
                          {g.kind === 'same_course' ? '同名重复' : '同时段撞车'}
                        </span>
                        <span className="dedupe-group-tip">
                          {hasPartialTrim
                            ? '点击卡片切换：保留 / 仅移出冲突周 / 删整门课'
                            : '点击卡片可切换保留/删除'}
                        </span>
                      </div>

                      <div className="dedupe-items-grid">
                        {g.courses.map((course) => {
                          const act: CourseCleanupAction = actionById[course.id] || 'keep';
                          const meta = overlapMetaById.get(course.id);
                          const isEarlier = (Date.parse(course.createdAt) || 0) <= earliestTs + 2000;
                          const trimLabel = meta ? formatWeeksCompact(meta.overlapWeeks) : '';
                          const remainingWeeksCount = meta
                            ? meta.totalWeeks - meta.overlapWeeks.length
                            : 0;

                          return (
                            <button
                              key={course.id}
                              type="button"
                              className={`dedupe-course-option ${
                                act === 'delete'
                                  ? 'to-remove'
                                  : act === 'trim'
                                    ? 'to-trim'
                                    : 'to-keep'
                              }`}
                              onClick={() => cycleCourseAction(g.courses, course.id)}
                            >
                              <div className="dedupe-option-top">
                                <span
                                  className={`dedupe-status-pill ${
                                    act === 'delete'
                                      ? 'remove'
                                      : act === 'trim'
                                        ? 'trim'
                                        : 'keep'
                                  }`}
                                >
                                  {act === 'delete' ? (
                                    <>
                                      <Trash2 size={11} />
                                      删整门课
                                    </>
                                  ) : act === 'trim' ? (
                                    <>
                                      <Scissors size={11} />
                                      仅移出 {trimLabel}
                                    </>
                                  ) : (
                                    <>
                                      <Check size={11} strokeWidth={3} />
                                      保留
                                    </>
                                  )}
                                </span>
                                <span className="dedupe-order-tag">
                                  {act === 'trim' && remainingWeeksCount > 0
                                    ? `保留其余 ${remainingWeeksCount} 周`
                                    : `${isEarlier ? '较早导入' : '较晚导入'}${
                                        course.createdAt ? ` · ${formatShortTime(course.createdAt)}` : ''
                                      }`}
                                </span>
                              </div>

                              <div className="dedupe-option-name">{course.name}</div>

                              <div className="dedupe-option-meta">
                                <span>
                                  <MapPin size={11} />
                                  {course.location || '未填教室'}
                                </span>
                                {course.teacher && (
                                  <span>
                                    <User size={11} />
                                    {course.teacher}
                                  </span>
                                )}
                                <span>
                                  <Clock size={11} />
                                  第{course.startPeriod}-{course.endPeriod}节 ·{' '}
                                  {formatCourseWeeksLabel(course)}
                                </span>
                              </div>

                              {course.notes && (
                                <div className="dedupe-option-notes">备注：{course.notes}</div>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {reasonInfo && (
                        <div className="dedupe-reason">
                          <Sparkles size={12} color="var(--primary)" style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>
                            {reasonInfo.source === 'ai' ? 'AI 建议：' : '智能判断：'}
                            {reasonInfo.text}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="modal-footer sq-footer">
          <span className="fw-hint">清理后仍可在底部提示条点击「撤销」一键恢复，同步云端。</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-text" onClick={onClose}>
              取消
            </button>
            {groups.length > 0 && (
              <button
                type="button"
                className="btn-primary"
                disabled={totalActionsCount === 0 || analyzing}
                onClick={handleConfirm}
              >
                <Trash2 size={14} />
                {confirmLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
