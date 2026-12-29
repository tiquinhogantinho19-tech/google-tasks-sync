import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type {
  AiConfig,
  AppDataSnapshot,
  CourseItem,
  RepeatRule,
  Subtask,
  TaskItem,
  TaskList,
  TimetableSettings,
  WeekParity,
} from '../types';
import { generateId, nowIso } from '../utils/id.ts';
import { createDefaultTimetableSettings } from '../utils/timetable.ts';
import { dedupeSnapshotForMerge } from '../utils/backupDedupe.ts';
import { prepareAiConfigForCloudSync } from './aiConfigStore.ts';
import type { OfflineSyncOp } from './offlineSyncQueue';

const BATCH_CHUNK_SIZE = 200;
const SAFE_REPLACE_COURSE_QUOTA_CEILING = 290;

function chunkArray<T>(items: T[], size = BATCH_CHUNK_SIZE): T[][] {
  if (items.length <= size) return items.length > 0 ? [items] : [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

interface DbTaskList {
  id: string;
  user_id: string;
  name: string;
  color: string;
  sort_order: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

interface DbTask {
  id: string;
  user_id: string;
  list_id: string;
  title: string;
  notes: string;
  location?: string | null;
  start_date: string | null;
  start_time: string | null;
  due_date: string | null;
  due_time: string | null;
  tags?: string[] | null;
  repeat_rule: string;
  is_starred: boolean;
  is_completed: boolean;
  completed_at: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface DbSubtask {
  id: string;
  user_id: string;
  task_id: string;
  title: string;
  is_completed: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface DbCourse {
  id: string;
  user_id: string;
  name: string;
  teacher: string;
  location: string;
  day_of_week: number;
  start_period: number;
  end_period: number;
  start_time: string | null;
  end_time: string | null;
  start_week: number;
  end_week: number;
  week_type: string;
  weeks: number[] | null;
  color: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

interface DbUserSettings {
  user_id: string;
  timetable_settings: TimetableSettings;
  ai_config?: AiConfig | null;
  updated_at: string;
}

function fromDbList(row: DbTaskList): TaskList {
  return {
    id: row.id,
    name: row.name,
    color: row.color || '#1A73E8',
    sortOrder: row.sort_order ?? 0,
    isDefault: Boolean(row.is_default),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDbList(list: TaskList, userId: string): DbTaskList {
  return {
    id: list.id,
    user_id: userId,
    name: list.name,
    color: list.color,
    sort_order: list.sortOrder,
    is_default: Boolean(list.isDefault),
    created_at: list.createdAt,
    updated_at: list.updatedAt,
  };
}

function fromDbTask(row: DbTask): TaskItem {
  const validRules: RepeatRule[] = ['none', 'daily', 'weekdays', 'weekly', 'monthly'];
  const repeatRule = validRules.includes(row.repeat_rule as RepeatRule)
    ? (row.repeat_rule as RepeatRule)
    : 'none';
  return {
    id: row.id,
    listId: row.list_id,
    title: row.title,
    notes: row.notes || '',
    location: row.location || '',
    startDate: row.start_date || null,
    startTime: row.start_time || null,
    dueDate: row.due_date || null,
    dueTime: row.due_time || null,
    tags: Array.isArray(row.tags) ? row.tags.filter((x): x is string => typeof x === 'string') : [],
    repeatRule,
    isStarred: Boolean(row.is_starred),
    isCompleted: Boolean(row.is_completed),
    completedAt: row.completed_at || null,
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDbTask(task: TaskItem, userId: string): DbTask {
  return {
    id: task.id,
    user_id: userId,
    list_id: task.listId,
    title: task.title,
    notes: task.notes,
    location: (task.location || '').trim(),
    start_date: task.startDate || null,
    start_time: task.startTime || null,
    due_date: task.dueDate,
    due_time: task.dueTime,
    tags: Array.isArray(task.tags) ? task.tags : [],
    repeat_rule: task.repeatRule,
    is_starred: task.isStarred,
    is_completed: task.isCompleted,
    completed_at: task.completedAt,
    sort_order: task.sortOrder,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
  };
}

function fromDbSubtask(row: DbSubtask): Subtask {
  return {
    id: row.id,
    taskId: row.task_id,
    title: row.title,
    isCompleted: Boolean(row.is_completed),
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDbSubtask(sub: Subtask, userId: string): DbSubtask {
  return {
    id: sub.id,
    user_id: userId,
    task_id: sub.taskId,
    title: sub.title,
    is_completed: sub.isCompleted,
    sort_order: sub.sortOrder,
    created_at: sub.createdAt,
    updated_at: sub.updatedAt,
  };
}

function fromDbCourse(row: DbCourse): CourseItem {
  const weekType: WeekParity =
    row.week_type === 'odd' || row.week_type === 'even' ? row.week_type : 'all';
  return {
    id: row.id,
    name: row.name,
    teacher: row.teacher || '',
    location: row.location || '',
    dayOfWeek: row.day_of_week || 1,
    startPeriod: row.start_period || 1,
    endPeriod: row.end_period || 2,
    startTime: row.start_time || undefined,
    endTime: row.end_time || undefined,
    startWeek: row.start_week || 1,
    endWeek: row.end_week || 16,
    weekType,
    weeks: Array.isArray(row.weeks) && row.weeks.length > 0 ? row.weeks : undefined,
    color: row.color || '#1A73E8',
    notes: row.notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDbCourse(course: CourseItem, userId: string): DbCourse {
  return {
    id: course.id,
    user_id: userId,
    name: course.name,
    teacher: course.teacher,
    location: course.location,
    day_of_week: course.dayOfWeek,
    start_period: course.startPeriod,
    end_period: course.endPeriod,
    start_time: course.startTime || null,
    end_time: course.endTime || null,
    start_week: course.startWeek,
    end_week: course.endWeek,
    week_type: course.weekType,
    weeks: course.weeks && course.weeks.length > 0 ? course.weeks : null,
    color: course.color,
    notes: course.notes,
    created_at: course.createdAt,
    updated_at: course.updatedAt,
  };
}

// PostgREST can cap a response below the account's task or subtask quota.
// A stable secondary sort is necessary when several rows share a sort order.
async function fetchTaskRows<T extends { id: string }>(
  client: SupabaseClient,
  userId: string,
  table: 'tasks' | 'subtasks',
): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  const pageSize = 1000;
  let total: number | null = null;
  for (;;) {
    const { data, error, count } = await client.from(table)
      .select('*', { count: 'exact' }).eq('user_id', userId)
      .order('sort_order').order('id').range(rows.length, rows.length + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as T[];
    if (total !== null && count !== total) throw new Error('任务数量已变化，请重新同步。');
    total = count;
    for (const row of page) {
      if (seen.has(row.id)) throw new Error('任务顺序已变化，请重新同步。');
      seen.add(row.id);
      rows.push(row);
    }
    if (total === null ? page.length < pageSize : rows.length === total) return rows;
    if (!page.length || (total !== null && rows.length > total)) {
      throw new Error('任务读取不完整，请重新同步。');
    }
  }
}

export async function fetchAllCloudData(
  client: SupabaseClient,
  userId: string,
): Promise<{ snapshot: AppDataSnapshot; aiConfig: AiConfig | null }> {
  const [listsRes, taskRows, subtaskRows, coursesRes, settingsRes] = await Promise.all([
    client.from('task_lists').select('*').eq('user_id', userId).order('sort_order', { ascending: true }),
    fetchTaskRows<DbTask>(client, userId, 'tasks'),
    fetchTaskRows<DbSubtask>(client, userId, 'subtasks'),
    client.from('courses').select('*').eq('user_id', userId).order('day_of_week', { ascending: true }),
    client.from('user_settings').select('*').eq('user_id', userId).maybeSingle(),
  ]);

  if (listsRes.error) throw new Error(listsRes.error.message);

  let lists = ((listsRes.data as DbTaskList[]) || []).map(fromDbList);
  const tasks = taskRows.map(fromDbTask);
  const subtasks = subtaskRows.map(fromDbSubtask);

  // A failed query is not an empty timetable. Keep the previous complete snapshot on error.
  if (coursesRes.error) throw new Error('课表读取失败，已保留本机数据。请重试或检查数据库结构。');
  if (settingsRes.error) throw new Error('设置读取失败，已保留本机数据。请重试或检查数据库结构。');
  const courses = ((coursesRes.data as DbCourse[]) || []).map(fromDbCourse);
  const settingsData = settingsRes.data as DbUserSettings | null;
  const timetableSettings = settingsData?.timetable_settings || createDefaultTimetableSettings();
  const aiConfig = settingsData?.ai_config ?? null;

  if (lists.length === 0) {
    const now = nowIso();
    const defaultList: TaskList = {
      id: generateId(),
      name: '我的任务',
      color: '#1A73E8',
      sortOrder: 0,
      isDefault: true,
      createdAt: now,
      updatedAt: now,
    };
    await upsertCloudList(client, userId, defaultList);
    lists = [defaultList];
  }

  return { snapshot: { lists, tasks, subtasks, courses, timetableSettings }, aiConfig };
}

export async function upsertCloudList(
  client: SupabaseClient,
  userId: string,
  list: TaskList,
): Promise<void> {
  const { error } = await client.from('task_lists').upsert(toDbList(list, userId));
  if (error) throw new Error(error.message);
}

export async function deleteCloudList(
  client: SupabaseClient,
  userId: string,
  listId: string,
): Promise<void> {
  const { error } = await client.from('task_lists').delete().eq('id', listId).eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function upsertCloudTask(
  client: SupabaseClient,
  userId: string,
  task: TaskItem,
): Promise<void> {
  const { error } = await client.from('tasks').upsert(toDbTask(task, userId));
  if (error) throw new Error(error.message);
}

export async function upsertCloudTasksBatch(
  client: SupabaseClient,
  userId: string,
  tasks: TaskItem[],
): Promise<void> {
  for (const chunk of chunkArray(tasks)) {
    const { error } = await client.from('tasks').upsert(chunk.map((t) => toDbTask(t, userId)));
    if (error) throw new Error(error.message);
  }
}

export async function deleteCloudTask(
  client: SupabaseClient,
  userId: string,
  taskId: string,
): Promise<void> {
  const { error } = await client.from('tasks').delete().eq('id', taskId).eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function deleteCloudTasksBatch(
  client: SupabaseClient,
  userId: string,
  taskIds: string[],
): Promise<void> {
  for (const chunk of chunkArray(taskIds)) {
    const { error } = await client.from('tasks').delete().in('id', chunk).eq('user_id', userId);
    if (error) throw new Error(error.message);
  }
}

export async function upsertCloudSubtask(
  client: SupabaseClient,
  userId: string,
  subtask: Subtask,
): Promise<void> {
  const { error } = await client.from('subtasks').upsert(toDbSubtask(subtask, userId));
  if (error) throw new Error(error.message);
}

export async function upsertCloudSubtasksBatch(
  client: SupabaseClient,
  userId: string,
  subtasks: Subtask[],
): Promise<void> {
  for (const chunk of chunkArray(subtasks)) {
    const { error } = await client.from('subtasks').upsert(chunk.map((s) => toDbSubtask(s, userId)));
    if (error) throw new Error(error.message);
  }
}

export async function deleteCloudSubtask(
  client: SupabaseClient,
  userId: string,
  subtaskId: string,
): Promise<void> {
  const { error } = await client.from('subtasks').delete().eq('id', subtaskId).eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function deleteCloudSubtasksBatch(
  client: SupabaseClient,
  userId: string,
  subtaskIds: string[],
): Promise<void> {
  for (const chunk of chunkArray(subtaskIds)) {
    const { error } = await client.from('subtasks').delete().in('id', chunk).eq('user_id', userId);
    if (error) throw new Error(error.message);
  }
}

export async function upsertCloudCourse(
  client: SupabaseClient,
  userId: string,
  course: CourseItem,
): Promise<void> {
  const { error } = await client.from('courses').upsert(toDbCourse(course, userId));
  if (error) throw new Error(error.message);
}

export async function replaceOrAppendCloudCourses(
  client: SupabaseClient,
  userId: string,
  courses: CourseItem[],
  replaceAll: boolean,
): Promise<void> {
  if (!replaceAll) {
    for (const chunk of chunkArray(courses)) {
      const { error } = await client.from('courses').upsert(chunk.map((c) => toDbCourse(c, userId)));
      if (error) throw new Error(error.message);
    }
    return;
  }

  if (courses.length === 0) {
    const { error: delErr } = await client.from('courses').delete().eq('user_id', userId);
    if (delErr) throw new Error(delErr.message);
    return;
  }

  // Crash-safe replace: upsert new courses first whenever total rows stay under the DB quota trigger,
  // then delete only stale IDs so a mid-flight network error never wipes the user's cloud timetable.
  const { data: existingRows, error: listErr } = await client
    .from('courses')
    .select('id')
    .eq('user_id', userId);
  if (listErr) throw new Error(listErr.message);

  const newIdSet = new Set(courses.map((c) => c.id));
  const staleIds = ((existingRows as Array<{ id: string }>) || [])
    .map((r) => r.id)
    .filter((id) => !newIdSet.has(id));

  if (staleIds.length + courses.length <= SAFE_REPLACE_COURSE_QUOTA_CEILING) {
    for (const chunk of chunkArray(courses)) {
      const { error } = await client.from('courses').upsert(chunk.map((c) => toDbCourse(c, userId)));
      if (error) throw new Error(error.message);
    }
    if (staleIds.length > 0) {
      await deleteCloudCoursesBatch(client, userId, staleIds);
    }
    return;
  }

  const { error: delErr } = await client.from('courses').delete().eq('user_id', userId);
  if (delErr) throw new Error(delErr.message);
  for (const chunk of chunkArray(courses)) {
    const { error } = await client.from('courses').upsert(chunk.map((c) => toDbCourse(c, userId)));
    if (error) throw new Error(error.message);
  }
}

export async function deleteCloudCourse(
  client: SupabaseClient,
  userId: string,
  courseId: string,
): Promise<void> {
  const { error } = await client.from('courses').delete().eq('id', courseId).eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function deleteCloudCoursesBatch(
  client: SupabaseClient,
  userId: string,
  courseIds: string[],
): Promise<void> {
  for (const chunk of chunkArray(courseIds)) {
    const { error } = await client
      .from('courses')
      .delete()
      .in('id', chunk)
      .eq('user_id', userId);
    if (error) throw new Error(error.message);
  }
}

export async function upsertCloudTimetableSettings(
  client: SupabaseClient,
  userId: string,
  settings: TimetableSettings,
): Promise<void> {
  const { error } = await client.from('user_settings').upsert({
    user_id: userId,
    timetable_settings: settings,
    updated_at: nowIso(),
  });
  if (error) throw new Error(error.message);
}

export async function upsertCloudAiConfig(
  client: SupabaseClient,
  userId: string,
  timetableSettings: TimetableSettings,
  aiConfig: AiConfig,
): Promise<void> {
  // Only a brand-new row needs timetable_settings. An offline preference edit
  // must never roll back semester changes made on another device.
  const fields = { ai_config: prepareAiConfigForCloudSync(aiConfig), updated_at: nowIso() };
  const update = async () => {
    const { error, data } = await client.from('user_settings').update(fields)
      .eq('user_id', userId).select('user_id');
    if (error) throw new Error(error.message);
    return Boolean(data?.length);
  };
  if (await update()) return;
  const { error } = await client.from('user_settings').insert({
    user_id: userId, timetable_settings: timetableSettings, ...fields,
  });
  if (!error) return;
  if (error.code === '23505' && await update()) return;
  throw new Error(error.message);
}

export async function executeOfflineSyncOp(
  client: SupabaseClient,
  userId: string,
  op: OfflineSyncOp,
): Promise<void> {
  switch (op.type) {
    case 'upsert_list':
      return upsertCloudList(client, userId, op.list);
    case 'delete_list':
      return deleteCloudList(client, userId, op.listId);
    case 'upsert_task':
      return upsertCloudTask(client, userId, op.task);
    case 'upsert_tasks':
      return upsertCloudTasksBatch(client, userId, op.tasks);
    case 'delete_task':
      return deleteCloudTask(client, userId, op.taskId);
    case 'delete_tasks':
      return deleteCloudTasksBatch(client, userId, op.taskIds);
    case 'upsert_subtask':
      return upsertCloudSubtask(client, userId, op.subtask);
    case 'upsert_subtasks':
      return upsertCloudSubtasksBatch(client, userId, op.subtasks);
    case 'delete_subtask':
      return deleteCloudSubtask(client, userId, op.subtaskId);
    case 'delete_subtasks':
      return deleteCloudSubtasksBatch(client, userId, op.subtaskIds);
    case 'upsert_course':
      return upsertCloudCourse(client, userId, op.course);
    case 'replace_courses':
      return replaceOrAppendCloudCourses(client, userId, op.courses, op.replaceAll);
    case 'delete_course':
      return deleteCloudCourse(client, userId, op.courseId);
    case 'delete_courses':
      return deleteCloudCoursesBatch(client, userId, op.courseIds);
    case 'upsert_timetable_settings':
      return upsertCloudTimetableSettings(client, userId, op.settings);
    case 'upsert_ai_config':
      return upsertCloudAiConfig(client, userId, op.timetableSettings, op.aiConfig);
  }
}

export interface CloudMigrateSummary {
  addedTasks: number;
  skippedTasks: number;
  addedCourses: number;
  skippedCourses: number;
}

/**
 * 将本地/备份数据（列表 + 任务 + 子任务 + 课表 + 学期配置）去重后合并上传到云端
 */
export async function migrateSnapshotToCloud(
  client: SupabaseClient,
  userId: string,
  rawSource: AppDataSnapshot,
  existingCloud: AppDataSnapshot,
): Promise<CloudMigrateSummary> {
  const { snapshot: source, skippedTasks, skippedCourses } = dedupeSnapshotForMerge(
    rawSource,
    existingCloud,
  );
  const listIdMap = new Map<string, string>();
  const newLists: TaskList[] = [];

  for (const localList of source.lists) {
    const matched = existingCloud.lists.find(
      (c) => c.name.trim().toLowerCase() === localList.name.trim().toLowerCase(),
    );
    if (matched) {
      listIdMap.set(localList.id, matched.id);
    } else {
      const freshId = generateId();
      listIdMap.set(localList.id, freshId);
      newLists.push({
        ...localList,
        id: freshId,
        isDefault: false,
        sortOrder: existingCloud.lists.length + newLists.length,
        updatedAt: nowIso(),
      });
    }
  }

  if (newLists.length > 0) {
    const { error } = await client.from('task_lists').insert(newLists.map((l) => toDbList(l, userId)));
    if (error) throw new Error(error.message);
  }

  const fallbackListId = existingCloud.lists[0]?.id || newLists[0]?.id;
  const taskIdMap = new Map<string, string>();
  const newTasks: TaskItem[] = source.tasks.map((t, index) => {
    const freshId = generateId();
    taskIdMap.set(t.id, freshId);
    return {
      ...t,
      id: freshId,
      listId: listIdMap.get(t.listId) || fallbackListId,
      sortOrder: existingCloud.tasks.length + index,
      updatedAt: nowIso(),
    };
  });

  for (const chunk of chunkArray(newTasks)) {
    const { error } = await client.from('tasks').insert(chunk.map((t) => toDbTask(t, userId)));
    if (error) throw new Error(error.message);
  }

  const newSubtasks: Subtask[] = source.subtasks
    .filter((s) => taskIdMap.has(s.taskId))
    .map((s) => ({
      ...s,
      id: generateId(),
      taskId: taskIdMap.get(s.taskId)!,
      updatedAt: nowIso(),
    }));

  for (const chunk of chunkArray(newSubtasks)) {
    const { error } = await client.from('subtasks').insert(chunk.map((s) => toDbSubtask(s, userId)));
    if (error) throw new Error(error.message);
  }

  let addedCourses = 0;
  if (source.courses && source.courses.length > 0) {
    const newCourses: CourseItem[] = source.courses.map((c) => ({
      ...c,
      id: generateId(),
      updatedAt: nowIso(),
    }));
    for (const chunk of chunkArray(newCourses)) {
      const { error } = await client.from('courses').insert(chunk.map((c) => toDbCourse(c, userId)));
      if (error) {
        // Non-fatal if user hasn't run updated schema yet
        console.warn('Skip courses migration:', error.message);
        break;
      }
      addedCourses += chunk.length;
    }
  }

  if (source.timetableSettings && existingCloud.courses.length === 0) {
    await upsertCloudTimetableSettings(client, userId, source.timetableSettings).catch(() => {});
  }

  return {
    addedTasks: newTasks.length,
    skippedTasks,
    addedCourses,
    skippedCourses,
  };
}

export function subscribeCloudRealtime(
  client: SupabaseClient,
  userId: string,
  onRemoteChange: () => void,
): () => void {
  let timer: number | undefined;
  const scheduleRefresh = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      onRemoteChange();
    }, 280);
  };

  const channel: RealtimeChannel = client
    .channel(`tasks-sync-${userId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'task_lists', filter: `user_id=eq.${userId}` },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'tasks', filter: `user_id=eq.${userId}` },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'subtasks', filter: `user_id=eq.${userId}` },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'courses', filter: `user_id=eq.${userId}` },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'user_settings', filter: `user_id=eq.${userId}` },
      scheduleRefresh,
    )
    .subscribe();

  return () => {
    window.clearTimeout(timer);
    client.removeChannel(channel);
  };
}
