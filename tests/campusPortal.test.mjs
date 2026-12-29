// Node 22.13+：node --experimental-strip-types --test tests/campusPortal.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  consumeNativeSharedImport,
  getPortalRuntimeMode,
  launchCampusPortalAndExtract,
  loadRecentPortalEntries,
  normalizePortalInputUrl,
  removeRecentPortalEntry,
  saveRecentPortalEntry,
} from '../src/utils/campusPortal.ts';

const target = 'https://portal.example.edu:8443/login?ticket=sample#callback';

test('支持省略协议和端口，拒绝其他协议、控制字符和账号密码', () => {
  assert.equal(normalizePortalInputUrl(target.slice(8)), target);
  assert.equal(normalizePortalInputUrl('HTTP://localhost:8888'), 'http://localhost:8888/');
  assert.equal(normalizePortalInputUrl('https://[::1]:8443'), 'https://[::1]:8443/');
  assert.equal(normalizePortalInputUrl('192.0.2.1:8443'), 'https://192.0.2.1:8443/');
  for (const number of ['12345678', '123.1', '0x7f000001', 'https://12345678/']) {
    assert.equal(normalizePortalInputUrl(number), null);
  }
  for (const invalid of ['file://example.edu', 'javascript:alert(1)', 'https://a:b@example.edu',
    'portal.example.edu\n/test', 'portal.example.edu\\test', 'portal.example.edu:99999', '']) {
    assert.equal(normalizePortalInputUrl(invalid), null, invalid);
  }
});

test('旧历史迁移后只保留站点，按来源去重并限制为六项', () => {
  let raw = JSON.stringify([{ url: target, label: 'private' }, { url: 'file://test.edu' }]);
  globalThis.localStorage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  assert.equal(loadRecentPortalEntries().length, 1);
  assert.doesNotMatch(raw, /private|login|ticket|callback|file:/);
  const origin = 'https://portal.example.edu:8443/';
  const entries = saveRecentPortalEntry(origin + 'another');
  assert.deepEqual(entries.map(e => e.url), [origin]);
  assert.deepEqual(removeRecentPortalEntry(origin), []);
  for (let n = 0; n < 8; n++) saveRecentPortalEntry('https://portal' + n + '.example.edu');
  assert.equal(loadRecentPortalEntries().length, 6);
});

test('Android 拒绝或抛错后释放回调，重复启动不会抢走原请求', async () => {
  const bridge = { openCampusPortal: () => false };
  globalThis.window = { TasksAndroidBridge: bridge };
  for (const open of [() => false, () => { throw Error('launch failed'); }]) {
    bridge.openCampusPortal = open;
    assert.equal((await launchCampusPortalAndExtract(target)).ok, false);
    assert.equal(window.__onNativePortalResult, undefined);
  }
  bridge.openCampusPortal = url => url === target;
  const first = launchCampusPortalAndExtract(target);
  const callback = window.__onNativePortalResult;
  assert.equal((await launchCampusPortalAndExtract(target)).ok, false);
  callback({ ok: false, cancelled: true });
  assert.equal((await first).cancelled, true);
  const second = launchCampusPortalAndExtract(target);
  callback({ ok: true, text: 'late' });
  window.__onNativePortalResult({ ok: true, text: 'new' });
  assert.equal((await second).text, 'new');
  assert.equal(window.__onNativePortalResult, undefined);
});

test('Android 能力检查失败时回退至网页，Electron 只接收合法网址', async () => {
  globalThis.window = { TasksAndroidBridge: {
    openCampusPortal: () => true,
    isCampusPortalSupported() { throw Error('unavailable'); },
  } };
  assert.equal(getPortalRuntimeMode(), 'web');
  const calls = [];
  window.desktopApp = {
    isElectron: true,
    openCampusPortal: async (url, options) => { calls.push(options ? [url, options] : url); return { ok: true }; },
  };
  await launchCampusPortalAndExtract('ftp://portal.example.edu');
  await launchCampusPortalAndExtract(target);
  await launchCampusPortalAndExtract(target, { autoExtract: true });
  assert.deepEqual(calls, [target, [target, { autoExtract: true }]]);
});

test('Android 自动识别模式优先调用 openCampusPortalWithOptions 并向下兼容旧桥接', async () => {
  const autoCalls = [];
  globalThis.window = {
    TasksAndroidBridge: {
      isCampusPortalSupported: () => true,
      openCampusPortal: () => false,
      openCampusPortalWithOptions: (url, autoExtract) => {
        autoCalls.push([url, autoExtract]);
        return true;
      },
    },
  };
  const pending = launchCampusPortalAndExtract(target, { autoExtract: true });
  window.__onNativePortalResult({ ok: true, autoExtracted: true, text: 'demo' });
  const res = await pending;
  assert.equal(res.autoExtracted, true);
  assert.deepEqual(autoCalls, [[target, true]]);
});

test('Android 系统分享回传原图与文本消费接口正常（一次性消费且过滤非法项）', () => {
  let pending = JSON.stringify({
    kind: 'images',
    images: [
      { fileName: 'schedule.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,/9j/4AAQ' },
      { fileName: 'bad.txt', mimeType: 'text/plain', dataUrl: 'javascript:alert(1)' },
    ],
  });
  globalThis.window = {
    TasksAndroidBridge: {
      consumePendingShare: () => {
        const out = pending;
        pending = '';
        return out;
      },
    },
  };
  const shared = consumeNativeSharedImport();
  assert.equal(shared?.kind, 'images');
  assert.equal(shared?.images.length, 1);
  assert.equal(shared?.images[0].mimeType, 'image/jpeg');
  assert.equal(consumeNativeSharedImport(), null);

  pending = JSON.stringify({ kind: 'text', text: '  https://jwxt.example.edu/schedule  ' });
  const sharedText = consumeNativeSharedImport();
  assert.deepEqual(sharedText, { kind: 'text', text: 'https://jwxt.example.edu/schedule' });
  assert.equal(consumeNativeSharedImport(), null);
});
