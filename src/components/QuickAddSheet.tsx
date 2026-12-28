import { useEffect, useRef, useState } from 'react';
import { Calendar, ChevronDown, Hourglass, Star } from 'lucide-react';
import { REPEAT_LABELS, type RepeatRule, type TaskList } from '../types';
import type { NewTaskInput } from '../hooks/useTasksApp';
import { addDaysYMD, getTodayYMD, getTomorrowYMD, isTimeWindowTask } from '../utils/date';
import { TagPicker } from './TagPicker';

interface QuickAddSheetProps {
  open: boolean;
  lists: TaskList[];
  availableTags: string[];
  defaultListId: string;
  defaultDueDate: string | null;
  defaultStarred?: boolean;
  defaultTag: string;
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
  defaultTag,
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
    setTags(defaultTag ? [defaultTag] : []);
    setRepeatRule('none');
    setListId(defaultListId);
    setIsStarred(defaultStarred);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [open, defaultDueDate, defaultListId, defaultStarred, defaultTag]);

  if (!open) return null;

  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();

  const toggleWindowMode = () => {
    setIsWindowMode(!isWindowMode);
    if (isWindowMode) {
      setStartDate('');
      if (tags[0] === '限时任务' && !defaultTag) setTags([]);
      return;
    }
    const start = dueDate || defaultDueDate || today;
    setStartDate(start);
    if (!dueDate) setDueDate(addDaysYMD(start, 3));
    if (!dueTime) setDueTime('23:59');
    if (!tags.length) setTags(['限时任务']);
  };

  const windowError = !isWindowMode ? '' : !startDate || !dueDate
    ? '请选择开始和截止日期'
    : isTimeWindowTask({ startDate, startTime, dueDate, dueTime }) ? '' : '截止时间不能早于开始时间';
  const canSave = Boolean(title.trim()) && !windowError;

  const submit = () => {
    if (!canSave) return;
    onAdd({
      title,
      notes,
      location,
      listId,
      startDate: isWindowMode ? startDate : null,
      startTime: isWindowMode && startTime ? startTime : null,
      dueDate: dueDate || null,
      dueTime: dueDate && dueTime ? dueTime : null,
      tags,
      repeatRule,
      isStarred,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop sheet-backdrop" role="dialog" aria-modal="true"
      aria-labelledby="new-task-heading" onClick={onClose}>
      <div className="modal-card sheet-card task-composer" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="new-task-heading" className="modal-title">新建任务</h3>
          <button type="button" className={`icon-btn ${isStarred ? 'starred' : ''}`}
            aria-pressed={isStarred} aria-label="星标" onClick={() => setIsStarred(s => !s)}>
            <Star size={19} fill={isStarred ? 'currentColor' : 'none'} />
          </button>
        </div>
        <div className="modal-body">
          <input ref={inputRef} type="text" className="composer-title" aria-label="任务名称"
            placeholder="准备做什么？" value={title} onChange={e => setTitle(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                submit();
              }
            }} />
          <textarea rows={2} className="composer-notes" placeholder="添加备注" aria-label="备注"
            value={notes} onChange={e => setNotes(e.target.value)} />
          <div className="quick-chips">
            {!isWindowMode && (
              <>
                <button type="button" className={`chip-btn ${dueDate === today ? 'active' : ''}`}
                  aria-pressed={dueDate === today} onClick={() => setDueDate(dueDate === today ? '' : today)}>
                  <Calendar size={14} />今天
                </button>
                <button type="button" className={`chip-btn ${dueDate === tomorrow ? 'active' : ''}`}
                  aria-pressed={dueDate === tomorrow} onClick={() => setDueDate(dueDate === tomorrow ? '' : tomorrow)}>
                  明天
                </button>
              </>
            )}
            <button type="button" className={`chip-btn ${isWindowMode ? 'active' : ''}`}
              aria-pressed={isWindowMode} onClick={toggleWindowMode}>
              <Hourglass size={14} />限时任务
            </button>
          </div>
          {isWindowMode && (
            <>
              <span className="detail-sub-label">开始</span>
              <div className="detail-row-inputs">
                <input type="date" className="field-control" aria-label="开始日期" value={startDate}
                  onChange={e => {
                    const next = e.target.value;
                    setStartDate(next);
                    if (next && (!dueDate || dueDate < next)) setDueDate(addDaysYMD(next, 2));
                  }} />
                <input type="time" className="field-control" aria-label="开始时间"
                  value={startTime} onChange={e => setStartTime(e.target.value)} />
              </div>
              <span className="detail-sub-label">截止</span>
            </>
          )}
          <div className="detail-row-inputs">
            <input type="date" className="field-control" aria-label="截止日期"
              min={isWindowMode && startDate ? startDate : undefined} value={dueDate}
              onChange={e => setDueDate(e.target.value)} />
            <input type="time" className="field-control" aria-label="截止时间" disabled={!dueDate}
              value={dueTime} onChange={e => setDueTime(e.target.value)} />
          </div>
          {windowError && <span className="composer-error" role="alert">{windowError}</span>}
          <details className="settings-section composer-details">
            <summary>更多选项<ChevronDown size={16} /></summary>
            <div className="settings-fields">
              <input type="text" className="field-control" placeholder="地点或考场" aria-label="地点或考场"
                value={location} onChange={e => setLocation(e.target.value)} />
              <div className="detail-row-inputs">
                <select className="field-control" aria-label="重复周期" value={repeatRule}
                  onChange={e => setRepeatRule(e.target.value as RepeatRule)}>
                  {(Object.keys(REPEAT_LABELS) as RepeatRule[]).map(rule => (
                    <option key={rule} value={rule}>{REPEAT_LABELS[rule]}</option>
                  ))}
                </select>
                <select className="field-control" aria-label="所属列表" value={listId}
                  onChange={e => setListId(e.target.value)}>
                  {lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
                </select>
              </div>
              <TagPicker selectedTags={tags} availableTags={availableTags}
                onChange={setTags} onCreateCustomTag={onCreateCustomTag} />
            </div>
          </details>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-text" onClick={onClose}>取消</button>
          <button type="button" className="btn-primary" disabled={!canSave} onClick={submit}>保存</button>
        </div>
      </div>
    </div>
  );
}
