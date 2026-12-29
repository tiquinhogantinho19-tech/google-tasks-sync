import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import {
  createDefaultAiConfig, loadAiConfig, mergeRemoteAiConfig, prepareAiConfigForCloudSync, saveAiConfig,
} from '../src/services/aiConfigStore.ts';
import {
  loadCloudCache, loadLocalData, saveCloudCache, saveLocalData, scheduleSnapshot,
} from '../src/services/localStore.ts';
import {
  enqueueOfflineSyncOps, flushOfflineSyncQueueEntries, hasVolatileQueue, loadOfflineSyncQueue,
} from '../src/services/offlineSyncQueue.ts';
import { fetchAllCloudData, upsertCloudAiConfig } from '../src/services/syncEngine.ts';

function storage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  };
  return store;
}

const ai = { ...createDefaultAiConfig(), apiKey: 'test-ai', ocrApiKey: 'test-ocr' };
const snapshot = {
  lists: [{ id: 'list' }], tasks: [{ id: 'task' }], subtasks: [], courses: [],
  timetableSettings: { semesterStartDate: '2026-09-07', periods: [] },
};

test('备份与缓存仅保留日程字段，读取旧缓存时清理混入的 AI 配置', () => {
  const store = storage();
  const old = { ...snapshot, aiConfig: ai, otherPrivateSetting: 'demo' };
  assert.deepEqual(scheduleSnapshot(old), snapshot);
  saveCloudCache('account', old);
  saveLocalData(old, false);
  for (const key of ['gts_cloud_cache_v1_account', 'gts_local_data_v1']) {
    assert.deepEqual(JSON.parse(store.get(key)), snapshot);
    store.set(key, JSON.stringify(old));
  }
  assert.deepEqual(loadCloudCache('account'), snapshot);
  assert.deepEqual(loadLocalData(), snapshot);
  for (const value of store.values()) assert.deepEqual(JSON.parse(value), snapshot);
});

test('新配置不上传密钥，已有账号的选择可恢复，本地密钥不会跟随远端切换接口', () => {
  storage();
  const first = loadAiConfig('new-account');
  for (const pref of [first, createDefaultAiConfig()]) {
    const payload = prepareAiConfigForCloudSync({ ...pref, apiKey: ai.apiKey, ocrApiKey: ai.ocrApiKey });
    assert.equal(payload.apiKey, '');
    assert.equal(payload.ocrApiKey, '');
    assert.equal(payload.syncKeysToCloud, false);
  }
  const enabled = { ...ai, syncKeysToCloud: true };
  assert.equal(mergeRemoteAiConfig(enabled, first).apiKey, ai.apiKey);
  assert.equal(mergeRemoteAiConfig(null, enabled).apiKey, ai.apiKey);
  saveAiConfig(ai, 'local-only');
  const changed = mergeRemoteAiConfig({
    ...enabled, apiKey: 'remote', ocrApiKey: 'remote-ocr',
    baseUrl: 'https://other.test', ocrEndpoint: 'https://other.test/ocr',
  }, loadAiConfig('local-only'));
  assert.equal(changed.apiKey, ai.apiKey);
  assert.equal(changed.ocrApiKey, ai.ocrApiKey);
  assert.equal(changed.baseUrl, ai.baseUrl);
  assert.equal(changed.ocrEndpoint, ai.ocrEndpoint);
  assert.equal(changed.syncKeysToCloud, false);

  // Legacy <= v1.2.0 remote record with keys and missing syncKeysToCloud restores on fresh device,
  // while still honoring an explicit local opt-out.
  const legacyRemote = { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: 'legacy-key' };
  const hydrated = mergeRemoteAiConfig(legacyRemote, loadAiConfig('legacy-fresh'));
  assert.equal(hydrated.apiKey, 'legacy-key');
  assert.equal(hydrated.syncKeysToCloud, true);
  const optedOut = mergeRemoteAiConfig(legacyRemote, loadAiConfig('local-only'));
  assert.equal(optedOut.apiKey, ai.apiKey);
  assert.equal(optedOut.syncKeysToCloud, false);
});

test('离线新增列表和 201 个不同任务时，依赖与最初的任务都不会被丢弃', () => {
  storage();
  const tasks = Array.from({ length: 201 }, (_, i) =>
    ({ type: 'upsert_task', task: { id: String(i), listId: 'list' } }));
  enqueueOfflineSyncOps('many', [{ type: 'upsert_list', list: { id: 'list' } }, ...tasks]);
  const queue = loadOfflineSyncQueue('many');
  assert.equal(queue.length, 202);
  assert.equal(queue[0].op.type, 'upsert_list');
  assert.equal(queue[1].op.task.id, '0');
});

test('队列写入超额时保留内存副本，联网失败后仍可重试，恢复后清空', async () => {
  storage();
  const op = { type: 'upsert_task', task: { id: 'one' } };
  const write = localStorage.setItem;
  localStorage.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); };
  enqueueOfflineSyncOps('full', [op]);
  assert.ok(hasVolatileQueue('full'));
  assert.deepEqual(loadOfflineSyncQueue('other'), []);
  const res = await flushOfflineSyncQueueEntries('full', async () => { throw new Error('network'); });
  assert.equal(res.remainingCount, 1);
  localStorage.setItem = write;
  const result = await flushOfflineSyncQueueEntries('full', async saved => assert.deepEqual(saved, op));
  assert.equal(result.flushedCount, 1);
  assert.equal(result.remainingCount, 0);
  assert.equal(hasVolatileQueue('full'), false);
});

// Run the real PostgREST query builder against a local fixture. No account or network access.
function clientWith(fetch) {
  return createClient('https://sync.test', 'fixture', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: (url, request) => fetch(new URL(url), request) },
  });
}

function mockRows({ unavailable, incomplete } = {}) {
  const rows = {
    task_lists: [{ id: 'list', name: '收件箱' }],
    tasks: Array.from({ length: 1001 }, (_, index) => ({ id: String(index), list_id: 'list' })),
    subtasks: Array.from({ length: 1010 }, (_, index) => ({ id: String(index), task_id: '0' })),
    courses: [{ id: 'course' }], user_settings: [{ ai_config: ai }],
  };
  return clientWith((url, request) => {
    assert.equal(request.method, 'GET');
    assert.equal(url.searchParams.get('user_id'), 'eq.demo');
    const table = url.pathname.split('/').pop();
    if (table === unavailable) return Response.json({ message: 'test failure' }, { status: 400 });
    const src = rows[table];
    if (table !== 'tasks' && table !== 'subtasks') return Response.json(src);
    assert.equal(url.searchParams.get('order'), 'sort_order.asc,id.asc');
    const offset = Number(url.searchParams.get('offset'));
    const page = incomplete && offset ? [] : src.slice(offset, offset + 500);
    return Response.json(page, { headers: {
      'content-range': `${offset}-${offset + page.length - 1}/${src.length}`,
    } });
  });
}

test('任务和子任务分多页完整读取，AI 配置与课表快照隔离', async () => {
  const result = await fetchAllCloudData(mockRows(), 'demo');
  assert.equal(result.snapshot.tasks.length, 1001);
  assert.equal(result.snapshot.subtasks.length, 1010);
  assert.equal(result.snapshot.courses.length, 1);
  assert.equal(result.aiConfig.apiKey, ai.apiKey);
  assert.equal('aiConfig' in result.snapshot, false);
});

test('课表、设置或分页读取失败时拒绝用不完整数据替换缓存', async () => {
  await assert.rejects(fetchAllCloudData(mockRows({ unavailable: 'courses' }), 'demo'), /课表读取失败/);
  await assert.rejects(fetchAllCloudData(mockRows({ unavailable: 'user_settings' }), 'demo'), /设置读取失败/);
  await assert.rejects(fetchAllCloudData(mockRows({ incomplete: true }), 'demo'), /任务读取不完整/);
});

test('保存 AI 偏好仅更新 AI 字段，首次建行冲突时不会覆盖另一端的学期', async () => {
  for (const mode of ['existing', 'new', 'raced']) {
    const methods = [];
    const client = clientWith((url, req) => {
      methods.push(req.method);
      const data = JSON.parse(req.body);
      assert.equal(data.ai_config.apiKey, '');
      assert.equal(data.ai_config.ocrApiKey, '');
      if (req.method === 'PATCH') {
        assert.equal(url.searchParams.get('user_id'), 'eq.demo');
        assert.equal('timetable_settings' in data, false);
        return Response.json(mode === 'existing' || methods.length > 1 ? [{ user_id: 'demo' }] : []);
      }
      assert.equal(req.method, 'POST');
      assert.deepEqual(data.timetable_settings, snapshot.timetableSettings);
      if (mode === 'raced') return Response.json({ code: '23505' }, { status: 409 });
      return new Response(null, { status: 201 });
    });
    await upsertCloudAiConfig(client, 'demo', snapshot.timetableSettings, ai);
    const expected = { existing: ['PATCH'], new: ['PATCH', 'POST'], raced: ['PATCH', 'POST', 'PATCH'] };
    assert.deepEqual(methods, expected[mode]);
  }
});

test('离线重命名列表、编辑有子项的任务后，仍按列表、任务、子项的顺序写回', async () => {
  storage();
  const list = { id: 'list', name: '旧名称' };
  const task = { id: 'task', listId: list.id, title: '旧标题' };
  const child = { id: 'child', taskId: task.id };
  enqueueOfflineSyncOps('family', [
    { type: 'upsert_list', list },
    { type: 'upsert_task', task },
    { type: 'upsert_subtask', subtask: child },
    { type: 'upsert_list', list: { ...list, name: '新名称' } },
    { type: 'upsert_task', task: { ...task, title: '新标题' } },
  ]);
  const sent = [];
  const result = await flushOfflineSyncQueueEntries('family', async op => {
    sent.push(op);
    if (op.type === 'upsert_task' && op.task.title === '新标题') {
      enqueueOfflineSyncOps('family', [{ type: 'upsert_task', task: { ...task, title: '再次编辑' } }]);
    }
  });
  assert.equal(result.error, null);
  assert.deepEqual(sent.map(op => op.type), ['upsert_list', 'upsert_task', 'upsert_task', 'upsert_subtask']);
  assert.equal(sent[0].list.name, '新名称');
  assert.equal(sent[2].task.title, '再次编辑');
});

test('离线移出任务后删除原列表，保留移动操作和子任务', () => {
  storage();
  const task = { id: 'one', listId: 'from' };
  const queued = enqueueOfflineSyncOps('moved', [
    { type: 'upsert_list', list: { id: 'from' } },
    { type: 'upsert_task', task },
    { type: 'upsert_subtask', subtask: { id: 'a', taskId: task.id } },
    { type: 'upsert_list', list: { id: 'to' } },
    { type: 'upsert_task', task: { ...task, listId: 'to' } },
    { type: 'delete_list', listId: 'from' },
  ]);
  assert.equal(queued.at(-2).op.task.listId, 'to');
  assert.equal(queued.at(-1).op.type, 'delete_list');
  assert.ok(queued.some(entry => entry.op.type === 'upsert_subtask'));
});
