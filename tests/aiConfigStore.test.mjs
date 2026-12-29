// Node 22.13+：node --experimental-strip-types --test tests/aiConfigStore.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearLegacyUnscopedAiConfig,
  createDefaultAiConfig,
  hasAiApiKey,
  loadAiConfig,
  saveAiConfig,
} from '../src/services/aiConfigStore.ts';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
    has: (key) => store.has(key),
  };
}

test('不同账号与本地模式的 AI 配置严格隔离，且保存时自动清除旧版全局键', () => {
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  storage.setItem('gts_ai_config_v1', JSON.stringify({ apiKey: 'legacy-leaked-key' }));

  const userACfg = {
    ...createDefaultAiConfig(),
    apiKey: 'sk-user-a',
    model: 'deepseek-chat',
  };
  saveAiConfig(userACfg, 'user-a');

  assert.equal(storage.has('gts_ai_config_v1'), false);
  assert.equal(loadAiConfig('user-a').apiKey, 'sk-user-a');
  assert.equal(loadAiConfig('user-b').apiKey, '');
  assert.equal(loadAiConfig(null).apiKey, '');
  assert.equal(hasAiApiKey(loadAiConfig('user-a')), true);
  assert.equal(hasAiApiKey(loadAiConfig('user-b')), false);

  storage.setItem('gts_ai_config_v1', 'stale');
  clearLegacyUnscopedAiConfig();
  assert.equal(storage.has('gts_ai_config_v1'), false);
});
