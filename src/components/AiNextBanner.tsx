import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  MessageSquare,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { AiConfig, AiNextPlan } from '../types';
import type { ResolvedCourseSession } from '../utils/timetable';
import { hasAiApiKey } from '../services/aiService';

interface AiNextBannerProps {
  plan: AiNextPlan;
  loading: boolean;
  error: string | null;
  aiConfig: AiConfig;
  remainingTodayCourses: ResolvedCourseSession[];
  onRefresh: () => void;
  onOpenChat: () => void;
  onJumpTimetable: () => void;
}

export function AiNextBanner({
  plan,
  loading,
  error,
  aiConfig,
  remainingTodayCourses,
  onRefresh,
  onOpenChat,
  onJumpTimetable,
}: AiNextBannerProps) {
  // Compact by default: show only 1-line headline (+ today's unfinished classes if any); expand details on demand
  const [expanded, setExpanded] = useState(false);
  const apiReady = hasAiApiKey(aiConfig);
  const hasDetails = Boolean(plan.urgencyNote || plan.steps.length > 0);

  return (
    <section className="ai-next-card compact" aria-label="接下来提醒">
      <div className="ai-next-top">
        <div className="ai-next-main">
          <Sparkles size={15} color="var(--primary)" className="ai-next-sparkle" />
          <div className="ai-next-headline">{plan.headline}</div>
        </div>

        <div className="ai-next-actions">
          <button
            type="button"
            className="btn-text ai-ask-inline-btn"
            onClick={onOpenChat}
          >
            <MessageSquare size={13} />
            问 AI
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={onRefresh}
            disabled={loading}
            title={apiReady ? '重新分析' : '刷新建议'}
            aria-label="刷新建议"
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
          </button>
          {hasDetails && (
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={() => setExpanded((e) => !e)}
              title={expanded ? '收起详情' : '查看详情'}
              aria-label={expanded ? '收起详情' : '查看详情'}
            >
              {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
          )}
        </div>
      </div>

      {error && <div className="ai-next-error">{error}</div>}

      {remainingTodayCourses.length > 0 && (
        <div className="today-courses-strip compact">
          <span className="today-courses-mini-tag">待上 {remainingTodayCourses.length} 节</span>
          <div className="today-courses-pills">
            {remainingTodayCourses.map((s) => (
              <button
                key={s.course.id}
                type="button"
                className="today-course-chip"
                onClick={onJumpTimetable}
              >
                <span className="list-dot" style={{ width: 6, height: 6, background: s.course.color }} />
                <span>{s.startTime}</span>
                <strong>{s.course.name}</strong>
                {s.course.location && (
                  <span className="today-course-loc">{s.course.location}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {expanded && hasDetails && (
        <div className="ai-next-details">
          {plan.urgencyNote && <div className="ai-next-urgency">{plan.urgencyNote}</div>}
          {plan.steps.length > 0 && (
            <div className="ai-steps-list">
              {plan.steps.map((step, idx) => (
                <div key={`${step.title}-${idx}`} className="ai-step-item">
                  <span className={`ai-step-time ${step.kind}`}>{step.timeLabel}</span>
                  <span className="ai-step-text">
                    {step.title}
                    {step.detail ? <span className="ai-step-detail"> · {step.detail}</span> : null}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
