import { useEffect, useRef, useState } from 'react';
import { BookOpen, Calendar, Clock, Hourglass, MapPin, Plus, Repeat, Star, Sun, X } from 'lucide-react';
import {
  REPEAT_LABELS,
  type ActiveView,
  type RepeatRule,
  type TaskList,
} from '../types';
import type { NewTaskInput } from '../hooks/useTasksApp';
import { addDaysYMD, getTodayYMD, getTomorrowYMD } from '../utils/date';
import { playLensSettleSound, playLensSlideTick } from '../utils/uiSound';
import type { MobileDockMode } from '../utils/dockMode';
import type { AiStarOrigin, AiTransitionPhase } from './AiTransitionOverlay';
import { GeminiStarIcon } from './GeminiStarIcon';
import { TagPicker } from './TagPicker';

interface MobileNavProps {
  activeView: ActiveView;
  aiPhase: AiTransitionPhase;
  dockMode: MobileDockMode;
  onSelectView: (view: ActiveView) => void;
  onOpenAi: (origin?: AiStarOrigin) => void;
  onOpenQuickAdd: () => void;
}

const CORE_TABS = [
  { id: 'today' as const, label: '今日', icon: Sun },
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
  onOpenQuickAdd,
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
          className={`mobile-ai-fab ${isTimetable ? 'solo-slot' : ''}`}
          onClick={launchAiFromAnchor}
          aria-label="打开 AI 助手"
          title="AI 助手"
        >
          <span
            ref={aiStarRef}
            data-ai-star-anchor="active"
            className={`ai-star-anchor-glyph ${isAiMorphing ? 'is-morphing' : ''}`}
          >
            <GeminiStarIcon size={22} variant="outline" strokeWidth={1.95} />
          </span>
        </button>
      )}

      {!isTimetable && (
        <button
          type="button"
          className="mobile-fab"
          onClick={onOpenQuickAdd}
          aria-label="新建任务"
        >
          <Plus size={25} strokeWidth={2.4} />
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
          {/* Floating Liquid-Glass Magnifying Lens Orb */}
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
            const iconScale = 1 + proximity * 0.24;
            const iconLift = -proximity * 1.5;
            const isAiSlot = item.id === 'ai';
            const Icon = item.icon;

            return (
              <button
                key={item.id}
                type="button"
                className={`lens-tab-btn ${isHighlighted ? 'in-lens' : ''} ${
                  isAiSlot ? 'lens-tab-ai' : ''
                }`}
                aria-label={item.label}
                aria-current={idx === activeIndex && !isAiSlot ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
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
              <GeminiStarIcon size={22} variant="outline" strokeWidth={1.95} />
            </span>
            <span className="lens-ai-orb-label">AI</span>
          </button>
        )}
      </nav>
    </>
  );
}

interface QuickAddSheetProps {
  open: boolean;
  lists: TaskList[];
  availableTags: string[];
  defaultListId: string;
  defaultDueDate: string | null;
  defaultStarred?: boolean;
  onCreateCustomTag: (tagName: string) => void;
  onClose: () => void;
  onAdd: (input: NewTaskInput) => void;
}

export function QuickAddSheet({
  open,
  lists,
  availableTags,
  defaultListId,
  defaultDueDate,
  defaultStarred = false,
  onCreateCustomTag,
  onClose,
  onAdd,
}: QuickAddSheetProps) {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [location, setLocation] = useState('');
  const [isWindowMode, setIsWindowMode] = useState(false);
  const [startDate, setStartDate] = useState<string>('');
  const [startTime, setStartTime] = useState<string>('08:00');
  const [dueDate, setDueDate] = useState<string>(defaultDueDate || '');
  const [dueTime, setDueTime] = useState<string>('');
  const [tags, setTags] = useState<string[]>([]);
  const [repeatRule, setRepeatRule] = useState<RepeatRule>('none');
  const [listId, setListId] = useState<string>(defaultListId);
  const [isStarred, setIsStarred] = useState<boolean>(defaultStarred);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setNotes('');
    setLocation('');
    setIsWindowMode(false);
    setStartDate('');
    setStartTime('08:00');
    setDueDate(defaultDueDate || '');
    setDueTime('');
    setTags([]);
    setRepeatRule('none');
    setListId(defaultListId);
    setIsStarred(defaultStarred);
    setTimeout(() => inputRef.current?.focus(), 60);
  }, [open, defaultDueDate, defaultListId, defaultStarred]);

  if (!open) return null;

  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();

  const toggleWindowMode = () => {
    setIsWindowMode((prev) => {
      const next = !prev;
      if (next) {
        const s = startDate || defaultDueDate || today;
        setStartDate(s);
        if (!dueDate || dueDate < s) setDueDate(addDaysYMD(s, 3));
        if (!dueTime) setDueTime('23:59');
        setTags((cur) => (cur.length === 0 ? ['限时任务'] : cur));
      } else {
        setStartDate('');
        setTags((cur) => (cur[0] === '限时任务' ? [] : cur));
      }
      return next;
    });
  };

  const submit = () => {
    if (!title.trim()) return;
    const effStart = isWindowMode && startDate ? startDate : null;
    const effDue = dueDate || (effStart ? addDaysYMD(effStart, 1) : null);
    onAdd({
      title,
      notes,
      location,
      listId,
      startDate: effStart,
      startTime: effStart && startTime ? startTime : null,
      dueDate: effDue,
      dueTime: effDue && dueTime ? dueTime : null,
      tags,
      repeatRule,
      isStarred,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop sheet-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card sheet-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">新建日程任务</h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          <input
            ref={inputRef}
            type="text"
            className="field-control"
            style={{ height: 44, fontSize: 15 }}
            placeholder="准备做什么？"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />

          <textarea
            rows={2}
            className="detail-notes-input"
            style={{ minHeight: 62 }}
            placeholder="备注（可选）..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />

          <div className="quick-chips">
            <button
              type="button"
              className={`chip-btn ${isWindowMode ? 'active' : ''}`}
              onClick={toggleWindowMode}
            >
              <Hourglass size={13} />
              限时窗口
            </button>
            {!isWindowMode && (
              <>
                <button
                  type="button"
                  className={`chip-btn ${dueDate === today ? 'active' : ''}`}
                  onClick={() => setDueDate(dueDate === today ? '' : today)}
                >
                  <Calendar size={13} />
                  今天
                </button>
                <button
                  type="button"
                  className={`chip-btn ${dueDate === tomorrow ? 'active' : ''}`}
                  onClick={() => setDueDate(dueDate === tomorrow ? '' : tomorrow)}
                >
                  明天
                </button>
              </>
            )}
            <button
              type="button"
              className={`chip-btn ${isStarred ? 'star-on' : ''}`}
              onClick={() => setIsStarred((s) => !s)}
            >
              <Star size={13} fill={isStarred ? 'currentColor' : 'none'} />
              重要星标
            </button>
          </div>

          {isWindowMode && (
            <div className="detail-window-block">
              <span className="detail-sub-label">开始开放</span>
              <div className="detail-row-inputs">
                <input
                  type="date"
                  className="field-control"
                  value={startDate}
                  onChange={(e) => {
                    const nextS = e.target.value;
                    setStartDate(nextS);
                    if (nextS && (!dueDate || dueDate < nextS)) setDueDate(addDaysYMD(nextS, 2));
                  }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Clock size={14} color="var(--text-muted)" />
                  <input
                    type="time"
                    className="field-control"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}

          {isWindowMode && <span className="detail-sub-label">最晚截止</span>}
          <div className="detail-row-inputs">
            <input
              type="date"
              className="field-control"
              min={isWindowMode && startDate ? startDate : undefined}
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Clock size={14} color="var(--text-muted)" />
              <input
                type="time"
                className="field-control"
                disabled={!dueDate}
                value={dueTime}
                onChange={(e) => setDueTime(e.target.value)}
              />
            </div>
          </div>

          <div className="detail-field">
            <span className="detail-sub-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <MapPin size={12} />
              地点 / 考场（可选）
            </span>
            <input
              type="text"
              className="field-control"
              placeholder="例如：教3-204、机房B302、学习通..."
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />
          </div>

          <div className="detail-field">
            <span className="detail-sub-label">标签</span>
            <TagPicker
              mode="inline"
              selectedTags={tags}
              availableTags={availableTags}
              onChange={setTags}
              onCreateCustomTag={onCreateCustomTag}
            />
          </div>

          <div
            className="detail-row-inputs"
            style={lists.length <= 1 ? { gridTemplateColumns: '1fr' } : undefined}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Repeat size={14} color="var(--text-muted)" />
              <select
                className="field-control"
                value={repeatRule}
                onChange={(e) => setRepeatRule(e.target.value as RepeatRule)}
              >
                {(Object.keys(REPEAT_LABELS) as RepeatRule[]).map((rule) => (
                  <option key={rule} value={rule}>
                    {REPEAT_LABELS[rule]}
                  </option>
                ))}
              </select>
            </div>

            {lists.length > 1 && (
              <select
                className="field-control"
                value={listId}
                onChange={(e) => setListId(e.target.value)}
              >
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-text" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn-primary" disabled={!title.trim()} onClick={submit}>
            保存任务
          </button>
        </div>
      </div>
    </div>
  );
}
