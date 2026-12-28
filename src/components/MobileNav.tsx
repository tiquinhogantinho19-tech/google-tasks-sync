import { useEffect, useRef, useState } from 'react';
import { BookOpen, Calendar, ListChecks } from 'lucide-react';
import type { ActiveView } from '../types';
import { playLensSettleSound, playLensSlideTick } from '../utils/uiSound';
import type { MobileDockMode } from '../utils/dockMode';
import type { AiStarOrigin, AiTransitionPhase } from './AiTransitionOverlay';
import { GeminiStarIcon } from './GeminiStarIcon';

interface MobileNavProps {
  activeView: ActiveView;
  aiPhase: AiTransitionPhase;
  dockMode: MobileDockMode;
  onSelectView: (view: ActiveView) => void;
  onOpenAi: (origin?: AiStarOrigin) => void;
}

const CORE_TABS = [
  { id: 'today' as const, label: '任务', icon: ListChecks },
  { id: 'timetable' as const, label: '课表', icon: BookOpen },
  { id: 'calendar' as const, label: '日历', icon: Calendar },
];

const UNIFIED_TABS = [
  ...CORE_TABS,
  { id: 'ai' as const, label: 'AI', icon: null },
];

function measureElementCenter(el: HTMLElement | null, fallbackSize = 20): AiStarOrigin | undefined {
  if (!el) return undefined;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  const computedColor =
    typeof window !== 'undefined' ? window.getComputedStyle(el).color : undefined;
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    size: Math.max(16, Math.min(28, Math.round(Math.min(rect.width, rect.height) || fallbackSize))),
    defaultColor: computedColor || undefined,
  };
}

export function MobileNav({
  activeView,
  aiPhase,
  dockMode,
  onSelectView,
  onOpenAi,
}: MobileNavProps) {
  const isTimetable = activeView.kind === 'smart' && activeView.id === 'timetable';
  const isCalendar = activeView.kind === 'smart' && activeView.id === 'calendar';
  const baseActiveIndex = isCalendar ? 2 : isTimetable ? 1 : 0;

  const isUnified = dockMode === 'unified';
  const tabs = isUnified ? UNIFIED_TABS : CORE_TABS;
  const tabCount = tabs.length;

  // In unified 4-tab mode: only glide the lens onto slot 3 (AI) during the opening bloom.
  // Once the AI drawer fully covers the screen ('open'), silently reset the lens to baseActiveIndex
  // with transition suppressed so exiting AI NEVER shows an awkward jump across the dock!
  const [lensAtAi, setLensAtAi] = useState(false);
  const [suppressOrbTransition, setSuppressOrbTransition] = useState(false);

  const activeIndex = isUnified && lensAtAi ? 3 : baseActiveIndex;

  const dockRef = useRef<HTMLDivElement>(null);
  const aiStarRef = useRef<HTMLSpanElement>(null);
  const [dragging, setDragging] = useState(false);
  const [dragPos, setDragPos] = useState<number>(activeIndex);
  const [stretch, setStretch] = useState<number>(0);
  const [tapPulse, setTapPulse] = useState(false);

  const dragMetaRef = useRef({
    pointerId: -1,
    startX: 0,
    lastX: 0,
    lastTime: 0,
    moved: false,
    lastTickIndex: activeIndex,
    currentPos: activeIndex,
  });
  const pulseTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!isUnified) {
      setLensAtAi(false);
      return;
    }
    if ((aiPhase === 'open' || aiPhase === 'exiting') && lensAtAi) {
      // Silently settle lens back to underlying view while full-screen AI covers the dock
      setSuppressOrbTransition(true);
      setLensAtAi(false);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setSuppressOrbTransition(false));
      });
      return () => cancelAnimationFrame(raf);
    }
    if (aiPhase === 'idle' && lensAtAi) {
      setLensAtAi(false);
    }
  }, [aiPhase, isUnified, lensAtAi]);

  useEffect(() => {
    if (!dragging) {
      setDragPos(activeIndex);
      dragMetaRef.current.currentPos = activeIndex;
      dragMetaRef.current.lastTickIndex = activeIndex;
    }
  }, [activeIndex, dragging]);

  useEffect(() => {
    return () => window.clearTimeout(pulseTimerRef.current);
  }, []);

  const launchAiFromAnchor = () => {
    const origin = measureElementCenter(aiStarRef.current, dockMode === 'split' ? 22 : 20);
    onOpenAi(origin);
  };

  const activateTabIndex = (idx: number, withSettleSound = true) => {
    const clamped = Math.max(0, Math.min(tabCount - 1, idx));
    const target = tabs[clamped];

    if (target.id === 'ai') {
      // Special Gemini launch: skip standard water-droplet sound (App plays special AI shimmer chime)
      setLensAtAi(true);
      window.clearTimeout(pulseTimerRef.current);
      setTapPulse(true);
      pulseTimerRef.current = window.setTimeout(() => setTapPulse(false), 240);
      launchAiFromAnchor();
      return;
    }

    if (withSettleSound) {
      playLensSettleSound(clamped);
    }
    if (clamped !== activeIndex) {
      window.clearTimeout(pulseTimerRef.current);
      setTapPulse(true);
      pulseTimerRef.current = window.setTimeout(() => setTapPulse(false), 260);
    }
    onSelectView({ kind: 'smart', id: target.id });
  };

  const clientXToFloatIndex = (clientX: number): number => {
    const el = dockRef.current;
    if (!el) return activeIndex;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const innerWidth = Math.max(1, rect.width - pad * 2);
    const slotWidth = innerWidth / tabCount;
    const raw = (clientX - rect.left - pad) / slotWidth - 0.5;
    if (raw < 0) return raw * 0.22;
    if (raw > tabCount - 1) {
      return tabCount - 1 + (raw - (tabCount - 1)) * 0.22;
    }
    return raw;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const el = dockRef.current;
    if (!el) return;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
    const now = performance.now();
    dragMetaRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      lastX: e.clientX,
      lastTime: now,
      moved: false,
      lastTickIndex: activeIndex,
      currentPos: activeIndex,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const meta = dragMetaRef.current;
    if (meta.pointerId !== e.pointerId) return;

    const totalDx = Math.abs(e.clientX - meta.startX);
    if (!meta.moved && totalDx > 6) {
      meta.moved = true;
      setDragging(true);
    }
    if (!meta.moved) return;

    const now = performance.now();
    const dt = Math.max(8, now - meta.lastTime);
    const velocity = Math.abs(e.clientX - meta.lastX) / dt; // px/ms
    meta.lastX = e.clientX;
    meta.lastTime = now;

    const nextPos = clientXToFloatIndex(e.clientX);
    meta.currentPos = nextPos;
    setDragPos(nextPos);
    setStretch(Math.min(0.28, velocity * 0.22));

    const nearest = Math.max(0, Math.min(tabCount - 1, Math.round(nextPos)));
    if (nearest !== meta.lastTickIndex) {
      meta.lastTickIndex = nearest;
      playLensSlideTick(nearest);
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const meta = dragMetaRef.current;
    if (meta.pointerId !== e.pointerId) return;
    meta.pointerId = -1;

    try {
      dockRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const wasDragged = meta.moved;
    setDragging(false);
    setStretch(0);

    if (cancelled) {
      setDragPos(activeIndex);
      return;
    }

    if (wasDragged) {
      const targetIndex = Math.max(0, Math.min(tabCount - 1, Math.round(meta.currentPos)));
      setDragPos(targetIndex);
      activateTabIndex(targetIndex, true);
    } else {
      const clickedIndex = Math.max(
        0,
        Math.min(tabCount - 1, Math.round(clientXToFloatIndex(e.clientX))),
      );
      setDragPos(clickedIndex);
      activateTabIndex(clickedIndex, true);
    }
  };

  const currentLensPos = dragging ? dragPos : activeIndex;
  const lensCenterPercent = ((currentLensPos + 0.5) / tabCount) * 100;
  const scaleX = dragging ? 1 + stretch : tapPulse ? 1.14 : 1;
  const scaleY = dragging ? 1 - stretch * 0.34 : tapPulse ? 0.92 : 1;
  const isAiMorphing = aiPhase === 'entering' || aiPhase === 'exiting';

  return (
    <>
      {dockMode === 'google-fab' && (
        <button
          type="button"
          className="mobile-ai-fab"
          onClick={launchAiFromAnchor}
          aria-label="打开 AI 助手"
          title="AI 助手"
        >
          <span
            ref={aiStarRef}
            data-ai-star-anchor="active"
            className={`ai-star-anchor-glyph ${isAiMorphing ? 'is-morphing' : ''}`}
          >
            <GeminiStarIcon size={22} variant="gemini" strokeWidth={1.95} />
          </span>
        </button>
      )}

      <nav className={`mobile-nav-wrap dock-mode-${dockMode}`} aria-label="底部导航">
        <div
          ref={dockRef}
          className={`lens-dock ${isUnified ? 'lens-dock-4' : 'lens-dock-3'} ${dragging ? 'is-dragging' : ''}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishPointer(e, false)}
          onPointerCancel={(e) => finishPointer(e, true)}
        >
          <div
            className={`lens-orb ${dragging ? 'dragging' : ''} ${tapPulse ? 'pulsing' : ''} ${
              suppressOrbTransition ? 'no-transition' : ''
            }`}
            style={{
              left: `calc(8px + (100% - 16px) * ${lensCenterPercent / 100})`,
              transform: `translate(-50%, -50%) scaleX(${scaleX.toFixed(3)}) scaleY(${scaleY.toFixed(3)})`,
            }}
            aria-hidden="true"
          />

          {tabs.map((item, idx) => {
            const dist = Math.abs(idx - currentLensPos);
            const proximity = Math.max(0, 1 - dist * 1.15);
            const isHighlighted = proximity > 0.45;
            const iconScale = 1 + proximity * 0.06;
            const iconLift = -proximity * 0.5;
            const isAiSlot = item.id === 'ai';
            const Icon = item.icon;

            return (
              <button
                key={item.id}
                type="button"
                className={`lens-tab-btn ${isHighlighted ? 'in-lens' : ''} ${
                  isAiSlot ? 'lens-tab-ai' : ''
                }`}
                aria-label={isAiSlot ? '打开 AI 助手' : item.label}
                aria-current={idx === activeIndex && !isAiSlot ? 'page' : undefined}
                onClick={(e) => {
                  // Assistive technology can activate without a pointer down/up pair.
                  if (e.detail === 0) activateTabIndex(idx, true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    activateTabIndex(idx, true);
                  }
                }}
              >
                <span
                  ref={isAiSlot ? aiStarRef : undefined}
                  data-ai-star-anchor={isAiSlot ? 'active' : undefined}
                  className={`lens-icon-wrap ${
                    isAiSlot && isAiMorphing ? 'is-morphing' : ''
                  }`}
                  style={{
                    transform: `translateY(${iconLift.toFixed(2)}px) scale(${iconScale.toFixed(3)})`,
                  }}
                >
                  {isAiSlot ? (
                    <GeminiStarIcon
                      size={20}
                      variant={dragging && isHighlighted ? 'gemini' : 'outline'}
                      strokeWidth={isHighlighted ? 2.2 : 1.9}
                    />
                  ) : (
                    Icon && <Icon size={20} strokeWidth={isHighlighted ? 2.3 : 1.85} />
                  )}
                </span>
                <span className="lens-tab-label">{item.label}</span>
              </button>
            );
          })}
        </div>

        {dockMode === 'split' && (
          <button
            type="button"
            className="lens-ai-orb-btn"
            onClick={launchAiFromAnchor}
            aria-label="打开 AI 助手"
            title="AI 助手"
          >
            <span
              ref={aiStarRef}
              data-ai-star-anchor="active"
              className={`ai-star-anchor-glyph ${isAiMorphing ? 'is-morphing' : ''}`}
            >
              <GeminiStarIcon size={22} variant="gemini" strokeWidth={1.95} />
            </span>
            <span className="lens-ai-orb-label">AI</span>
          </button>
        )}
      </nav>
    </>
  );
}
