import { useId, type CSSProperties } from 'react';
import { GEMINI_STAR_PATH } from './GeminiStarIcon';

export type AiTransitionPhase = 'idle' | 'entering' | 'open' | 'exiting';

export interface AiStarOrigin {
  x: number;
  y: number;
  size: number;
  defaultColor?: string;
}

interface AiTransitionOverlayProps {
  phase: AiTransitionPhase;
  origin: AiStarOrigin;
  /** Key incremented on each enter/exit so CSS keyframes restart cleanly */
  runId: number;
}

/**
 * Ultra-smooth 2-layer GPU-composited Google Gemini 4-point star enter & reverse exit overlay.
 *
 * Why 2 layers + solid curtain hold:
 * - Only animates pure compositor properties (`transform` on a single 200px SVG star,
 *   `opacity` on a solid-color curtain) — zero scaled radial gradients, zero backdrop-filter,
 *   zero mid-flight DOM layout stutter on Android WebView.
 * - During the brief solid-blue hold window (entering 265..345ms / exiting 135..200ms),
 *   App.tsx mounts/unmounts AiAssistantDrawer invisibly behind the opaque curtain so
 *   the star's expansion and contraction run with the JS main thread 100% idle.
 */
export function AiTransitionOverlay({ phase, origin, runId }: AiTransitionOverlayProps) {
  const reactId = useId();
  if (phase !== 'entering' && phase !== 'exiting') return null;

  const gradId = `ai-fx-grad-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}-${runId}`;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 844;

  // Farthest viewport corner distance from the AI icon center
  const maxDx = Math.max(origin.x, vw - origin.x);
  const maxDy = Math.max(origin.y, vh - origin.y);
  const maxDist = Math.hypot(maxDx, maxDy);

  // Base star SVG box is 200x200 (star spans 166.7px tip-to-tip, arm radius = 83.3px).
  // Starting at scale(origin.size / 200) matches the resting 20px icon pixel-for-pixel,
  // and peak scale ~10x keeps GPU texture allocation small while sweeping past all edges.
  const startScale = Math.max(0.075, Math.min(0.18, origin.size / 200));
  const starPeakScale = Math.max(9.2, Math.min(18, (maxDist * 1.18) / 83));

  const vars = {
    '--ai-ox': `${origin.x.toFixed(1)}px`,
    '--ai-oy': `${origin.y.toFixed(1)}px`,
    '--ai-star-start': startScale.toFixed(4),
    '--ai-star-pop': (startScale * 1.38).toFixed(4),
    '--ai-star-peak': starPeakScale.toFixed(2),
    '--ai-star-default-color': origin.defaultColor || 'var(--text-secondary)',
  } as CSSProperties;

  return (
    <div
      key={`${phase}-${runId}`}
      className={`ai-fx-overlay phase-${phase}`}
      style={vars}
      aria-hidden="true"
    >
      {/* Layer 1: Pure GPU alpha-only solid Gemini Blue curtain */}
      <div className="ai-fx-curtain" />

      {/* Layer 2: Crisp 4-point Gemini star morphing icon <-> blue full screen */}
      <div className="ai-fx-star-anchor">
        <svg className="ai-fx-star-svg" viewBox="0 0 24 24" fill="none">
          <defs>
            <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#6ea8ff" />
              <stop offset="48%" stopColor="#1a73e8" />
              <stop offset="100%" stopColor="#0b57d0" />
            </linearGradient>
          </defs>
          <path
            className="ai-fx-star-default"
            d={GEMINI_STAR_PATH}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.95"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <path
            className="ai-fx-star-blue"
            d={GEMINI_STAR_PATH}
            fill={`url(#${gradId})`}
          />
        </svg>
      </div>
    </div>
  );
}
