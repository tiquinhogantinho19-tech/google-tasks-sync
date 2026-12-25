import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Check, Minus, Plus, RotateCcw, X } from 'lucide-react';
import type { TimetableSettings } from '../types';
import { addDaysYMD, formatFullDateCN, getTodayYMD } from '../utils/date';
import {
  computeSemesterStartFromWeek,
  getDayOfWeekMon1,
  getSemesterWeekForDate,
  getWeekDateRange,
  normalizeToMondayYMD,
} from '../utils/timetable';

interface FirstWeekModalProps {
  open: boolean;
  settings: TimetableSettings;
  /** 可选：来自日历页当前选中的日期，便于一键「把选中周设为第 1 周」 */
  anchorDateYmd?: string | null;
  onClose: () => void;
  onSave: (next: TimetableSettings) => void;
}

export function FirstWeekModal({
  open,
  settings,
  anchorDateYmd,
  onClose,
  onSave,
}: FirstWeekModalProps) {
  const todayYmd = getTodayYMD();
  const [pickedDate, setPickedDate] = useState(() =>
    normalizeToMondayYMD(settings.semesterStartDate),
  );
  const [totalWeeks, setTotalWeeks] = useState(settings.totalWeeks);
  const [weekInputText, setWeekInputText] = useState(() => {
    const w = getSemesterWeekForDate(todayYmd, settings);
    return w >= 1 && w <= 25 ? String(w) : '';
  });

  useEffect(() => {
    if (open) {
      const normalized = normalizeToMondayYMD(settings.semesterStartDate);
      setPickedDate(normalized);
      setTotalWeeks(settings.totalWeeks);
      const w = getSemesterWeekForDate(todayYmd, {
        ...settings,
        semesterStartDate: normalized,
      });
      setWeekInputText(w >= 1 && w <= 25 ? String(w) : '');
    }
  }, [open, settings, todayYmd]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const normalizedMonday = useMemo(() => normalizeToMondayYMD(pickedDate), [pickedDate]);
  const pickedIsNotMonday = useMemo(
    () => /^\d{4}-\d{2}-\d{2}$/.test(pickedDate) && getDayOfWeekMon1(pickedDate) !== 1,
    [pickedDate],
  );

  const previewSettings = useMemo<TimetableSettings>(
    () => ({
      ...settings,
      semesterStartDate: normalizedMonday,
      totalWeeks: Math.max(8, Math.min(25, totalWeeks || 20)),
    }),
    [settings, normalizedMonday, totalWeeks],
  );

  const week1Range = useMemo(
    () => getWeekDateRange(1, normalizedMonday),
    [normalizedMonday],
  );

  const todayWeekNum = useMemo(
    () => getSemesterWeekForDate(todayYmd, previewSettings),
    [todayYmd, previewSettings],
  );

  const anchorWeekNum = useMemo(() => {
    if (!anchorDateYmd || anchorDateYmd === todayYmd) return null;
    return getSemesterWeekForDate(anchorDateYmd, previewSettings);
  }, [anchorDateYmd, todayYmd, previewSettings]);

  const todayMonday = useMemo(() => normalizeToMondayYMD(todayYmd), [todayYmd]);
  const nextWeekMonday = useMemo(() => addDaysYMD(todayMonday, 7), [todayMonday]);
  const anchorMonday = useMemo(
    () => (anchorDateYmd ? normalizeToMondayYMD(anchorDateYmd) : null),
    [anchorDateYmd],
  );

  if (!open) return null;

  const applyPickedDate = (nextYmd: string) => {
    setPickedDate(nextYmd);
    const nextMon = normalizeToMondayYMD(nextYmd);
    const nextWeek = getSemesterWeekForDate(todayYmd, {
      ...previewSettings,
      semesterStartDate: nextMon,
    });
    setWeekInputText(nextWeek >= 1 && nextWeek <= 25 ? String(nextWeek) : '');
  };

  const setByTodayWeekNumber = (weekNum: number) => {
    const clamped = Math.max(1, Math.min(Math.max(25, totalWeeks), weekNum));
    setPickedDate(computeSemesterStartFromWeek(clamped, todayYmd));
    setWeekInputText(String(clamped));
  };

  const formatWeekStatus = (weekNum: number): string => {
    if (weekNum < 1) {
      const weeksBefore = 1 - weekNum;
      return `尚未开学（距第 1 周还有 ${weeksBefore} 周）`;
    }
    if (weekNum > previewSettings.totalWeeks) {
      return `第 ${weekNum} 周（已超过总周数 ${previewSettings.totalWeeks}）`;
    }
    return `第 ${weekNum} 周`;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(previewSettings);
    onClose();
  };

  return (
    <div
      className="modal-backdrop first-week-backdrop"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <form
        className="modal-card"
        style={{ maxWidth: 480 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CalendarDays size={19} color="var(--primary)" />
            设置学期第 1 周
          </h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {/* Method 1: Set by "Which week is today?" */}
          <div className="detail-field">
            <label className="detail-label" htmlFor="fw-current-week">
              方式一：按「今天是第几周」快速反推（最方便）
            </label>
            <div className="week-stepper-row">
              <button
                type="button"
                className="icon-btn icon-btn-sm week-stepper-btn"
                onClick={() => setByTodayWeekNumber(Math.max(1, todayWeekNum - 1))}
                aria-label="当前周数减一"
                title="减 1 周"
              >
                <Minus size={15} />
              </button>
              <div className="week-stepper-center">
                <span className="week-stepper-prefix">今天是第</span>
                <input
                  id="fw-current-week"
                  type="number"
                  min={1}
                  max={25}
                  className="field-control week-stepper-input"
                  value={weekInputText}
                  placeholder="1"
                  onChange={(e) => {
                    const raw = e.target.value;
                    setWeekInputText(raw);
                    const val = Number(raw);
                    if (raw.trim() !== '' && Number.isFinite(val) && val >= 1 && val <= 25) {
                      setPickedDate(computeSemesterStartFromWeek(Math.round(val), todayYmd));
                    }
                  }}
                  onBlur={() => {
                    setWeekInputText(
                      todayWeekNum >= 1 && todayWeekNum <= 25 ? String(todayWeekNum) : '',
                    );
                  }}
                />
                <span className="week-stepper-prefix">周</span>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn-sm week-stepper-btn"
                onClick={() => setByTodayWeekNumber(todayWeekNum < 1 ? 1 : todayWeekNum + 1)}
                aria-label="当前周数加一"
                title="加 1 周"
              >
                <Plus size={15} />
              </button>
            </div>
          </div>

          {/* Method 2: Pick exact Week 1 date */}
          <div className="detail-field">
            <label className="detail-label" htmlFor="fw-start-date">
              方式二：直接选择第 1 周开学日期（任选该周一天，自动对齐周一）
            </label>
            <input
              id="fw-start-date"
              type="date"
              className="field-control"
              value={pickedDate}
              onChange={(e) => {
                if (e.target.value) applyPickedDate(e.target.value);
              }}
              required
            />
            {pickedIsNotMonday && (
              <span className="fw-hint">
                已自动将所选日期对齐到该周周一：<strong>{normalizedMonday}</strong>
              </span>
            )}
          </div>

          {/* Quick presets */}
          <div className="detail-field">
            <span className="detail-label">快捷设定</span>
            <div className="quick-chips">
              <button
                type="button"
                className={`chip-btn ${normalizedMonday === todayMonday ? 'active' : ''}`}
                onClick={() => applyPickedDate(todayMonday)}
              >
                本周设为第 1 周
              </button>
              <button
                type="button"
                className={`chip-btn ${normalizedMonday === nextWeekMonday ? 'active' : ''}`}
                onClick={() => applyPickedDate(nextWeekMonday)}
              >
                下周设为第 1 周
              </button>
              {anchorDateYmd && anchorMonday && anchorMonday !== todayMonday && (
                <button
                  type="button"
                  className={`chip-btn ${normalizedMonday === anchorMonday ? 'active' : ''}`}
                  onClick={() => applyPickedDate(anchorMonday)}
                >
                  把 {anchorDateYmd.slice(5)} 所在周设为第 1 周
                </button>
              )}
              {normalizedMonday !== normalizeToMondayYMD(settings.semesterStartDate) && (
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => applyPickedDate(normalizeToMondayYMD(settings.semesterStartDate))}
                  title="还原为当前保存的开学日期"
                >
                  <RotateCcw size={12} />
                  还原
                </button>
              )}
            </div>
          </div>

          {/* Total weeks */}
          <div className="detail-field">
            <label className="detail-label" htmlFor="fw-total-weeks">
              本学期总周数
            </label>
            <input
              id="fw-total-weeks"
              type="number"
              min={8}
              max={25}
              className="field-control"
              style={{ maxWidth: 140 }}
              value={totalWeeks}
              onChange={(e) => setTotalWeeks(Number(e.target.value) || 20)}
            />
          </div>

          {/* Live Alignment Preview */}
          <div className="fw-preview-card">
            <div className="fw-preview-row">
              <span className="fw-preview-label">第 1 周范围</span>
              <span className="fw-preview-val">
                {week1Range.monday}（周一）~ {week1Range.sunday}（周日）
              </span>
            </div>
            <div className="fw-preview-row">
              <span className="fw-preview-label">今天（{formatFullDateCN(todayYmd)}）</span>
              <span className={`fw-preview-badge ${todayWeekNum >= 1 && todayWeekNum <= previewSettings.totalWeeks ? 'in-term' : ''}`}>
                {formatWeekStatus(todayWeekNum)}
              </span>
            </div>
            {anchorDateYmd && anchorWeekNum !== null && (
              <div className="fw-preview-row">
                <span className="fw-preview-label">日历选中日（{anchorDateYmd}）</span>
                <span className="fw-preview-val">{formatWeekStatus(anchorWeekNum)}</span>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-text" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn-primary">
            <Check size={15} />
            保存并同步日历与课表
          </button>
        </div>
      </form>
    </div>
  );
}
