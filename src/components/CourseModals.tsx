import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  Clock,
  Copy,
  FileText,
  MapPin,
  Pencil,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  COURSE_COLORS,
  WEEKDAY_NAMES_MON,
  type CourseItem,
  type PeriodTime,
  type TimetableSettings,
  type WeekParity,
} from '../types';
import type { CourseInput } from '../hooks/useTasksApp';
import {
  findCourseTimeConflicts,
  formatCourseWeeksLabel,
  formatWeeksCompact,
  getCourseActiveWeeks,
  getCourseTimeRange,
  isCourseActiveInWeek,
  pickCourseColor,
} from '../utils/timetable';

interface CoursePreviewModalProps {
  course: CourseItem;
  settings: TimetableSettings;
  contextWeek?: number;
  contextDateLabel?: string;
  onClose: () => void;
  onEdit: () => void;
  onOpenTimetable?: () => void;
}

/**
 * Enlarged read-only course detail card (Google Calendar event-sheet feel).
 * Displays complete non-truncated course name, time, location, teacher, weeks, and notes
 * without accidentally popping up edit fields or the mobile keyboard.
 */
export function CoursePreviewModal({
  course,
  settings,
  contextWeek,
  contextDateLabel,
  onClose,
  onEdit,
  onOpenTimetable,
}: CoursePreviewModalProps) {
  const [copiedLoc, setCopiedLoc] = useState(false);

  const range = getCourseTimeRange(course, settings);
  const weekdayLabel = WEEKDAY_NAMES_MON[(course.dayOfWeek - 1) % 7] || '';
  const periodLabel =
    course.startPeriod === course.endPeriod
      ? `第 ${course.startPeriod} 节`
      : `第 ${course.startPeriod}–${course.endPeriod} 节`;
  const weeksLabel = formatCourseWeeksLabel(course);
  const activeInContextWeek =
    typeof contextWeek === 'number' ? isCourseActiveInWeek(course, contextWeek) : null;

  const handleCopyLocation = async () => {
    if (!course.location) return;
    try {
      await navigator.clipboard.writeText(course.location);
      setCopiedLoc(true);
      window.setTimeout(() => setCopiedLoc(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="modal-card course-preview-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header course-preview-header">
          <div className="course-preview-title-wrap">
            <span
              className="course-preview-dot"
              style={{ background: course.color || 'var(--primary)' }}
            />
            <h3 className="course-preview-title">{course.name}</h3>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={onClose}
            aria-label="关闭课程详情"
          >
            <X size={18} />
          </button>
        </div>

        <div className="modal-body course-preview-body">
          <div className="info-preview-list">
            <div className="info-preview-row">
              <span className="info-preview-icon">
                <Clock size={16} />
              </span>
              <div className="info-preview-content">
                <span className="info-preview-label">上课时间</span>
                <span className="info-preview-value">
                  {contextDateLabel
                    ? `${contextDateLabel} · ${periodLabel}`
                    : `${weekdayLabel} · ${periodLabel}`}
                </span>
                {(range.start || range.end) && (
                  <span className="info-preview-sub">
                    {range.start} – {range.end}
                  </span>
                )}
              </div>
            </div>

            {course.location && (
              <div className="info-preview-row">
                <span className="info-preview-icon">
                  <MapPin size={16} />
                </span>
                <div className="info-preview-content">
                  <span className="info-preview-label">上课教室 / 地点</span>
                  <div className="info-preview-value-row">
                    <span className="info-preview-value">{course.location}</span>
                    <button
                      type="button"
                      className="chip-btn info-copy-chip"
                      onClick={handleCopyLocation}
                      title="复制地点"
                    >
                      {copiedLoc ? <Check size={12} /> : <Copy size={12} />}
                      {copiedLoc ? '已复制' : '复制'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {course.teacher && (
              <div className="info-preview-row">
                <span className="info-preview-icon">
                  <User size={16} />
                </span>
                <div className="info-preview-content">
                  <span className="info-preview-label">任课教师</span>
                  <span className="info-preview-value">{course.teacher}</span>
                </div>
              </div>
            )}

            <div className="info-preview-row">
              <span className="info-preview-icon">
                <Calendar size={16} />
              </span>
              <div className="info-preview-content">
                <span className="info-preview-label">上课周次</span>
                <div className="info-preview-value-row">
                  <span className="info-preview-value">{weeksLabel}</span>
                  {activeInContextWeek !== null && (
                    <span
                      className={`meta-pill ${activeInContextWeek ? 'today' : 'subtle'}`}
                    >
                      {activeInContextWeek
                        ? `第 ${contextWeek} 周有课`
                        : `第 ${contextWeek} 周无课`}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {course.notes && (
              <div className="info-preview-row">
                <span className="info-preview-icon">
                  <FileText size={16} />
                </span>
                <div className="info-preview-content">
                  <span className="info-preview-label">备注</span>
                  <div className="info-preview-notes">{course.notes}</div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer course-preview-footer">
          {onOpenTimetable && (
            <button type="button" className="btn-text" onClick={onOpenTimetable}>
              <BookOpen size={15} />
              查看课表
            </button>
          )}
          <button type="button" className="btn-primary" onClick={onEdit}>
            <Pencil size={15} />
            编辑课程
          </button>
        </div>
      </div>
    </div>
  );
}

export interface CourseEditModalProps {
  editing: CourseItem | null;
  existingCourses?: CourseItem[];
  viewWeek: number;
  periods: PeriodTime[];
  defaultDay: number;
  defaultPeriod: number;
  onClose: () => void;
  onSave: (input: CourseInput) => void;
  onRemoveSingleWeek?: (weekNum: number) => void;
  onDelete?: () => void;
}

export function CourseEditModal({
  editing,
  existingCourses = [],
  viewWeek,
  periods,
  defaultDay,
  defaultPeriod,
  onClose,
  onSave,
  onRemoveSingleWeek,
  onDelete,
}: CourseEditModalProps) {
  const maxP = Math.max(periods.length, editing?.endPeriod || 1);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(editing?.name || '');
  const [location, setLocation] = useState(editing?.location || '');
  const [teacher, setTeacher] = useState(editing?.teacher || '');
  const [dayOfWeek, setDayOfWeek] = useState(editing?.dayOfWeek || defaultDay);
  const [startPeriod, setStartPeriod] = useState(
    Math.min(maxP, editing?.startPeriod || defaultPeriod),
  );
  const [endPeriod, setEndPeriod] = useState(
    Math.min(
      maxP,
      editing?.endPeriod || (periods.length <= 7 ? defaultPeriod : Math.min(maxP, defaultPeriod + 1)),
    ),
  );
  const [startTime, setStartTime] = useState(editing?.startTime || '');
  const [endTime, setEndTime] = useState(editing?.endTime || '');
  const effectiveStart = startTime || periods.find(p => p.period === startPeriod)?.start;
  const effectiveEnd = endTime || periods.find(p => p.period === endPeriod)?.end;
  const [startWeek, setStartWeek] = useState(editing?.startWeek || 1);
  const [endWeek, setEndWeek] = useState(editing?.endWeek || 16);
  const [weekType, setWeekType] = useState<WeekParity>(editing?.weekType || 'all');
  const [customWeeks, setCustomWeeks] = useState<number[] | undefined>(editing?.weeks);
  const [color, setColor] = useState(editing?.color || pickCourseColor(editing?.name || '课'));
  const [notes, setNotes] = useState(editing?.notes || '');

  const activeWeeks = useMemo(
    () => (editing ? getCourseActiveWeeks(editing) : []),
    [editing],
  );
  const canRemoveOnlyCurrentWeek = Boolean(
    editing && onRemoveSingleWeek && activeWeeks.length > 1 && activeWeeks.includes(viewWeek),
  );

  const timeConflicts = useMemo(
    () =>
      findCourseTimeConflicts(
        {
          dayOfWeek,
          startPeriod,
          endPeriod: Math.max(startPeriod, endPeriod),
          startWeek,
          endWeek: Math.max(startWeek, endWeek),
          weekType,
          weeks: customWeeks && customWeeks.length > 0 ? customWeeks : undefined,
        },
        existingCourses,
        editing?.id,
      ),
    [dayOfWeek, startPeriod, endPeriod, startWeek, endWeek, weekType, customWeeks, existingCourses, editing?.id],
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || deleting) return;
    onSave({
      name,
      teacher,
      location,
      dayOfWeek,
      startPeriod,
      endPeriod: Math.max(startPeriod, endPeriod),
      startTime: startTime || undefined,
      endTime: endTime || undefined,
      startWeek,
      endWeek: Math.max(startWeek, endWeek),
      weekType,
      weeks: customWeeks && customWeeks.length > 0 ? customWeeks : undefined,
      color,
      notes,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-header">
          <h3 className="modal-title">{editing ? '编辑课程' : '添加课程'}</h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="detail-field">
            <label className="detail-label" htmlFor="c-name">课程名称</label>
            <input
              id="c-name"
              type="text"
              className="field-control"
              placeholder="例如：操作系统、数据结构与算法"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              required
            />
          </div>

          <div className="detail-row-inputs">
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-loc">上课教室</label>
              <input
                id="c-loc"
                type="text"
                className="field-control"
                placeholder="例如：教3-204"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
              />
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-teacher">任课教师</label>
              <input
                id="c-teacher"
                type="text"
                className="field-control"
                placeholder="例如：张老师"
                value={teacher}
                onChange={(e) => setTeacher(e.target.value)}
              />
            </div>
          </div>

          <div className="detail-row-inputs" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-day">星期</label>
              <select
                id="c-day"
                className="field-control"
                value={dayOfWeek}
                onChange={(e) => setDayOfWeek(Number(e.target.value))}
              >
                {WEEKDAY_NAMES_MON.map((wd, idx) => (
                  <option key={wd} value={idx + 1}>{wd}</option>
                ))}
              </select>
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-sp">开始节次</label>
              <select
                id="c-sp"
                className="field-control"
                value={startPeriod}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setStartPeriod(v);
                  if (endPeriod < v) setEndPeriod(v);
                }}
              >
                {periods.map((p) => (
                  <option key={p.period} value={p.period}>
                    第 {p.period} 节
                  </option>
                ))}
              </select>
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-ep">结束节次</label>
              <select
                id="c-ep"
                className="field-control"
                value={endPeriod}
                onChange={(e) => setEndPeriod(Number(e.target.value))}
              >
                {periods
                  .filter((p) => p.period >= startPeriod)
                  .map((p) => (
                    <option key={p.period} value={p.period}>
                      第 {p.period} 节
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <details className="settings-section course-time">
            <summary>
              {startTime || endTime ? '自定义时间' : '上课时间'}
              {effectiveStart && effectiveEnd && <span>{effectiveStart} – {effectiveEnd}</span>}
              <ChevronDown size={16} />
            </summary>
            <div className="detail-row-inputs">
              <input
                type="time"
                className="field-control"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                aria-label="自定义上课时间"
              />
              <input
                type="time"
                className="field-control"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                aria-label="自定义下课时间"
              />
            </div>
            <button
              type="button"
              className="btn-text"
              disabled={!startTime && !endTime}
              onClick={() => {
                setStartTime('');
                setEndTime('');
              }}
            >
              恢复默认作息
            </button>
          </details>

          <div className="detail-row-inputs" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-sw">起始周</label>
              <input
                id="c-sw"
                type="number"
                min={1}
                max={25}
                className="field-control"
                value={startWeek}
                onChange={(e) => {
                  const v = Math.max(1, Math.min(25, Number(e.target.value) || 1));
                  setStartWeek(v);
                  if (endWeek < v) setEndWeek(v);
                  setCustomWeeks(undefined);
                }}
              />
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-ew">结束周</label>
              <input
                id="c-ew"
                type="number"
                min={startWeek}
                max={25}
                className="field-control"
                value={endWeek}
                onChange={(e) => {
                  const v = Math.max(startWeek, Math.min(25, Number(e.target.value) || startWeek));
                  setEndWeek(v);
                  setCustomWeeks(undefined);
                }}
              />
            </div>
            <div className="detail-field">
              <label className="detail-label" htmlFor="c-wt">单双周</label>
              <select
                id="c-wt"
                className="field-control"
                value={weekType}
                onChange={(e) => {
                  setWeekType(e.target.value as WeekParity);
                  setCustomWeeks(undefined);
                }}
              >
                <option value="all">每周</option>
                <option value="odd">仅单周</option>
                <option value="even">仅双周</option>
              </select>
            </div>
          </div>

          {customWeeks && customWeeks.length > 0 && (
            <div className="fw-hint" style={{ marginTop: -6 }}>
              自定义周次 <strong>{formatWeeksCompact(customWeeks)}</strong>。修改周次将重置此设置。
            </div>
          )}

          {timeConflicts.length > 0 && (
            <div className="info-banner error course-conflict-hint" role="status">
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                时间重叠：
                {timeConflicts
                  .slice(0, 2)
                  .map((c) => `《${c.course.name}》（${formatWeeksCompact(c.overlapWeeks)}）`)
                  .join('、')}
                {timeConflicts.length > 2 ? ` 等 ${timeConflicts.length} 门` : ''}
              </span>
            </div>
          )}

          <div className="detail-field">
            <span className="detail-label">课程色标</span>
            <div className="color-palette">
              {COURSE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`color-swatch ${color === c ? 'selected' : ''}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                >
                  {color === c && <Check size={13} strokeWidth={3} />}
                </button>
              ))}
            </div>
          </div>

          <div className="detail-field">
            <label className="detail-label" htmlFor="c-notes">备注</label>
            <input
              id="c-notes"
              type="text"
              className="field-control"
              placeholder="如：需要带电脑 / 实验报告要求"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>

        <div className="modal-footer course-edit-footer">
          {deleting && onDelete ? (
            <div className="course-delete-actions">
              <button type="button" className="btn-text" onClick={() => setDeleting(false)}>取消</button>
              {canRemoveOnlyCurrentWeek && onRemoveSingleWeek && (
                <button type="button" className="btn-text btn-danger-text" onClick={() => onRemoveSingleWeek(viewWeek)}>
                  仅删第 {viewWeek} 周
                </button>
              )}
              <button type="button" className="btn-text btn-danger-text" onClick={onDelete}>删除整门课</button>
            </div>
          ) : (
            <>
              {editing && onDelete && (
                <button type="button" className="btn-text btn-danger-text" onClick={() => setDeleting(true)}>
                  <Trash2 size={15} />删除
                </button>
              )}
              <div className="view-actions">
                <button type="button" className="btn-text" onClick={onClose}>取消</button>
                <button type="submit" className="btn-primary" disabled={!name.trim()}>保存</button>
              </div>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
