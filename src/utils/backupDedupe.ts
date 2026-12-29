import type { AppDataSnapshot, CourseItem, TaskItem } from '../types/index.ts';

function normalizeKeyPart(s: string | null | undefined): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildTaskDedupKey(task: TaskItem, listName: string): string {
  return [
    normalizeKeyPart(listName),
    normalizeKeyPart(task.title),
    task.startDate || '',
    task.startTime || '',
    task.dueDate || '',
    task.dueTime || '',
    normalizeKeyPart(task.location),
  ].join('|');
}

function buildCourseDedupKey(course: CourseItem): string {
  const weeksSig =
    Array.isArray(course.weeks) && course.weeks.length > 0
      ? [...new Set(course.weeks)].sort((a, b) => a - b).join(',')
      : `${course.startWeek}-${course.endWeek}:${course.weekType}`;
  return [
    normalizeKeyPart(course.name),
    String(course.dayOfWeek),
    String(course.startPeriod),
    String(course.endPeriod),
    weeksSig,
    normalizeKeyPart(course.location),
  ].join('|');
}

export interface DedupeMergeResult {
  snapshot: AppDataSnapshot;
  skippedTasks: number;
  skippedCourses: number;
}

/**
 * Filters out exact duplicate tasks and courses when merging a local/backup snapshot into cloud data,
 * preventing accidental double-imports from duplicating the user's schedule.
 */
export function dedupeSnapshotForMerge(
  source: AppDataSnapshot,
  existing: AppDataSnapshot,
): DedupeMergeResult {
  const existingListNameById = new Map(existing.lists.map((l) => [l.id, l.name]));
  const sourceListNameById = new Map(source.lists.map((l) => [l.id, l.name]));

  const existingTaskKeys = new Set(
    existing.tasks.map((t) => buildTaskDedupKey(t, existingListNameById.get(t.listId) || '')),
  );

  const keptTasks: TaskItem[] = [];
  let skippedTasks = 0;
  for (const t of source.tasks) {
    const key = buildTaskDedupKey(t, sourceListNameById.get(t.listId) || '');
    if (existingTaskKeys.has(key)) {
      skippedTasks += 1;
      continue;
    }
    existingTaskKeys.add(key);
    keptTasks.push(t);
  }
  const keptTaskIds = new Set(keptTasks.map((t) => t.id));
  const keptSubtasks = source.subtasks.filter((s) => keptTaskIds.has(s.taskId));

  const existingCourseKeys = new Set(existing.courses.map((c) => buildCourseDedupKey(c)));
  const keptCourses: CourseItem[] = [];
  let skippedCourses = 0;
  for (const c of source.courses || []) {
    const key = buildCourseDedupKey(c);
    if (existingCourseKeys.has(key)) {
      skippedCourses += 1;
      continue;
    }
    existingCourseKeys.add(key);
    keptCourses.push(c);
  }

  return {
    snapshot: {
      ...source,
      tasks: keptTasks,
      subtasks: keptSubtasks,
      courses: keptCourses,
    },
    skippedTasks,
    skippedCourses,
  };
}
