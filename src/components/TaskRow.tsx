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
  selected: boolean;
  draggable?: boolean;
  isDragOver?: boolean;
  onSelect: () => void;
  onToggleComplete: () => void;
  onToggleStar: () => void;
  onDragStart?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDrop?: () => void;
  onDragEnd?: () => void;
}

export function TaskRow({
  task,
  list,
  subtasks,
  showListBadge,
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
  const win = getTaskWindowInfo(task);
  const overdue = !task.isCompleted && (win.isWindow ? win.phase === 'overdue' : isOverdue(task.dueDate, task.dueTime));
  const dueToday = !task.isCompleted && !win.isWindow && isDueToday(task.dueDate) && !overdue;
  const completedSubCount = subtasks.filter((s) => s.isCompleted).length;
  const displayLocation = extractLocationFromTask(task);

  return (
    <div
      className={`task-row ${selected ? 'selected' : ''} ${isDragOver ? 'drag-over' : ''} ${
        !task.isCompleted && (win.phase === 'open' || win.phase === 'ending_soon') ? 'window-active' : ''
      }`}
      onClick={onSelect}
      draggable={draggable && !task.isCompleted}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      {draggable && !task.isCompleted ? (
        <span
          className="drag-grip"
          title="拖拽排序"
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical size={14} />
        </span>
      ) : (
        <span style={{ width: 6, flexShrink: 0 }} />
      )}

      <button
        type="button"
        className={`task-check ${task.isCompleted ? 'checked' : ''}`}
        aria-label={task.isCompleted ? '标记为未完成' : '标记为已完成'}
        onClick={(e) => {
          e.stopPropagation();
          onToggleComplete();
        }}
      >
        <Check size={13} strokeWidth={3} />
      </button>

      <div className="task-content">
        <div className={`task-title ${task.isCompleted ? 'completed' : ''}`}>{task.title}</div>

        {task.notes && !task.isCompleted && (
          <div className="task-note-preview">{task.notes}</div>
        )}

        {(task.dueDate ||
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
                      <Hourglass size={11} />
                    )}
                    {win.badgeText}
                  </span>
                )}
                <span className="meta-pill subtle" title="限时开放时间范围">
                  <Clock size={11} />
                  {win.rangeLabel}
                </span>
              </>
            ) : (
              task.dueDate && (
                <span className={`meta-pill ${overdue ? 'overdue' : dueToday ? 'today' : ''}`}>
                  <Calendar size={11} />
                  {formatRelativeDue(task.dueDate, task.dueTime)}
                </span>
              )
            )}

            {displayLocation && !task.isCompleted && (
              <span className="meta-pill subtle" title={`地点：${displayLocation}`}>
                <MapPin size={11} />
                {displayLocation}
              </span>
            )}

            {task.tags &&
              task.tags.map((tag) => {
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

            {task.repeatRule !== 'none' && (
              <span className="meta-pill subtle" title={REPEAT_LABELS[task.repeatRule]}>
                <Repeat size={11} />
                {REPEAT_LABELS[task.repeatRule]}
              </span>
            )}

            {subtasks.length > 0 && (
              <span className="meta-pill subtle">
                <ListChecks size={11} />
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
            onToggleStar();
          }}
        >
          <Star size={16} fill={task.isStarred ? 'currentColor' : 'none'} />
        </button>
      </div>
    </div>
  );
}
