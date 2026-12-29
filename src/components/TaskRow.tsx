import { memo } from 'react';
import { Calendar, Check, Clock, GripVertical, Hourglass, ListChecks, MapPin, Repeat, Star } from 'lucide-react';
import { REPEAT_LABELS, type Subtask, type TaskItem, type TaskList } from '../types';
import { formatRelativeDue, getTaskWindowInfo, isDueToday, isOverdue } from '../utils/date';
import { getTagColorStyle } from '../utils/tags';

function extractLocationFromTask(task: Pick<TaskItem, 'location' | 'notes'>): string {
  const direct = (task.location || '').trim();
  if (direct) return direct;
  const match = (task.notes || '').match(/(?:地点|考场|教室|会议室|位置)\s*[:：]\s*([^·\n|;；]+)/);
  return match?.[1] ? match[1].trim().slice(0, 60) : '';
}

interface TaskRowProps {
  task: TaskItem;
  list?: TaskList;
  subtasks: Subtask[];
  showListBadge: boolean;
  contextDate?: string;
  searchQuery?: string;
  selected: boolean;
  draggable?: boolean;
  isDragOver?: boolean;
  onSelect: (id: string) => void;
  onToggleComplete: (id: string) => void;
  onToggleStar: (id: string) => void;
  onDragStart?: (id: string) => void;
  onDragOver?: (id: string, e: React.DragEvent) => void;
  onDrop?: (id: string) => void;
  onDragEnd?: () => void;
}

export const TaskRow = memo(function TaskRow({
  task,
  list,
  subtasks,
  showListBadge,
  contextDate,
  searchQuery,
  selected,
  draggable = false,
  isDragOver = false,
  onSelect,
  onToggleComplete,
  onToggleStar,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: TaskRowProps) {
  const now = new Date();
  const win = getTaskWindowInfo(task, now);
  const overdue = !task.isCompleted && (win.isWindow ? win.phase === 'overdue' : isOverdue(task.dueDate, task.dueTime));
  const dueToday = !task.isCompleted && !win.isWindow && isDueToday(task.dueDate) && !overdue;
  let completedSubCount = 0;
  for (const s of subtasks) {
    if (s.isCompleted) completedSubCount += 1;
  }
  const displayLocation = extractLocationFromTask(task);
  const dueLabel = contextDate && task.dueDate === contextDate && !overdue
    ? task.dueTime
    : formatRelativeDue(task.dueDate, task.dueTime);
  const matchIndex = searchQuery ? task.notes.toLowerCase().indexOf(searchQuery) : -1;
  const noteMatch = matchIndex >= 0
    ? (matchIndex > 12 ? '…' : '') + task.notes.slice(Math.max(0, matchIndex - 12))
    : '';

  return (
    <div
      className={`task-row ${selected ? 'selected' : ''} ${isDragOver ? 'drag-over' : ''} ${
        !task.isCompleted && (win.phase === 'open' || win.phase === 'ending_soon') ? 'window-active' : ''
      }`}
      onClick={() => onSelect(task.id)}
      draggable={draggable && !task.isCompleted}
      onDragStart={onDragStart ? () => onDragStart(task.id) : undefined}
      onDragOver={onDragOver ? (e) => onDragOver(task.id, e) : undefined}
      onDrop={onDrop ? () => onDrop(task.id) : undefined}
      onDragEnd={onDragEnd}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.currentTarget === e.target && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onSelect(task.id);
        }
      }}
    >
      {draggable && !task.isCompleted && (
        <span
          className="drag-grip"
          title="拖拽排序"
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical size={14} />
        </span>
      )}

      <button
        type="button"
        className={`task-check ${task.isCompleted ? 'checked' : ''}`}
        aria-label={task.isCompleted ? '标记为未完成' : '标记为已完成'}
        onClick={(e) => {
          e.stopPropagation();
          onToggleComplete(task.id);
        }}
      >
        <Check size={13} strokeWidth={3} />
      </button>

      <div className="task-content">
        <div className={`task-title ${task.isCompleted ? 'completed' : ''}`}>{task.title}</div>

        {noteMatch && (
          <div className="task-note-preview">{noteMatch}</div>
        )}

        {(win.isWindow || dueLabel ||
          displayLocation ||
          (task.tags && task.tags.length > 0) ||
          (showListBadge && list) ||
          subtasks.length > 0 ||
          task.repeatRule !== 'none') && (
          <div className="task-meta">
            {win.isWindow ? (
              <>
                {!task.isCompleted && (
                  <span
                    className={`meta-pill window-pill ${
                      win.phase === 'open'
                        ? 'win-open'
                        : win.phase === 'ending_soon'
                          ? 'win-urgent'
                          : win.phase === 'overdue'
                            ? 'overdue'
                            : 'win-upcoming'
                    }`}
                  >
                    {win.phase === 'open' || win.phase === 'ending_soon' ? (
                      <span className="window-live-dot" />
                    ) : (
                      <Hourglass size={13} />
                    )}
                    {win.badgeText}
                  </span>
                )}
                <span className="meta-pill subtle" title="限时开放时间范围">
                  <Clock size={13} />
                  {win.rangeLabel}
                </span>
              </>
            ) : (
              dueLabel && (
                <span className={`meta-pill ${overdue ? 'overdue' : dueToday ? 'today' : ''}`}>
                  {contextDate === task.dueDate && !overdue ? <Clock size={13} /> : <Calendar size={13} />}
                  {dueLabel}
                </span>
              )
            )}

            {displayLocation && !task.isCompleted && (
              <span className="meta-pill subtle" title={`地点：${displayLocation}`}>
                <MapPin size={13} />
                {displayLocation}
              </span>
            )}

            {task.tags &&
              task.tags.slice(0, 2).map((tag) => {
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

            {task.tags && task.tags.length > 2 && <span className="meta-pill">+{task.tags.length - 2}</span>}

            {task.repeatRule !== 'none' && (
              <span className="meta-pill subtle" title={REPEAT_LABELS[task.repeatRule]}>
                <Repeat size={13} />
                <span className="repeat-text">{REPEAT_LABELS[task.repeatRule]}</span>
              </span>
            )}

            {subtasks.length > 0 && (
              <span className="meta-pill subtle">
                <ListChecks size={13} />
                {completedSubCount}/{subtasks.length}
              </span>
            )}

            {showListBadge && list && (
              <span className="meta-pill subtle">
                <span
                  className="list-dot"
                  style={{ width: 7, height: 7, background: list.color }}
                />
                {list.name}
              </span>
            )}
          </div>
        )}

        {win.isWindow && !task.isCompleted && (win.phase === 'open' || win.phase === 'ending_soon') && (
          <div
            className="window-progress-track"
            title={`开放窗口已过 ${win.progressPercent}%（${win.rangeLabel}）`}
          >
            <div
              className={`window-progress-fill ${win.phase === 'ending_soon' ? 'urgent' : ''}`}
              style={{ width: `${win.progressPercent}%` }}
            />
          </div>
        )}
      </div>

      <div className="task-row-actions">
        <button
          type="button"
          className={`star-btn ${task.isStarred ? 'starred' : ''}`}
          aria-label={task.isStarred ? '取消星标' : '加星标'}
          title={task.isStarred ? '取消星标' : '标记为重要'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleStar(task.id);
          }}
        >
          <Star size={18} fill={task.isStarred ? 'currentColor' : 'none'} />
        </button>
      </div>
    </div>
  );
});
