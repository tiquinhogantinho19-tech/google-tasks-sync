import type { ResolvedCourseSession } from '../utils/timetable';

interface CourseLineProps {
  session: Pick<ResolvedCourseSession, 'course' | 'startTime' | 'endTime'>;
  showPeriod?: boolean;
  onOpen: () => void;
}

/** The same time column and course marker are used on all three schedule pages. */
export function CourseLine({ session, showPeriod, onOpen }: CourseLineProps) {
  const { course, startTime, endTime } = session;
  const details = [course.location, showPeriod && course.teacher].filter(Boolean).join(' · ');
  const periods = course.startPeriod === course.endPeriod
    ? `第 ${course.startPeriod} 节`
    : `${course.startPeriod}–${course.endPeriod} 节`;
  return (
    <button type="button" className="course-line" onClick={onOpen}>
      <span className="course-line-time">
        <time>{startTime}</time>
        <time>{endTime}</time>
      </span>
      <span className="course-line-mark" style={{ backgroundColor: course.color }} />
      <span className="course-line-info">
        <strong>{course.name}</strong>
        {details && <span>{details}</span>}
      </span>
      {showPeriod && <span className="course-line-period">{periods}</span>}
    </button>
  );
}
