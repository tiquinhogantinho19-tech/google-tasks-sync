import { useEffect, useRef, useState } from 'react';
import { Calendar, Clock, Hourglass, Plus, Repeat, Star } from 'lucide-react';
import { REPEAT_LABELS, type RepeatRule, type TaskList } from '../types';
import type { NewTaskInput } from '../hooks/useTasksApp';
import { addDaysYMD, getTodayYMD, getTomorrowYMD } from '../utils/date';
import { TagPicker } from './TagPicker';

interface QuickAddBarProps {
  lists: TaskList[];
  availableTags: string[];
  defaultListId: string;
  defaultDueDate?: string | null;
  defaultStarred?: boolean;
  defaultTags?: string[];
  focusTrigger: number;
  onCreateCustomTag: (tagName: string) => void;
  onAdd: (input: NewTaskInput) => void;
}

export function QuickAddBar({
  lists,
  availableTags,
  defaultListId,
  defaultDueDate = null,
  defaultStarred = false,
  defaultTags = [],
  focusTrigger,
  onCreateCustomTag,
  onAdd,
}: QuickAddBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [isWindowMode, setIsWindowMode] = useState(false);
  const [startDate, setStartDate] = useState<string>('');
  const [startTime, setStartTime] = useState<string>('08:00');
  const [dueDate, setDueDate] = useState<string>(defaultDueDate || '');
  const [dueTime, setDueTime] = useState<string>('');
  const [tags, setTags] = useState<string[]>(defaultTags);
  const [repeatRule, setRepeatRule] = useState<RepeatRule>('none');
  const [listId, setListId] = useState<string>(defaultListId);
  const [isStarred, setIsStarred] = useState<boolean>(defaultStarred);

  const inputRef = useRef<HTMLInputElement>(null);

  const defaultTagsKey = defaultTags.join('|');
  useEffect(() => {
    setTags(defaultTags);
  }, [defaultTagsKey]);

  useEffect(() => {
    setListId(defaultListId);
  }, [defaultListId]);

  useEffect(() => {
    setDueDate(defaultDueDate || '');
  }, [defaultDueDate]);

  useEffect(() => {
    setIsStarred(defaultStarred);
  }, [defaultStarred]);

  useEffect(() => {
    if (focusTrigger > 0) {
      setExpanded(true);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [focusTrigger]);

  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();

  const toggleWindowMode = () => {
    setIsWindowMode((prev) => {
      const next = !prev;
      if (next) {
        const s = startDate || today;
        setStartDate(s);
        if (!startTime) setStartTime('08:00');
        if (!dueDate || dueDate < s) {
          setDueDate(addDaysYMD(s, 3));
        }
        if (!dueTime) setDueTime('23:59');
        setTags((cur) => (cur.length === 0 ? ['限时任务'] : cur));
      } else {
        setStartDate('');
        setTags((cur) => (cur[0] === '限时任务' ? [] : cur));
      }
      return next;
    });
  };

  const handleSubmit = () => {
    if (!title.trim()) return;
    const effectiveStartDate = isWindowMode && startDate ? startDate : null;
    const effectiveDueDate = dueDate || (effectiveStartDate ? addDaysYMD(effectiveStartDate, 1) : null);
    onAdd({
      title,
      notes,
      listId,
      startDate: effectiveStartDate,
      startTime: effectiveStartDate && startTime ? startTime : null,
      dueDate: effectiveDueDate,
      dueTime: effectiveDueDate && dueTime ? dueTime : null,
      tags,
      repeatRule,
      isStarred,
    });
    setTitle('');
    setNotes('');
    setIsWindowMode(false);
    setStartDate('');
    setStartTime('08:00');
    setDueTime('');
    setTags(defaultTags);
    setRepeatRule('none');
    setDueDate(defaultDueDate || '');
    setIsStarred(defaultStarred);
    inputRef.current?.focus();
  };

  if (!expanded) {
    return (
      <div className="quick-add desktop-quick-add">
        <button
          type="button"
          className="quick-add-collapsed"
          onClick={() => {
            setExpanded(true);
            setTimeout(() => inputRef.current?.focus(), 20);
          }}
        >
          <span className="quick-add-collapsed-left">
            <Plus size={18} strokeWidth={2.2} />
            <span>添加任务</span>
          </span>
          <span className="quick-add-kbd" aria-hidden="true">
            N
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="quick-add expanded desktop-quick-add">
      <div className="quick-add-body">
        <input
          ref={inputRef}
          type="text"
          className="quick-add-input"
          placeholder="准备做什么？例如：今晚 8 点复习 MySQL 索引"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            } else if (e.key === 'Escape') {
              setExpanded(false);
            }
          }}
        />
        <textarea
          rows={1}
          className="quick-add-notes"
          placeholder={
            isWindowMode
              ? '备注（如：学习通线上考、限时 90 分钟、任意时间进入完成即可）...'
              : '添加备注（可选）...'
          }
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        {isWindowMode && (
          <div className="window-range-bar">
            <div className="window-range-group">
              <span className="window-range-tag">开始开放</span>
              <input
                type="date"
                className="chip-input"
                value={startDate}
                onChange={(e) => {
                  const nextS = e.target.value;
                  setStartDate(nextS);
                  if (nextS && (!dueDate || dueDate < nextS)) {
                    setDueDate(addDaysYMD(nextS, 2));
                  }
                }}
                aria-label="开始日期"
              />
              <input
                type="time"
                className="chip-input"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                aria-label="开始时间"
              />
            </div>
            <span className="window-range-arrow">→</span>
            <div className="window-range-group">
              <span className="window-range-tag">最晚截止</span>
              <input
                type="date"
                className="chip-input"
                value={dueDate}
                min={startDate || undefined}
                onChange={(e) => setDueDate(e.target.value)}
                aria-label="截止日期"
              />
              <input
                type="time"
                className="chip-input"
                value={dueTime}
                onChange={(e) => setDueTime(e.target.value)}
                aria-label="截止时间"
              />
            </div>
          </div>
        )}

        <div className="quick-add-footer">
          <div className="quick-chips">
            <TagPicker
              mode="popover"
              selectedTags={tags}
              availableTags={availableTags}
              onChange={setTags}
              onCreateCustomTag={onCreateCustomTag}
            />
            <button
              type="button"
              className={`chip-btn ${isWindowMode ? 'active' : ''}`}
              onClick={toggleWindowMode}
              title="设置开始~截止开放时段，适合限时线上考试或区间内完成的任务"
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
                <input
                  type="date"
                  className="chip-input"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  aria-label="选择截止日期"
                  title="选择截止日期"
                />
                {dueDate && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Clock size={13} color="var(--text-muted)" />
                    <input
                      type="time"
                      className="chip-input"
                      value={dueTime}
                      onChange={(e) => setDueTime(e.target.value)}
                      aria-label="选择截止时间"
                      title="选择截止时间（可选）"
                    />
                  </label>
                )}
              </>
            )}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Repeat size={13} color="var(--text-muted)" />
              <select
                className="chip-input"
                value={repeatRule}
                onChange={(e) => setRepeatRule(e.target.value as RepeatRule)}
                aria-label="重复周期"
              >
                {(Object.keys(REPEAT_LABELS) as RepeatRule[]).map((rule) => (
                  <option key={rule} value={rule}>
                    {REPEAT_LABELS[rule]}
                  </option>
                ))}
              </select>
            </label>
            {lists.length > 1 && (
              <select
                className="chip-input"
                value={listId}
                onChange={(e) => setListId(e.target.value)}
                aria-label="所属列表"
              >
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className={`chip-btn ${isStarred ? 'star-on' : ''}`}
              onClick={() => setIsStarred((s) => !s)}
              title="标记星标"
            >
              <Star size={13} fill={isStarred ? 'currentColor' : 'none'} />
              星标
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button type="button" className="btn-text" onClick={() => setExpanded(false)}>
              取消
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={!title.trim()}
              onClick={handleSubmit}
            >
              添加
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
