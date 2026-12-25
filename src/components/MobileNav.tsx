import { useEffect, useRef, useState } from 'react';
import { BookOpen, Calendar, Clock, Hourglass, List, Plus, Repeat, Star, Sun, X } from 'lucide-react';
import { REPEAT_LABELS, type ActiveView, type RepeatRule, type TaskList } from '../types';
import type { NewTaskInput } from '../hooks/useTasksApp';
import { addDaysYMD, getTodayYMD, getTomorrowYMD } from '../utils/date';
import { TagPicker } from './TagPicker';

interface MobileNavProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  onOpenDrawer: () => void;
  onOpenQuickAdd: () => void;
}

export function MobileNav({
  activeView,
  onSelectView,
  onOpenDrawer,
  onOpenQuickAdd,
}: MobileNavProps) {
  const isToday = activeView.kind === 'smart' && activeView.id === 'today';
  const isTimetable = activeView.kind === 'smart' && activeView.id === 'timetable';
  const isCalendar = activeView.kind === 'smart' && activeView.id === 'calendar';
  const isLists =
    activeView.kind === 'list' ||
    (activeView.kind === 'smart' &&
      (activeView.id === 'scheduled' || activeView.id === 'starred' || activeView.id === 'all'));

  return (
    <>
      <button
        type="button"
        className="mobile-fab"
        onClick={onOpenQuickAdd}
        aria-label="新建任务"
      >
        <Plus size={25} strokeWidth={2.4} />
      </button>

      <nav className="mobile-nav" aria-label="底部导航">
        <button
          type="button"
          className={`mobile-nav-btn ${isToday ? 'active' : ''}`}
          onClick={() => onSelectView({ kind: 'smart', id: 'today' })}
        >
          <span className="mobile-nav-pill">
            <Sun size={20} />
          </span>
          <span>今日</span>
        </button>

        <button
          type="button"
          className={`mobile-nav-btn ${isTimetable ? 'active' : ''}`}
          onClick={() => onSelectView({ kind: 'smart', id: 'timetable' })}
        >
          <span className="mobile-nav-pill">
            <BookOpen size={20} />
          </span>
          <span>课表</span>
        </button>

        <button
          type="button"
          className={`mobile-nav-btn ${isCalendar ? 'active' : ''}`}
          onClick={() => onSelectView({ kind: 'smart', id: 'calendar' })}
        >
          <span className="mobile-nav-pill">
            <Calendar size={20} />
          </span>
          <span>日历</span>
        </button>

        <button
          type="button"
          className={`mobile-nav-btn ${isLists ? 'active' : ''}`}
          onClick={onOpenDrawer}
        >
          <span className="mobile-nav-pill">
            <List size={20} />
          </span>
          <span>清单</span>
        </button>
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
            <span className="detail-sub-label">标签</span>
            <TagPicker
              mode="inline"
              selectedTags={tags}
              availableTags={availableTags}
              onChange={setTags}
              onCreateCustomTag={onCreateCustomTag}
            />
          </div>

          <div className="detail-row-inputs">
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
