import { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  Clock,
  Folder,
  Hourglass,
  ListChecks,
  Plus,
  Repeat,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { REPEAT_LABELS, type RepeatRule, type Subtask, type TaskItem, type TaskList } from '../types';
import {
  addDaysYMD,
  getNextMondayYMD,
  getTaskWindowInfo,
  getTodayYMD,
  getTomorrowYMD,
} from '../utils/date';
import { TagPicker } from './TagPicker';

interface TaskDetailPanelProps {
  task: TaskItem;
  subtasks: Subtask[];
  lists: TaskList[];
  availableTags: string[];
  onClose: () => void;
  onUpdateTask: (taskId: string, patch: Partial<Omit<TaskItem, 'id' | 'createdAt'>>) => void;
  onCreateCustomTag: (tagName: string) => void;
  onDeleteCustomTag: (tagName: string) => void;
  onToggleComplete: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onAddSubtask: (taskId: string, title: string) => void;
  onUpdateSubtask: (subtaskId: string, patch: Partial<Pick<Subtask, 'title' | 'isCompleted'>>) => void;
  onDeleteSubtask: (subtaskId: string) => void;
}

export function TaskDetailPanel({
  task,
  subtasks,
  lists,
  availableTags,
  onClose,
  onUpdateTask,
  onCreateCustomTag,
  onDeleteCustomTag,
  onToggleComplete,
  onDeleteTask,
  onAddSubtask,
  onUpdateSubtask,
  onDeleteSubtask,
}: TaskDetailPanelProps) {
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.notes);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');

  useEffect(() => {
    setTitle(task.title);
    setNotes(task.notes);
  }, [task.id, task.title, task.notes]);

  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();
  const nextMonday = getNextMondayYMD();
  const hasStartWindow = Boolean(task.startDate);
  const win = getTaskWindowInfo(task);

  const toggleStartWindow = () => {
    if (hasStartWindow) {
      onUpdateTask(task.id, { startDate: null, startTime: null });
    } else {
      const s = today;
      const d = task.dueDate && task.dueDate >= s ? task.dueDate : addDaysYMD(s, 3);
      onUpdateTask(task.id, {
        startDate: s,
        startTime: task.startTime || '08:00',
        dueDate: d,
        dueTime: task.dueTime || '23:59',
      });
    }
  };

  const commitTitle = () => {
    const trimmed = title.trim();
    if (trimmed && trimmed !== task.title) {
      onUpdateTask(task.id, { title: trimmed });
    } else if (!trimmed) {
      setTitle(task.title);
    }
  };

  const commitNotes = () => {
    if (notes !== task.notes) {
      onUpdateTask(task.id, { notes });
    }
  };

  const handleAddSub = () => {
    if (!newSubtaskTitle.trim()) return;
    onAddSubtask(task.id, newSubtaskTitle);
    setNewSubtaskTitle('');
  };

  return (
    <aside className="detail-panel" aria-label="任务详情">
      <div className="detail-header">
        <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--text-secondary)' }}>
          日程详情
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className={`icon-btn icon-btn-sm ${task.isStarred ? '' : ''}`}
            style={{ color: task.isStarred ? 'var(--star-active)' : undefined }}
            onClick={() => onUpdateTask(task.id, { isStarred: !task.isStarred })}
            title={task.isStarred ? '取消星标' : '标记星标'}
            aria-label="星标"
          >
            <Star size={17} fill={task.isStarred ? 'currentColor' : 'none'} />
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 34, height: 34 }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }}
            aria-label="关闭详情面板"
            title="关闭 (Esc)"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="detail-body">
        <div className="detail-title-row">
          <button
            type="button"
            className={`task-check ${task.isCompleted ? 'checked' : ''}`}
            style={{ marginTop: 4 }}
            onClick={() => onToggleComplete(task.id)}
            aria-label={task.isCompleted ? '标记为未完成' : '标记为已完成'}
          >
            <Check size={13} strokeWidth={3} />
          </button>
          <textarea
            rows={2}
            className="detail-title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                (e.target as HTMLTextAreaElement).blur();
              }
            }}
            placeholder="任务标题"
          />
        </div>

        <textarea
          className="detail-notes-input"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={commitNotes}
          placeholder="添加详细备注、链接或会议纪要..."
        />

        <div className="detail-field">
          <div className="detail-label-row">
            <div className="detail-label">
              {hasStartWindow ? <Hourglass size={13} /> : <Calendar size={13} />}
              {hasStartWindow ? '限时开放窗口（期间完成即可）' : '截止日期与时间'}
            </div>
            <button
              type="button"
              className={`chip-btn ${hasStartWindow ? 'active' : ''}`}
              style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
              onClick={toggleStartWindow}
              title="开启后可设置开始开放时间与最晚截止时间"
            >
              <Hourglass size={11} />
              {hasStartWindow ? '取消窗口' : '设为限时窗口'}
            </button>
          </div>

          {win.isWindow && !task.isCompleted && (
            <div className={`detail-window-banner ${win.phase}`}>
              <div className="detail-window-banner-top">
                <strong>{win.badgeText}</strong>
                <span>{win.rangeLabel}</span>
              </div>
              {(win.phase === 'open' || win.phase === 'ending_soon') && (
                <div className="window-progress-track">
                  <div
                    className={`window-progress-fill ${win.phase === 'ending_soon' ? 'urgent' : ''}`}
                    style={{ width: `${win.progressPercent}%` }}
                  />
                </div>
              )}
            </div>
          )}

          {hasStartWindow && (
            <div className="detail-window-block">
              <span className="detail-sub-label">开始开放</span>
              <div className="detail-row-inputs">
                <input
                  type="date"
                  className="field-control"
                  value={task.startDate || ''}
                  onChange={(e) => {
                    const nextStart = e.target.value || null;
                    const patch: Partial<TaskItem> = { startDate: nextStart };
                    if (nextStart && task.dueDate && task.dueDate < nextStart) {
                      patch.dueDate = addDaysYMD(nextStart, 2);
                    }
                    onUpdateTask(task.id, patch);
                  }}
                />
                <input
                  type="time"
                  className="field-control"
                  disabled={!task.startDate}
                  value={task.startTime || ''}
                  onChange={(e) =>
                    onUpdateTask(task.id, { startTime: e.target.value ? e.target.value : null })
                  }
                />
              </div>
            </div>
          )}

          {!hasStartWindow && (
            <div className="quick-chips">
              <button
                type="button"
                className={`chip-btn ${task.dueDate === today ? 'active' : ''}`}
                onClick={() => onUpdateTask(task.id, { dueDate: today })}
              >
                今天
              </button>
              <button
                type="button"
                className={`chip-btn ${task.dueDate === tomorrow ? 'active' : ''}`}
                onClick={() => onUpdateTask(task.id, { dueDate: tomorrow })}
              >
                明天
              </button>
              <button
                type="button"
                className={`chip-btn ${task.dueDate === nextMonday ? 'active' : ''}`}
                onClick={() => onUpdateTask(task.id, { dueDate: nextMonday })}
              >
                下周一
              </button>
              {task.dueDate && (
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => onUpdateTask(task.id, { dueDate: null, dueTime: null })}
                >
                  清除
                </button>
              )}
            </div>
          )}

          {hasStartWindow && <span className="detail-sub-label">最晚截止</span>}
          <div className="detail-row-inputs">
            <input
              type="date"
              className="field-control"
              min={hasStartWindow && task.startDate ? task.startDate : undefined}
              value={task.dueDate || ''}
              onChange={(e) =>
                onUpdateTask(task.id, { dueDate: e.target.value ? e.target.value : null })
              }
            />
            <div style={{ position: 'relative' }}>
              <input
                type="time"
                className="field-control"
                disabled={!task.dueDate}
                value={task.dueTime || ''}
                onChange={(e) =>
                  onUpdateTask(task.id, { dueTime: e.target.value ? e.target.value : null })
                }
                title={task.dueDate ? '设置时间（可选）' : '请先选择日期'}
              />
            </div>
          </div>
        </div>

        <div className="detail-field">
          <div className="detail-label">
            <Tag size={13} />
            标签
          </div>
          <TagPicker
            mode="inline"
            selectedTags={task.tags || []}
            availableTags={availableTags}
            onChange={(nextTags) => onUpdateTask(task.id, { tags: nextTags })}
            onCreateCustomTag={onCreateCustomTag}
            onDeleteCustomTag={onDeleteCustomTag}
          />
        </div>

        <div className="detail-row-inputs">
          <div className="detail-field">
            <label className="detail-label" htmlFor="detail-repeat">
              <Repeat size={13} />
              重复周期
            </label>
            <select
              id="detail-repeat"
              className="field-control"
              value={task.repeatRule}
              onChange={(e) => onUpdateTask(task.id, { repeatRule: e.target.value as RepeatRule })}
            >
              {(Object.keys(REPEAT_LABELS) as RepeatRule[]).map((rule) => (
                <option key={rule} value={rule}>
                  {REPEAT_LABELS[rule]}
                </option>
              ))}
            </select>
          </div>

          <div className="detail-field">
            <label className="detail-label" htmlFor="detail-list">
              <Folder size={13} />
              所属列表
            </label>
            <select
              id="detail-list"
              className="field-control"
              value={task.listId}
              onChange={(e) => onUpdateTask(task.id, { listId: e.target.value })}
            >
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="detail-field">
          <div className="detail-label">
            <ListChecks size={13} />
            子任务 ({subtasks.filter((s) => s.isCompleted).length}/{subtasks.length})
          </div>

          <div className="subtask-list">
            {subtasks.map((sub) => (
              <div key={sub.id} className="subtask-item">
                <button
                  type="button"
                  className={`task-check ${sub.isCompleted ? 'checked' : ''}`}
                  style={{ width: 17, height: 17 }}
                  onClick={() => onUpdateSubtask(sub.id, { isCompleted: !sub.isCompleted })}
                  aria-label="切换子任务完成状态"
                >
                  <Check size={11} strokeWidth={3} />
                </button>
                <input
                  type="text"
                  className={`subtask-input ${sub.isCompleted ? 'done' : ''}`}
                  defaultValue={sub.title}
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next && next !== sub.title) {
                      onUpdateSubtask(sub.id, { title: next });
                    } else {
                      e.target.value = sub.title;
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  }}
                />
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  onClick={() => onDeleteSubtask(sub.id)}
                  aria-label="删除子任务"
                >
                  <X size={14} />
                </button>
              </div>
            ))}

            <div className="subtask-add-row">
              <Plus size={15} color="var(--text-muted)" />
              <input
                type="text"
                className="subtask-input"
                placeholder="添加子任务，按回车保存..."
                value={newSubtaskTitle}
                onChange={(e) => setNewSubtaskTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddSub();
                  }
                }}
              />
              {newSubtaskTitle.trim() && (
                <button
                  type="button"
                  className="btn-text"
                  style={{ height: 26, padding: '0 8px', color: 'var(--primary)' }}
                  onClick={handleAddSub}
                >
                  添加
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="detail-footer">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Clock size={12} />
          创建于 {new Date(task.createdAt).toLocaleDateString('zh-CN')}
        </span>
        <button
          type="button"
          className="btn-text btn-danger-text"
          style={{ height: 32 }}
          onClick={() => onDeleteTask(task.id)}
        >
          <Trash2 size={14} />
          删除任务
        </button>
      </div>
    </aside>
  );
}
