// node --experimental-strip-types --test tests/*.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import rows from '../src/data/schools.json' with { type: 'json' };
import shortcuts from '../src/data/school-shortcuts.json' with { type: 'json' };
import {
  buildSchoolIndex, findSchools, isSchoolQuery, schoolDestination, schoolEntrances, schoolWebsiteSearch,
} from '../src/utils/schoolDirectory.ts';

const schools = buildSchoolIndex([
  ['示例大学', '甲地', 'www.example.edu.cn', '示例学院', 'EXU'],
  ['示例大学（东校区）', '乙地', 'east.example.edu.cn'],
  ['演示大学', '乙地', 'www.demo.edu.cn'],
], {
  'example.edu.cn': { aliases: ['示大'], academic: 'courses.example.edu.cn' },
  'demo.edu.cn': { aliases: ['示大'] },
});

test('优先匹配完整校名，兼容空格、全角、旧名、英文简称和域名缩写', () => {
  for (const text of ['示例大学', '  示例　大学   ', '示例学院', 'ＥＸｕ', 'eXu', 'example']) {
    assert.equal(findSchools(schools, text).match, schools[0], text);
  }
  assert.equal(findSchools(schools, '示例大学(东校区)').match, schools[1]);
  assert.equal(findSchools(schools, '示例').match, null);
  assert.deepEqual(findSchools(schools, '示例').results, schools.slice(0, 2));
  assert.equal(findSchools(schools, '示').count, 0);
});

test('相同简称不能代替用户选学校，候选按优先级排列并限制数量', () => {
  const { match, results } = findSchools(schools, '示大');
  assert.equal(match, null);
  assert.deepEqual(results, [schools[0], schools[2]]);
  const all = findSchools(buildSchoolIndex(rows, shortcuts), '大学');
  assert.ok(all.count > all.results.length);
  assert.equal(all.results.length, 6);
});

test('官网和同一域名下的已收录入口直达，未收录服务仅给出域内搜索', () => {
  assert.deepEqual(schoolDestination(schools[0], 'home'), {
    url: 'https://www.example.edu.cn/', host: 'www.example.edu.cn', search: false,
  });
  assert.equal(schoolDestination(schools[0], 'academic').url, 'https://courses.example.edu.cn/');
  const vpn = schoolDestination(schools[1], 'vpn');
  assert.equal(vpn.search, true);
  const url = new URL(vpn.url);
  assert.equal(url.origin, 'https://cn.bing.com');
  assert.equal(url.searchParams.get('q'), 'site:east.example.edu.cn 示例大学（东校区） WebVPN');
});

test('拒绝路径、用户信息、相似域名或其他域名伪装成学校入口', () => {
  const invalid = ['outside.example', 'fakeexample.edu.cn', 'example.edu.cn.evil.test',
    'https://example.edu.cn', 'unsafe@www.example.edu.cn', 'example.edu.cn/?ticket=x'];
  for (const identity of invalid) {
    const school = { ...schools[0], shortcuts: { identity } };
    assert.equal(schoolDestination(school, 'identity').search, true, identity);
  }
  assert.equal(buildSchoolIndex(invalid.slice(3).map(host => ['示例', '甲地', host]), {}).length, 0);
});

test('联网查找官网只接受校名，不包含网址、账号或任意粘贴文本', () => {
  const q = new URL(schoolWebsiteSearch(' 未 收 录 学 院 '));
  assert.equal(q.searchParams.get('q'), '未收录学院 官网');
  for (const text of ['unused', '测试', 'user@example.org', '123456', '123学院', '学校/test',
    'javascript:alert(1)', '大学&redirect=other', '学校.example.edu.cn', 'localhost', 'https://example.edu']) {
    assert.equal(schoolWebsiteSearch(text), null, text);
  }
  for (const text of ['localhost', 'jw.example.edu', 'https://example.edu', 'example.edu:8443',
    'user@example.edu', 'ftp://example.edu']) assert.equal(isSchoolQuery(text), false, text);
});

test('离线目录可按校名检索，域名唯一，所有维护的快捷入口都属于对应学校', () => {
  const directory = buildSchoolIndex(rows, shortcuts);
  assert.equal(directory.length, rows.length);
  assert.ok(directory.length > 2500);
  const byDomain = new Map(directory.map(s => [s.domain, s]));
  assert.equal(byDomain.size, rows.length);
  assert.equal(new Set(directory.map(s => s.key)).size, rows.length);
  for (const school of directory) {
    assert.ok(isSchoolQuery(school.name) && school.key.length >= 2, school.name);
    const home = schoolDestination(school, 'home');
    assert.equal(home.search, false);
    assert.equal(new URL(home.url).hostname, school.host);
  }
  for (const [domain, entries] of Object.entries(shortcuts)) {
    const school = byDomain.get(domain);
    assert.ok(school, domain);
    for (const [key, host] of Object.entries(entries)) {
      if (key === 'aliases') continue;
      assert.ok(Object.hasOwn(schoolEntrances, key));
      assert.equal(schoolDestination(school, key).url, 'https://' + host + '/');
    }
  }
});
