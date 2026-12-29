import type {
  AiConfig,
  CourseItem,
  Subtask,
  TaskItem,
  TaskList,
  TimetableSettings,
} from '../types/index.ts';

export type OfflineSyncOp =
  | { type: 'upsert_list'; list: TaskList }
  | { type: 'delete_list'; listId: string }
  | { type: 'upsert_task'; task: TaskItem }
  | { type: 'upsert_tasks'; tasks: TaskItem[] }
  | { type: 'delete_task'; taskId: string }
  | { type: 'delete_tasks'; taskIds: string[] }
  | { type: 'upsert_subtask'; subtask: Subtask }
  | { type: 'upsert_subtasks'; subtasks: Subtask[] }
  | { type: 'delete_subtask'; subtaskId: string }
  | { type: 'delete_subtasks'; subtaskIds: string[] }
  | { type: 'upsert_course'; course: CourseItem }
  | { type: 'replace_courses'; courses: CourseItem[]; replaceAll: boolean }
  | { type: 'delete_course'; courseId: string }
  | { type: 'delete_courses'; courseIds: string[] }
  | { type: 'upsert_timetable_settings'; settings: TimetableSettings }
  | { type: 'upsert_ai_config'; timetableSettings: TimetableSettings; aiConfig: AiConfig };

export interface QueuedSyncEntry {
  id: string;
  op: OfflineSyncOp;
  enqueuedAt: number;
}

const QUEUE_KEY_PREFIX = 'gts_offline_sync_queue_v1_';
// Keep unsaved operations available for replay if the device has run out of storage.
const inMemoryQueues = new Map<string, QueuedSyncEntry[]>();

export function hasVolatileQueue(userId: string): boolean {
  return (inMemoryQueues.get(userId)?.length ?? 0) > 0;
}

function getStorageKey(userId: string): string {
  return `${QUEUE_KEY_PREFIX}${userId}`;
}

export function loadOfflineSyncQueue(userId: string): QueuedSyncEntry[] {
  if (!userId) return [];
  const pending = inMemoryQueues.get(userId);
  if (pending) return pending;
  try {
    const raw = localStorage.getItem(getStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is QueuedSyncEntry =>
        Boolean(item && typeof item.id === 'string' && item.op && typeof item.op.type === 'string'),
    );
  } catch {
    return [];
  }
}

export function saveOfflineSyncQueue(userId: string, entries: QueuedSyncEntry[]): void {
  if (!userId) return;
  try {
    if (entries.length === 0) localStorage.removeItem(getStorageKey(userId));
    else localStorage.setItem(getStorageKey(userId), JSON.stringify(entries));
    inMemoryQueues.delete(userId);
  } catch {
    inMemoryQueues.set(userId, entries);
  }
}

export function clearOfflineSyncQueue(userId: string): void {
  saveOfflineSyncQueue(userId, []);
}

function stripTasksAndSubtasks(
  queue: QueuedSyncEntry[],
  removedTaskIds: Set<string>,
): QueuedSyncEntry[] {
  if (removedTaskIds.size === 0) return queue;
  const out: QueuedSyncEntry[] = [];
  for (const entry of queue) {
    const op = entry.op;
    if (op.type === 'upsert_task' && removedTaskIds.has(op.task.id)) continue;
    if (op.type === 'upsert_tasks') {
      const remaining = op.tasks.filter((t) => !removedTaskIds.has(t.id));
      if (remaining.length === 0) continue;
      if (remaining.length !== op.tasks.length) {
        out.push({ ...entry, op: { type: 'upsert_tasks', tasks: remaining } });
        continue;
      }
    }
    if (op.type === 'upsert_subtask' && removedTaskIds.has(op.subtask.taskId)) continue;
    if (op.type === 'upsert_subtasks') {
      const remaining = op.subtasks.filter((s) => !removedTaskIds.has(s.taskId));
      if (remaining.length === 0) continue;
      if (remaining.length !== op.subtasks.length) {
        out.push({ ...entry, op: { type: 'upsert_subtasks', subtasks: remaining } });
        continue;
      }
    }
    out.push(entry);
  }
  return out;
}

/**
 * Pure compactor: merges redundant operations on the same entity while preserving order
 * across dependent operations (e.g., list creation before tasks referencing that list)
 * and cascade-pruning orphan child upserts when a parent list or task is deleted offline.
 */
export function compactOfflineSyncQueue(
  existing: QueuedSyncEntry[],
  incoming: OfflineSyncOp[],
  makeId: () => string = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
): QueuedSyncEntry[] {
  let queue = [...existing];
  for (const op of incoming) {
    const entry = { id: makeId(), op, enqueuedAt: Date.now() };
    if (op.type === 'upsert_task') {
      // Replacing a parent at the tail would replay its children first. Give the
      // replacement a fresh id so an in-flight acknowledgement cannot delete it.
      let replaced = false;
      for (let i = queue.length - 1; i >= 0; i--) {
        const previous = queue[i].op;
        if (previous.type === 'upsert_tasks' && previous.tasks.some(t => t.id === op.task.id)) break;
        if (previous.type !== 'upsert_task' || previous.task.id !== op.task.id) continue;
        if (previous.task.listId === op.task.listId) {
          queue[i] = entry;
          replaced = true;
        }
        break;
      }
      if (replaced) continue;
    } else if (op.type === 'delete_task') {
      queue = stripTasksAndSubtasks(queue, new Set([op.taskId])).filter(
        (e) => !(e.op.type === 'delete_task' && e.op.taskId === op.taskId),
      );
    } else if (op.type === 'delete_tasks') {
      const idSet = new Set(op.taskIds);
      queue = stripTasksAndSubtasks(queue, idSet).filter(
        (e) => !(e.op.type === 'delete_task' && idSet.has(e.op.taskId)),
      );
    } else if (op.type === 'upsert_list') {
      const index = queue.findIndex(e => e.op.type === 'upsert_list' && e.op.list.id === op.list.id);
      if (index >= 0) {
        queue[index] = entry;
        continue;
      }
    } else if (op.type === 'delete_list') {
      // A task moving between lists needs the original operations in order, so
      // the move reaches the server before the original list is removed.
      const orphanTaskIds = new Set<string>();
      const otherTaskIds = new Set<string>();
      for (const e of queue) {
        const tasks = e.op.type === 'upsert_task' ? [e.op.task] : e.op.type === 'upsert_tasks' ? e.op.tasks : [];
        for (const task of tasks) {
          (task.listId === op.listId ? orphanTaskIds : otherTaskIds).add(task.id);
        }
      }
      if ([...orphanTaskIds].some(id => otherTaskIds.has(id))) {
        queue.push(entry);
        continue;
      }
      queue = stripTasksAndSubtasks(queue, orphanTaskIds).filter(
        (e) =>
          !(e.op.type === 'upsert_list' && e.op.list.id === op.listId) &&
          !(e.op.type === 'delete_list' && e.op.listId === op.listId),
      );
    } else if (op.type === 'upsert_subtask') {
      queue = queue.filter(
        (e) => !(e.op.type === 'upsert_subtask' && e.op.subtask.id === op.subtask.id),
      );
    } else if (op.type === 'delete_subtask') {
      queue = queue.filter(
        (e) =>
          !(e.op.type === 'upsert_subtask' && e.op.subtask.id === op.subtaskId) &&
          !(e.op.type === 'delete_subtask' && e.op.subtaskId === op.subtaskId),
      );
    } else if (op.type === 'upsert_course') {
      queue = queue.filter(
        (e) => !(e.op.type === 'upsert_course' && e.op.course.id === op.course.id),
      );
    } else if (op.type === 'delete_course') {
      queue = queue.filter(
        (e) =>
          !(e.op.type === 'upsert_course' && e.op.course.id === op.courseId) &&
          !(e.op.type === 'delete_course' && e.op.courseId === op.courseId),
      );
    } else if (op.type === 'replace_courses' && op.replaceAll) {
      queue = queue.filter(
        (e) =>
          e.op.type !== 'upsert_course' &&
          e.op.type !== 'delete_course' &&
          e.op.type !== 'delete_courses' &&
          e.op.type !== 'replace_courses',
      );
    } else if (op.type === 'upsert_timetable_settings') {
      queue = queue.filter((e) => e.op.type !== 'upsert_timetable_settings');
    } else if (op.type === 'upsert_ai_config') {
      queue = queue.filter((e) => e.op.type !== 'upsert_ai_config');
    }

    queue.push(entry);
  }
  return queue;
}

export function enqueueOfflineSyncOps(userId: string, ops: OfflineSyncOp[]): QueuedSyncEntry[] {
  if (!userId || ops.length === 0) return [];
  const next = compactOfflineSyncQueue(loadOfflineSyncQueue(userId), ops);
  saveOfflineSyncQueue(userId, next);
  return next;
}

/**
 * Sequentially replays queued entries with the provided executor.
 * Stops at the first failure so dependent ordering is preserved and failed entries stay queued.
 */
export async function flushOfflineSyncQueueEntries(
  userId: string,
  executeOp: (op: OfflineSyncOp) => Promise<void>,
): Promise<{ flushedCount: number; remainingCount: number; error: Error | null }> {
  let flushedCount = 0;
  while (true) {
    const current = loadOfflineSyncQueue(userId);
    if (current.length === 0) {
      return { flushedCount, remainingCount: 0, error: null };
    }
    const head = current[0];
    try {
      await executeOp(head.op);
      // Reload fresh queue in case new ops were enqueued concurrently while head was in flight
      const latest = loadOfflineSyncQueue(userId).filter((e) => e.id !== head.id);
      saveOfflineSyncQueue(userId, latest);
      flushedCount += 1;
    } catch (err) {
      const latest = loadOfflineSyncQueue(userId);
      return {
        flushedCount,
        remainingCount: latest.length,
        error: err instanceof Error ? err : new Error(String(err || '同步失败')),
      };
    }
  }
}
