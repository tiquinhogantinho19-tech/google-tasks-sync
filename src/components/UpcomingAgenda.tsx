import { useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import type { CourseItem, TaskItem } from '../types';
import { getTomorrowYMD, isTimeWindowTask, parseDateYMD } from '../utils/date';
import type { ResolvedCourseSession } from '../utils/timetable';

export interface AgendaDay {
  ymd: string;
  tasks: TaskItem[];
  courses: ResolvedCourseSession[];
}

interface UpcomingAgendaProps {
  days: AgendaDay[];
  selectedTaskId: string | null;
  onPreviewCourse: (course: CourseItem, date: string) => void;
  onSelectTask: (id: string) => void;
  onToggleComplete: (id: string) => void;
}

const filters = { all: '全部', tasks: '任务', courses: '课程' };
type Filter = keyof typeof filters;

function dayItems(day: AgendaDay, filter: Filter) {
  const tasks = filter === 'courses' ? [] : day.tasks.map(task => ({
    type: 'task' as const, task,
    time: (isTimeWindowTask(task) ? task.startTime : task.dueTime) || '',
  }));
  const courses = filter === 'tasks' ? [] : day.courses.map(session => ({
    type: 'course' as const, session, time: session.startTime,
  }));
  return [...tasks, ...courses].sort((a, b) => (a.time || '24:00').localeCompare(b.time || '24:00'));
}

export function UpcomingAgenda({
  days, selectedTaskId, onPreviewCourse, onSelectTask, onToggleComplete,
}: UpcomingAgendaProps) {
  const [filter, setFilter] = useState<Filter>('all');
  const [expanded, setExpanded] = useState(false);
  const filtered = days.map(day => ({ ymd: day.ymd, items: dayItems(day, filter) }))
    .filter(day => day.items.length > 0);
  const tomorrow = getTomorrowYMD();

  return (
    <aside className="upcoming-week-section" aria-label="未来 7 天">
      <div className="section-heading">
        <h2>未来 7 天</h2>
        <label className="agenda-filter">
          {filters[filter]}<ChevronDown size={15} />
          <select aria-label="预览筛选" value={filter}
            onChange={e => { setFilter(e.target.value as Filter); setExpanded(false); }}>
            {Object.entries(filters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {!filtered.length && <p className="quiet-empty">暂无{filters[filter]}</p>}
      {(expanded ? filtered : filtered.slice(0, 4)).map(({ ymd, items }) => {
        const date = parseDateYMD(ymd);
        const weekday = ymd === tomorrow ? '明天' : '周' + '日一二三四五六'[date.getDay()];
        return (
          <section key={ymd} className="upcoming-day-block">
            <h3><time dateTime={ymd}>{weekday}<span>{date.getMonth() + 1}月{date.getDate()}日</span></time></h3>
            {items.map(item => {
              if (item.type === 'course') {
                const { course, startTime, endTime } = item.session;
                return (
                  <button type="button" key={course.id} className="upcoming-preview-row"
                    title={[course.name, startTime + '–' + endTime, course.location].filter(Boolean).join(' · ')}
                    onClick={() => onPreviewCourse(course, ymd)}>
                    <span className="upcoming-course-dot" style={{ background: course.color }} />
                    <span className="upcoming-row-title">{course.name}</span>
                    <time>{startTime}</time>
                  </button>
                );
              }
              const { task, time } = item;
              return (
                <div key={task.id} className={`upcoming-preview-row ${selectedTaskId === task.id ? 'selected' : ''}`}>
                  <button type="button" className="task-check upcoming-check"
                    aria-label={`完成 ${task.title}`} onClick={() => onToggleComplete(task.id)}>
                    <Check size={12} strokeWidth={3} />
                  </button>
                  <button type="button" className="upcoming-open" onClick={() => onSelectTask(task.id)}>
                    <span className="upcoming-row-title">{task.title}</span>
                    {(time || isTimeWindowTask(task)) && <time>{time}{isTimeWindowTask(task) && ' 开放'}</time>}
                  </button>
                </div>
              );
            })}
          </section>
        );
      })}
      {filtered.length > 4 && (
        <button type="button" className="btn-text upcoming-expand-btn" aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? '收起' : `还有 ${filtered.length - 4} 天`}
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      )}
    </aside>
  );
}
