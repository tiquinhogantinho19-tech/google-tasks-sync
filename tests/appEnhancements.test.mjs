// Node 22.13+：node --experimental-strip-types --test tests/appEnhancements.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearOfflineSyncQueue,
  compactOfflineSyncQueue,
  enqueueOfflineSyncOps,
  flushOfflineSyncQueueEntries,
  loadOfflineSyncQueue,
} from '../src/services/offlineSyncQueue.ts';
import {
  createDefaultAiConfig,
  mergeRemoteAiConfig,
  prepareAiConfigForCloudSync,
} from '../src/services/aiConfigStore.ts';
import { compareSemver } from '../src/utils/appUpdate.ts';
import { findUpcomingReminders } from '../src/utils/reminders.ts';
import {
  clearAiChatHistory,
  loadAiChatHistory,
  saveAiChatHistory,
} from '../src/utils/aiChatHistory.ts';
import { computeNextRepeatDates } from '../src/utils/date.ts';
import { dedupeSnapshotForMerge } from '../src/utils/backupDedupe.ts';
import { buildScheduleIcs } from '../src/utils/icsExport.ts';
import { findCourseTimeConflicts } from '../src/utils/timetable.ts';
import { getCnHolidayInfo } from '../src/utils/cnHolidays.ts';

function installMemoryStorage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  return store;
}

function makeTask(overrides = {}) {
  return {
    id: 'task-1',
    listId: 'list-1',
    title: '作业一',
    notes: '',
    isCompleted: false,
    isStarred: false,
    tags: [],
    sortOrder: 0,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

function makeCourse(overrides = {}) {
  return {
    id: 'course-1',
    name: '高等数学',
    teacher: '张老师',
    location: '教A201',
    dayOfWeek: 1,
    startPeriod: 3,
    endPeriod: 4,
    startWeek: 1,
    endWeek: 18,
    weekType: 'all',
    color: '#1a73e8',
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

test('compactOfflineSyncQueue: coalesces upserts, cancels deleted items, and collapses replaceAll courses', () => {
  const t1v1 = makeTask({ id: 't1', title: '初稿' });
  const t1v2 = makeTask({ id: 't1', title: '终稿' });
  const t2 = makeTask({ id: 't2', title: '稍后删除' });
  const c1 = makeCourse({ id: 'c1', name: '旧课' });
  const c2 = makeCourse({ id: 'c2', name: '新课' });

  const q = compactOfflineSyncQueue([], [
    { type: 'upsert_task', task: t1v1 },
    { type: 'upsert_task', task: t2 },
    { type: 'upsert_task', task: t1v2 },
    { type: 'delete_task', taskId: 't2' },
    { type: 'upsert_course', course: c1 },
    { type: 'replace_courses', courses: [c2], replaceAll: true },
  ]);

  assert.equal(q.length, 3);
  assert.equal(q[0].op.type, 'upsert_task');
  assert.equal(q[0].op.task.title, '终稿');
  assert.equal(q[1].op.type, 'delete_task');
  assert.equal(q[1].op.taskId, 't2');
  assert.equal(q[2].op.type, 'replace_courses');
  assert.equal(q[2].op.courses[0].name, '新课');
});

test('flushOfflineSyncQueueEntries: replays FIFO and keeps remaining ops on mid-queue failure', async () => {
  installMemoryStorage();
  const uid = 'user-offline-test';
  clearOfflineSyncQueue(uid);

  enqueueOfflineSyncOps(uid, [
    { type: 'upsert_task', task: makeTask({ id: 't1', title: '1' }) },
    { type: 'upsert_task', task: makeTask({ id: 't2', title: '2' }) },
    { type: 'delete_task', taskId: 't3' },
  ]);
  assert.equal(loadOfflineSyncQueue(uid).length, 3);

  const executed = [];
  const res1 = await flushOfflineSyncQueueEntries(uid, async (op) => {
    if (op.type === 'upsert_task' && op.task.id === 't2') {
      throw new Error('network down');
    }
    executed.push(op.type === 'upsert_task' ? op.task.id : op.taskId);
  });

  assert.equal(res1.flushedCount, 1);
  assert.equal(res1.remainingCount, 2);
  assert.match(res1.error?.message || '', /network down/);
  assert.deepEqual(executed, ['t1']);
  assert.equal(loadOfflineSyncQueue(uid).length, 2);

  // Reconnect and flush remaining ops
  const res2 = await flushOfflineSyncQueueEntries(uid, async (op) => {
    executed.push(op.type === 'upsert_task' ? op.task.id : op.taskId);
  });
  assert.equal(res2.flushedCount, 2);
  assert.equal(res2.remainingCount, 0);
  assert.equal(res2.error, null);
  assert.deepEqual(executed, ['t1', 't2', 't3']);
  assert.equal(loadOfflineSyncQueue(uid).length, 0);
});

test('prepareAiConfigForCloudSync & mergeRemoteAiConfig: respects local-only key protection', () => {
  const local = {
    ...createDefaultAiConfig(),
    model: 'deepseek-chat',
    apiKey: 'sk-local-secret',
    ocrApiKey: 'glm-local-secret',
    syncKeysToCloud: false,
  };

  const cloudPayload = prepareAiConfigForCloudSync(local);
  assert.equal(cloudPayload.apiKey, '');
  assert.equal(cloudPayload.ocrApiKey, '');
  assert.equal(cloudPayload.model, 'deepseek-chat');
  assert.equal(cloudPayload.syncKeysToCloud, false);

  // Remote config arrives without keys -> local keys must stay intact
  const remoteUpdated = {
    ...cloudPayload,
    model: 'qwen-plus',
  };
  const merged = mergeRemoteAiConfig(remoteUpdated, local);
  assert.equal(merged.model, 'qwen-plus');
  assert.equal(merged.apiKey, 'sk-local-secret');
  assert.equal(merged.ocrApiKey, 'glm-local-secret');

  // When syncKeysToCloud is enabled, keys are uploaded normally
  const synced = prepareAiConfigForCloudSync({ ...local, syncKeysToCloud: true });
  assert.equal(synced.apiKey, 'sk-local-secret');
  assert.equal(synced.ocrApiKey, 'glm-local-secret');
});

test('compareSemver: handles leading v, multi-digit components, and pre-release tags', () => {
  assert.equal(compareSemver('1.2.1', '1.2.0'), 1);
  assert.equal(compareSemver('v1.10.0', 'v1.2.9'), 1);
  assert.equal(compareSemver('v1.2.0', '1.2.0'), 0);
  assert.equal(compareSemver('1.1.9', '1.2.0'), -1);
  assert.equal(compareSemver('2.0.0-beta.1', '1.9.9'), 1);
});

test('findUpcomingReminders: surfaces near-term classes, open-window deadlines, and exams cleanly', () => {
  // 2026-12-28 is Monday (week 18 if semester starts 2026-08-31)
  const now = new Date(2026, 11, 28, 9, 45, 0);
  const timetableSettings = {
    semesterStartDate: '2026-08-31',
    totalWeeks: 20,
    periods: [
      { period: 1, start: '08:00', end: '08:45' },
      { period: 2, start: '08:55', end: '09:40' },
      { period: 3, start: '10:00', end: '10:45' },
      { period: 4, start: '10:55', end: '11:40' },
    ],
    updatedAt: '2026-12-28T00:00:00.000Z',
  };

  const courses = [makeCourse({ id: 'c-math', name: '高等数学', dayOfWeek: 1, startPeriod: 3, endPeriod: 4 })];
  const tasks = [
    makeTask({
      id: 't-exam-soon',
      title: '数据结构期末考试',
      tags: ['考试'],
      dueDate: '2026-12-28',
      dueTime: '10:20',
      location: '毓泰B206',
    }),
    makeTask({
      id: 't-exam-tmr',
      title: '离散数学考试',
      tags: ['考试'],
      dueDate: '2026-12-29',
      dueTime: '14:00',
    }),
    makeTask({
      id: 't-done',
      title: '已完成考试',
      tags: ['考试'],
      dueDate: '2026-12-28',
      dueTime: '10:00',
      isCompleted: true,
    }),
  ];

  const items = findUpcomingReminders({ courses, tasks, timetableSettings }, now);
  assert.equal(items.length, 3);
  assert.equal(items[0].kind, 'course');
  assert.match(items[0].title, /15 分钟后上课：《高等数学》/);
  assert.equal(items[1].kind, 'exam');
  assert.equal(items[1].urgent, true);
  assert.match(items[1].title, /35 分钟后考试/);
  assert.equal(items[2].kind, 'exam');
  assert.match(items[2].title, /明天考试：离散数学考试/);

  // Dismissing the first reminder hides it cleanly
  const afterDismiss = findUpcomingReminders(
    { courses, tasks, timetableSettings },
    now,
    new Set([items[0].id]),
  );
  assert.equal(afterDismiss.length, 2);
  assert.equal(afterDismiss[0].id, items[1].id);
});

test('aiChatHistory: strips base64 images, caps length at 24, and isolates by account scope', () => {
  installMemoryStorage();
  const msgs = Array.from({ length: 30 }, (_, idx) => ({
    id: `m-${idx}`,
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: `消息 ${idx}`,
    images: idx === 28 ? ['data:image/png;base64,AAAA'] : undefined,
    createdAt: '2026-12-28T00:00:00.000Z',
    source: idx % 2 === 1 ? 'ai' : undefined,
  }));

  saveAiChatHistory(msgs, 'acct-a');
  const loadedA = loadAiChatHistory('acct-a');
  assert.equal(loadedA.length, 24);
  assert.equal(loadedA[0].id, 'm-6');
  assert.equal(loadedA[loadedA.length - 1].id, 'm-29');
  assert.equal(loadedA.some((m) => Boolean(m.images)), false);

  assert.equal(loadAiChatHistory('acct-b').length, 0);
  clearAiChatHistory('acct-a');
  assert.equal(loadAiChatHistory('acct-a').length, 0);
});

test('compactOfflineSyncQueue: cascade-prunes orphan task and subtask upserts when deleting a list or task', () => {
  const listA = {
    id: 'list-a',
    name: '临时列表',
    color: '#1a73e8',
    sortOrder: 1,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
  };
  const taskInA = makeTask({ id: 't-in-a', listId: 'list-a', title: '列表A任务' });
  const taskInB = makeTask({ id: 't-in-b', listId: 'list-b', title: '列表B任务' });
  const subInA = {
    id: 'sub-a',
    taskId: 't-in-a',
    title: '子项A',
    isCompleted: false,
    sortOrder: 0,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
  };
  const subInB = { ...subInA, id: 'sub-b', taskId: 't-in-b', title: '子项B' };

  const q = compactOfflineSyncQueue([], [
    { type: 'upsert_list', list: listA },
    { type: 'upsert_tasks', tasks: [taskInA, taskInB] },
    { type: 'upsert_subtasks', subtasks: [subInA, subInB] },
    { type: 'delete_list', listId: 'list-a' },
  ]);

  assert.equal(q.length, 3);
  assert.equal(q[0].op.type, 'upsert_tasks');
  assert.deepEqual(q[0].op.tasks.map((t) => t.id), ['t-in-b']);
  assert.equal(q[1].op.type, 'upsert_subtasks');
  assert.deepEqual(q[1].op.subtasks.map((s) => s.id), ['sub-b']);
  assert.equal(q[2].op.type, 'delete_list');

  // Deleting task B also prunes its pending subtask B
  const q2 = compactOfflineSyncQueue(q, [{ type: 'delete_task', taskId: 't-in-b' }]);
  assert.equal(q2.some((e) => e.op.type === 'upsert_tasks'), false);
  assert.equal(q2.some((e) => e.op.type === 'upsert_subtasks'), false);
});

test('computeNextRepeatDates: shifts time-window startDate alongside dueDate preserving exact span', () => {
  const res = computeNextRepeatDates('2026-12-25', '2026-12-27', 'weekly', '2026-12-27');
  assert.deepEqual(res, { startDate: '2027-01-01', dueDate: '2027-01-03' });

  const singleDay = computeNextRepeatDates(null, '2026-12-28', 'daily', '2026-12-28');
  assert.deepEqual(singleDay, { startDate: null, dueDate: '2026-12-29' });
});

test('dedupeSnapshotForMerge: skips exact duplicate tasks and courses on repeated cloud backup import', () => {
  const list = {
    id: 'l1',
    name: '考试安排',
    color: '#d93025',
    sortOrder: 0,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
  };
  const existing = {
    lists: [list],
    tasks: [makeTask({ id: 't1', listId: 'l1', title: '高数考试', dueDate: '2027-01-05', dueTime: '09:00' })],
    subtasks: [],
    courses: [makeCourse({ id: 'c1', name: '高等数学', dayOfWeek: 1, startPeriod: 3, endPeriod: 4 })],
    timetableSettings: {
      semesterName: '测试',
      semesterStartDate: '2026-08-31',
      totalWeeks: 18,
      periods: [],
    },
  };
  const incoming = {
    ...existing,
    tasks: [
      makeTask({ id: 't1-dup', listId: 'l1', title: '高数考试', dueDate: '2027-01-05', dueTime: '09:00' }),
      makeTask({ id: 't2-new', listId: 'l1', title: '英语考试', dueDate: '2027-01-06', dueTime: '14:00' }),
    ],
    courses: [
      makeCourse({ id: 'c1-dup', name: '高等数学', dayOfWeek: 1, startPeriod: 3, endPeriod: 4 }),
      makeCourse({ id: 'c2-new', name: '线性代数', dayOfWeek: 2, startPeriod: 1, endPeriod: 2 }),
    ],
  };

  const res = dedupeSnapshotForMerge(incoming, existing);
  assert.equal(res.skippedTasks, 1);
  assert.equal(res.skippedCourses, 1);
  assert.equal(res.snapshot.tasks.length, 1);
  assert.equal(res.snapshot.tasks[0].title, '英语考试');
  assert.equal(res.snapshot.courses.length, 1);
  assert.equal(res.snapshot.courses[0].name, '线性代数');
});

test('buildScheduleIcs: generates RFC 5545 calendar events for courses and tasks with VALARM', () => {
  const { icsText, eventCount } = buildScheduleIcs(
    {
      courses: [
        makeCourse({
          id: 'c-alg',
          name: '算法设计,进阶',
          location: '天工楼316',
          dayOfWeek: 1,
          startPeriod: 1,
          endPeriod: 2,
          startWeek: 1,
          endWeek: 2,
          weekType: 'all',
        }),
      ],
      tasks: [
        makeTask({
          id: 't-exam',
          title: '数据库期末考试',
          tags: ['考试'],
          dueDate: '2027-01-05',
          dueTime: '14:00',
          location: '毓泰B206',
        }),
        makeTask({ id: 't-done', title: '已完成', dueDate: '2027-01-05', isCompleted: true }),
      ],
      timetableSettings: {
        semesterName: '2026秋',
        semesterStartDate: '2026-08-31',
        totalWeeks: 18,
        periods: [
          { period: 1, start: '08:00', end: '08:45' },
          { period: 2, start: '08:55', end: '09:40' },
        ],
      },
    },
    { now: new Date('2026-12-28T08:00:00Z') },
  );

  assert.equal(eventCount, 3); // 2 course weeks + 1 active exam (completed task skipped)
  assert.match(icsText, /^BEGIN:VCALENDAR\r\n/);
  assert.match(icsText, /SUMMARY:算法设计\\,进阶/);
  assert.match(icsText, /DTSTART;TZID=Asia\/Shanghai:20260831T080000/);
  assert.match(icsText, /TRIGGER:-PT30M/); // Exam gets at least 30m alarm
  assert.match(icsText, /END:VCALENDAR\r\n$/);
});

test('findCourseTimeConflicts: detects overlapping periods/weeks and ignores disjoint parities or self', () => {
  const existing = [
    makeCourse({ id: 'c1', name: '高等数学', dayOfWeek: 1, startPeriod: 1, endPeriod: 2, startWeek: 1, endWeek: 16, weekType: 'odd' }),
    makeCourse({ id: 'c2', name: '大学物理', dayOfWeek: 1, startPeriod: 3, endPeriod: 4, startWeek: 1, endWeek: 16, weekType: 'all' }),
  ];

  // Even-week course at same slot does NOT conflict with odd-week course
  assert.equal(
    findCourseTimeConflicts(
      { dayOfWeek: 1, startPeriod: 1, endPeriod: 2, startWeek: 1, endWeek: 16, weekType: 'even' },
      existing,
    ).length,
    0,
  );

  // Overlapping period 2-3 on week 3 conflicts with both c1 and c2
  const hits = findCourseTimeConflicts(
    { dayOfWeek: 1, startPeriod: 2, endPeriod: 3, startWeek: 3, endWeek: 5, weekType: 'all' },
    existing,
  );
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0].overlapWeeks, [3, 5]);

  // Self ID is excluded when editing c1
  assert.equal(
    findCourseTimeConflicts(
      { dayOfWeek: 1, startPeriod: 1, endPeriod: 2, startWeek: 1, endWeek: 16, weekType: 'odd' },
      existing,
      'c1',
    ).length,
    0,
  );
});

test('getCnHolidayInfo: accurately maps 2025-2027 official China statutory holidays (休) and adjusted workdays (班)', () => {
  assert.deepEqual(getCnHolidayInfo('2026-01-01'), {
    kind: 'rest',
    badge: '休',
    holidayName: '元旦',
    dayLabel: '元旦',
  });
  assert.deepEqual(getCnHolidayInfo('2026-01-04'), {
    kind: 'work',
    badge: '班',
    holidayName: '元旦',
  });
  assert.equal(getCnHolidayInfo('2026-02-17')?.dayLabel, '春节');
  assert.equal(getCnHolidayInfo('2026-02-17')?.badge, '休');
  assert.equal(getCnHolidayInfo('2026-10-01')?.dayLabel, '国庆');
  assert.equal(getCnHolidayInfo('2026-10-07')?.badge, '休');
  assert.equal(getCnHolidayInfo('2027-01-01')?.dayLabel, '元旦');
  assert.equal(getCnHolidayInfo('2027-01-03')?.badge, '休');
  assert.equal(getCnHolidayInfo('2027-02-05')?.dayLabel, '除夕');
  assert.equal(getCnHolidayInfo('2027-02-06')?.dayLabel, '春节');
  assert.equal(getCnHolidayInfo('2027-05-08')?.badge, '班');
  assert.equal(getCnHolidayInfo('2026-12-28'), null);
  // Future-year fixed solar holiday fallback
  assert.equal(getCnHolidayInfo('2028-10-01')?.badge, '休');
  assert.equal(getCnHolidayInfo('2028-10-01')?.dayLabel, '国庆');
});
