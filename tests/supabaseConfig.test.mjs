// Node 22.13+: node --experimental-strip-types --test tests/supabaseConfig.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCloudAccountDisplay,
  normalizeCloudAccount,
  validateSupabaseConfig,
} from '../src/utils/supabaseConfig.ts';

const url = 'https://project.example.test';
const publicKey = 'sb_publishable_examplePublicClientKey1234';
// Fixtures classify a declared role; the real service verifies authentication.
const legacyKey = (role) => [
  Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'HS256' })).toString('base64url'),
  Buffer.from(JSON.stringify({ role, ref: 'example' })).toString('base64url'),
  'exampleSignatureFixture',
].join('.');

test('接受新版公开密钥和旧版 anon 密钥，并规范化前后空白及根路径', () => {
  for (const key of [publicKey, legacyKey('anon')]) {
    assert.deepEqual(validateSupabaseConfig(` ${url}/ `, ` ${key} `), {
      ok: true, url, anonKey: key,
    });
  }
  assert.equal(validateSupabaseConfig('https://cloud.example.test:8443', publicKey).ok, true);
});

test('邮箱、非 HTTPS 和包含登录凭据或接口路径的地址不能作为项目地址', () => {
  for (const invalid of [undefined, null, 23, {}, '', 'person@example.test',
    'http://project.example.test', 'https:project.example.test', 'javascript:alert(1)', 'https://user:pass@project.example.test',
    `${url}/auth/v1`, `${url}?password=example`, `${url}#password`,
    'https://project.example.test\\account', 'https://your-project-id.supabase.co',
    'https://project.\nexample.test']) {
    const result = validateSupabaseConfig(invalid, publicKey);
    assert.equal(result.ok, false, String(invalid));
    assert.equal(result.field, 'url');
  }
});

test('账号密码与服务端私密密钥不会被保存为客户端公开配置', () => {
  for (const invalid of [undefined, null, {}, '', 'example-password', 'person@example.test',
    'sb_secret_exampleServerSecret1234', 'sb_publishable_short',
    legacyKey('service_role'), legacyKey('authenticated'), 'header.bad.signature']) {
    const result = validateSupabaseConfig(url, invalid);
    assert.equal(result.ok, false, String(invalid));
    assert.equal(result.field, 'key');
    if (typeof invalid === 'string' && invalid) assert.ok(!result.error.includes(invalid));
  }
});

test('账号 ID（UID）与传统邮箱均可登录，展示时自动还原纯 ID', () => {
  assert.deepEqual(normalizeCloudAccount('longer'), {
    ok: true,
    authEmail: 'longer@uid.tasks.app',
    displayId: 'longer',
    isUid: true,
  });
  assert.deepEqual(normalizeCloudAccount('  2025214174  '), {
    ok: true,
    authEmail: '2025214174@uid.tasks.app',
    displayId: '2025214174',
    isUid: true,
  });
  assert.deepEqual(normalizeCloudAccount('User.Name_01'), {
    ok: true,
    authEmail: 'user.name_01@uid.tasks.app',
    displayId: 'User.Name_01',
    isUid: true,
  });
  assert.deepEqual(normalizeCloudAccount('Alice@Example.com'), {
    ok: true,
    authEmail: 'alice@example.com',
    displayId: 'alice@example.com',
    isUid: false,
  });
  assert.equal(formatCloudAccountDisplay('longer@uid.tasks.app'), 'longer');
  assert.equal(formatCloudAccountDisplay('alice@example.com'), 'alice@example.com');

  for (const bad of ['', ' ', 'a', '_bad', 'bad.', 'a..b', 'bad id', '中文id', 'foo@bar']) {
    assert.equal(normalizeCloudAccount(bad).ok, false, bad);
  }
});
