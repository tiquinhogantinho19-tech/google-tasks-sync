import { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  Clock,
  Copy,
  FileText,
  Folder,
  Hourglass,
  ListChecks,
  MapPin,
  Pencil,
  Plus,
  Repeat,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  REPEAT_LABELS,
  type RepeatRule,
  type Subtask,
  type TaskItem,
  type TaskList,
} from '../types';
import {
  addDaysYMD,
  formatFullDateCN,
  formatRelativeDue,
  getNextMondayYMD,
  getTaskWindowInfo,
  getTodayYMD,
  getTomorrowYMD,
  isOverdue,
} from '../utils/date';
import { getTagColorStyle } from '../utils/tags';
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
  // Always open in clean read-only preview mode first; user clicks "编辑" to enter edit form
  const [isEditing, setIsEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.notes);
  const [location, setLocation] = useState(task.location || '');
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [copiedLoc, setCopiedLoc] = useState(false);

  useEffect(() => {
    setIsEditing(false);
    setCopiedLoc(false);
  }, [task.id]);

  useEffect(() => {
    setTitle(task.title);
    setNotes(task.notes);
    setLocation(task.location || '');
  }, [task.id, task.title, task.notes, task.location]);

  const today = getTodayYMD();
  const tomorrow = getTomorrowYMD();
  const nextMonday = getNextMondayYMD();
  const hasStartWindow = Boolean(task.startDate);
  const win = getTaskWindowInfo(task);
  const overdue = !task.isCompleted && isOverdue(task.dueDate, task.dueTime);
  const currentList = lists.find((l) => l.id === task.listId);
  const taskTags = task.tags || [];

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

  const commitAllDrafts = () => {
    const patch: Partial<Omit<TaskItem, 'id' | 'createdAt'>> = {};
    const trimmedTitle = title.trim();
    if (trimmedTitle && trimmedTitle !== task.title) {
      patch.title = trimmedTitle;
    } else if (!trimmedTitle) {
      setTitle(task.title);
    }
    if (notes !== task.notes) {
      patch.notes = notes;
    }
    const trimmedLoc = location.trim();
    if (trimmedLoc !== (task.location || '')) {
      patch.location = trimmedLoc;
    }
    if (Object.keys(patch).length > 0) {
      onUpdateTask(task.id, patch);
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

  const commitLocation = () => {
    const trimmed = location.trim();
    if (trimmed !== (task.location || '')) {
      onUpdateTask(task.id, { location: trimmed });
    }
  };

  const handleAddSub = () => {
    if (!newSubtaskTitle.trim()) return;
    onAddSubtask(task.id, newSubtaskTitle);
    setNewSubtaskTitle('');
  };

  const handleCopyLocation = async () => {
    const loc = (task.location || '').trim();
    if (!loc) return;
    try {
      await navigator.clipboard.writeText(loc);
      setCopiedLoc(true);
      window.setTimeout(() => setCopiedLoc(false), 1800);
    } catch {
      // ignore
    }
  };

  const formatTimeDisplay = (): { primary: string; sub?: string } | null => {
    if (win.isWindow) {
      return {
        primary: win.rangeLabel,
        sub: task.isCompleted ? '已完成' : win.badgeText,
      };
    }
    if (task.dueDate) {
      const fullDate = formatFullDateCN(task.dueDate);
      const rel = formatRelativeDue(task.dueDate, task.dueTime);
      return {
        primary: `${fullDate}${task.dueTime ? ` ${task.dueTime}` : ''}`,
        sub: rel || undefined,
      };
    }
    return null;
  };

  const timeDisplay = formatTimeDisplay();

  return (
    <aside className="detail-panel" aria-label={isEditing ? '编辑任务' : '任务详情'}>
      <div className="detail-header">
        <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--text-secondary)' }}>
          {isEditing ? '编辑日程' : '日程详情'}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {isEditing ? (
            <button
              type="button"
              className="btn-tonal detail-mode-action-btn"
              onClick={() => {
                commitAllDrafts();
                setIsEditing(false);
              }}
            >
              <Check size={14} />
              完成
            </button>
          ) : (
            <button
              type="button"
              className="chip-btn detail-mode-action-btn"
              onClick={() => setIsEditing(true)}
              title="编辑日程信息"
            >
              <Pencil size={13} />
              编辑
            </button>
          )}
          <button
            type="button"
            className="icon-btn icon-btn-sm"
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
              if (isEditing) commitAllDrafts();
              onClose();
            }}
            aria-label="关闭详情面板"
            title="关闭 (Esc)"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {!isEditing ? (
        /* ==================== READ-ONLY PREVIEW MODE (Default) ==================== */
        <>
          <div className="detail-body detail-preview-body">
            <div className="detail-preview-hero">
              <button
                type="button"
                className={`task-check ${task.isCompleted ? 'checked' : ''}`}
                style={{ marginTop: 4 }}
                onClick={() => onToggleComplete(task.id)}
                aria-label={task.isCompleted ? '标记为未完成' : '标记为已完成'}
              >
                <Check size={13} strokeWidth={3} />
              </button>
              <div className="detail-preview-title-col">
                <h2 className={`detail-preview-title ${task.isCompleted ? 'done' : ''}`}>
                  {task.title}
                </h2>
                <div className="detail-preview-status-pills">
                  {task.isCompleted && (
                    <span className="meta-pill" style={{ background: 'var(--success-bg)', color: 'var(--success)' }}>
                      已完成
                    </span>
                  )}
                  {!task.isCompleted && overdue && (
                    <span className="meta-pill overdue">已逾期</span>
                  )}
                  {taskTags.map((tag) => {
                    const style = getTagColorStyle(tag);
                    return (
                      <span
                        key={tag}
                        className="meta-pill task-tag-pill"
                        style={{ color: style.color, background: style.background }}
                      >
                        {tag}
                      </span>
                    );
                  })}
                </div>
              </div>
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

            <div className="info-preview-list">
              {timeDisplay && (
                <div className="info-preview-row">
                  <span className="info-preview-icon">
                    {win.isWindow ? <Hourglass size={16} /> : <Calendar size={16} />}
                  </span>
                  <div className="info-preview-content">
                    <span className="info-preview-label">
                      {win.isWindow ? '限时开放窗口' : '日程时间'}
                    </span>
                    <span className="info-preview-value">{timeDisplay.primary}</span>
                    {timeDisplay.sub && (
                      <span className="info-preview-sub">{timeDisplay.sub}</span>
                    )}
                  </div>
                </div>
              )}

              {task.location && (
                <div className="info-preview-row">
                  <span className="info-preview-icon">
                    <MapPin size={16} />
                  </span>
                  <div className="info-preview-content">
                    <span className="info-preview-label">地点 / 考场</span>
                    <div className="info-preview-value-row">
                      <span className="info-preview-value">{task.location}</span>
                      <button
                        type="button"
                        className="chip-btn info-copy-chip"
                        onClick={handleCopyLocation}
                      >
                        {copiedLoc ? <Check size={12} /> : <Copy size={12} />}
                        {copiedLoc ? '已复制' : '复制'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {task.repeatRule !== 'none' && (
                <div className="info-preview-row">
                  <span className="info-preview-icon">
                    <Repeat size={16} />
                  </span>
                  <div className="info-preview-content">
                    <span className="info-preview-label">重复周期</span>
                    <span className="info-preview-value">{REPEAT_LABELS[task.repeatRule]}</span>
                  </div>
                </div>
              )}

              {lists.length > 1 && currentList && (
                <div className="info-preview-row">
                  <span className="info-preview-icon">
                    <Folder size={16} />
                  </span>
                  <div className="info-preview-content">
                    <span className="info-preview-label">所属列表</span>
                    <span className="info-preview-value" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span className="list-dot" style={{ width: 8, height: 8, background: currentList.color }} />
                      {currentList.name}
                    </span>
                  </div>
                </div>
              )}

              {task.notes && (
                <div className="info-preview-row">
                  <span className="info-preview-icon">
                    <FileText size={16} />
                  </span>
                  <div className="info-preview-content">
                    <span className="info-preview-label">备注</span>
                    <div className="info-preview-notes">{task.notes}</div>
                  </div>
                </div>
              )}

              {!timeDisplay && !task.location && !task.notes && task.repeatRule === 'none' && subtasks.length === 0 && (
                <div className="detail-preview-empty-hint">
                  暂无更多时间、地点或备注信息，点击下方「编辑任务」可补充。
                </div>
              )}
            </div>

            {subtasks.length > 0 && (
              <div className="detail-field">
                <div className="detail-label">
                  <ListChecks size={13} />
                  子任务 ({subtasks.filter((s) => s.isCompleted).length}/{subtasks.length})
                </div>
                <div className="subtask-list">
                  {subtasks.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      className="subtask-preview-row"
                      onClick={() => onUpdateSubtask(sub.id, { isCompleted: !sub.isCompleted })}
                    >
                      <span
                        className={`task-check ${sub.isCompleted ? 'checked' : ''}`}
                        style={{ width: 17, height: 17 }}
                      >
                        <Check size={11} strokeWidth={3} />
                      </span>
                      <span className={`subtask-preview-text ${sub.isCompleted ? 'done' : ''}`}>
                        {sub.title}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="detail-footer">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Clock size={12} />
              创建于 {new Date(task.createdAt).toLocaleDateString('zh-CN')}
            </span>
            <button
              type="button"
              className="btn-primary"
              style={{ height: 34, padding: '0 16px' }}
              onClick={() => setIsEditing(true)}
            >
              <Pencil size={13} />
              编辑任务
            </button>
          </div>
        </>
      ) : (
        /* ==================== EDIT MODE ==================== */
        <>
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
              <label className="detail-label" htmlFor="detail-location">
                <MapPin size={13} />
                地点 / 考场
              </label>
              <input
                id="detail-location"
                type="text"
                className="field-control"
                placeholder="例如：教3-204、软件楼机房、学习通..."
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                onBlur={commitLocation}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    (e.target as HTMLInputElement).blur();
                  }
                }}
              />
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

            <div
              className="detail-row-inputs"
              style={lists.length <= 1 ? { gridTemplateColumns: '1fr' } : undefined}
            >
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

              {lists.length > 1 && (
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
              )}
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
            <button
              type="button"
              className="btn-text btn-danger-text"
              style={{ height: 32 }}
              onClick={() => onDeleteTask(task.id)}
            >
              <Trash2 size={14} />
              删除任务
            </button>
            <button
              type="button"
              className="btn-primary"
              style={{ height: 34, padding: '0 16px' }}
              onClick={() => {
                commitAllDrafts();
                setIsEditing(false);
              }}
            >
              <Check size={14} />
              完成编辑
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
