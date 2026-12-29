import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';
import type { CourseItem, TaskItem, TimetableSettings } from '../types';
import { useMinuteTick } from '../hooks/useMinuteTick';
import { findUpcomingReminders } from '../utils/reminders';

interface UpcomingReminderBarProps {
  enabled: boolean;
  courses: CourseItem[];
  tasks: TaskItem[];
  timetableSettings: TimetableSettings;
  onOpenTimetable: () => void;
  onSelectTask: (taskId: string) => void;
}

export function UpcomingReminderBar({
  enabled,
  courses,
  tasks,
  timetableSettings,
  onOpenTimetable,
  onSelectTask,
}: UpcomingReminderBarProps) {
  const minuteTick = useMinuteTick(enabled);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const notifiedRef = useRef<Set<string>>(new Set());

  const reminders = useMemo(() => {
    if (!enabled) return [];
    return findUpcomingReminders({ courses, tasks, timetableSettings }, new Date(), dismissed);
  }, [enabled, courses, tasks, timetableSettings, dismissed, minuteTick]);

  // Fire native browser/Electron notification once per reminder when permission is already granted
  useEffect(() => {
    if (!enabled || reminders.length === 0) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    for (const item of reminders) {
      if (notifiedRef.current.has(item.id)) continue;
      notifiedRef.current.add(item.id);
      try {
        new Notification(item.title, { body: item.detail, silent: false });
      } catch {
        // ignore environments restricting Notification constructor
      }
    }
  }, [enabled, reminders]);

  if (!enabled || reminders.length === 0) return null;

  const top = reminders[0];

  const handleOpen = () => {
    if (top.kind === 'course') {
      onOpenTimetable();
      return;
    }
    const idParts = top.id.split(':');
    if (idParts.length >= 2 && idParts[1]) {
      onSelectTask(idParts[1]);
    }
  };

  return (
    <div
      className={`reminder-banner ${top.urgent ? 'urgent' : ''}`}
      role="status"
      aria-live="polite"
    >
      <button type="button" className="reminder-banner-main" onClick={handleOpen}>
        <Bell size={14} className="reminder-banner-icon" />
        <span className="reminder-banner-title">{top.title}</span>
        {top.detail && <span className="reminder-banner-detail">{top.detail}</span>}
      </button>
      <button
        type="button"
        className="icon-btn icon-btn-sm"
        style={{ width: 24, height: 24, flexShrink: 0 }}
        aria-label="关闭提醒"
        onClick={() =>
          setDismissed((prev) => {
            const next = new Set(prev);
            next.add(top.id);
            return next;
          })
        }
      >
        <X size={13} />
      </button>
    </div>
  );
}
