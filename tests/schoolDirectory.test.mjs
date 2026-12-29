// node --experimental-strip-types --test tests/*.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import rows from '../src/data/schools.json' with { type: 'json' };
import shortcuts from '../src/data/school-shortcuts.json' with { type: 'json' };
import {
  buildSchoolIndex, findSchools, isSchoolQuery, schoolDestination, schoolEntrances,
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

test('官网和同一域名下的已收录入口直达，未收录服务不生成猜测链接', () => {
  assert.deepEqual(schoolDestination(schools[0], 'home'), {
    url: 'https://www.example.edu.cn/', host: 'www.example.edu.cn', source: 'home',
  });
  assert.equal(schoolDestination(schools[0], 'academic').url, 'https://courses.example.edu.cn/');
  assert.equal(schoolDestination(schools[1], 'vpn'), null);
  assert.equal(schoolDestination(schools[0], 'academic', {academic: 'https://study.example.edu.cn/app/' }).url,
    'https://study.example.edu.cn/app/');
});

test('拒绝路径、用户信息、相似域名或其他域名伪装成学校入口', () => {
  const invalid = ['outside.example', 'fakeexample.edu.cn', 'example.edu.cn.evil.test',
    'https://example.edu.cn', 'unsafe@www.example.edu.cn', 'example.edu.cn/?ticket=x'];
  for (const identity of invalid) {
    const school = { ...schools[0], shortcuts: { identity } };
    assert.equal(schoolDestination(school, 'identity'), null, identity);
  }
  assert.equal(buildSchoolIndex(invalid.slice(3).map(host => ['示例', '甲地', host]), {}).length, 0);
});

test('网址、账号、数值不作为校名检索', () => {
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
    assert.equal(home.source, 'home');
    assert.equal(new URL(home.url).hostname, school.host);
  }
  for (const [domain, entries] of Object.entries(shortcuts)) {
    const school = byDomain.get(domain);
    assert.ok(school, domain);
    for (const [key, entry] of Object.entries(entries)) {
      if (key === 'aliases') continue;
      assert.ok(Object.hasOwn(schoolEntrances, key));
      const expected = entry.includes('/') ? 'https://' + entry : 'https://' + entry + '/';
      assert.equal(schoolDestination(school, key)?.url, expected, `${domain} ${key}`);
      const host = entry.split('/')[0];
      assert.doesNotMatch(host, /^(?:deny|nic|xxzx|wlc|netcenter|jwc|jjw|jiwei|news|network)\./i, `${domain} ${key}: ${entry}`);
      assert.doesNotMatch(entry, /\/(?:info\/\d+|c\d+a\d+\/page\.htm|news-show-)/i, `${domain} ${key}: ${entry}`);
      if (key === 'vpn') {
        assert.doesNotMatch(host, /^(?:authserver|cas|portal|ehall)\./i, `${domain} vpn role mismatch: ${entry}`);
      }
    }
  }

  // Verify broad nationwide strict-HTTPS verified coverage
  const withAcademic = Object.values(shortcuts).filter(e => Boolean(e.academic)).length;
  const withIdentity = Object.values(shortcuts).filter(e => Boolean(e.identity)).length;
  const withVpn = Object.values(shortcuts).filter(e => Boolean(e.vpn)).length;
  assert.ok(withAcademic >= 800, `academic count too low: ${withAcademic}`);
  assert.ok(withIdentity >= 1200, `identity count too low: ${withIdentity}`);
  assert.ok(withVpn >= 800, `vpn count too low: ${withVpn}`);

  // Verify migrated domain (东华理工大学 ecit -> ecut) works cleanly without 纪委/说明页 pollution
  const ecut = findSchools(directory, '东华理工大学').match;
  assert.ok(ecut);
  assert.equal(ecut.domain, 'ecut.edu.cn');
  assert.equal(findSchools(directory, '东华理工').match, ecut);
  assert.equal(findSchools(directory, 'ecit').match, ecut);
  assert.equal(schoolDestination(ecut, 'academic'), null);
  assert.equal(schoolDestination(ecut, 'identity')?.host, 'ehall.ecut.edu.cn');
  assert.equal(schoolDestination(ecut, 'vpn')?.host, 'webvpn.ecut.edu.cn');

  // Verify 江西理工大学 replaced deny.jxust.edu.cn with live aTrust gateway jvpn.jxust.edu.cn
  const jxust = findSchools(directory, '江西理工大学').match;
  assert.ok(jxust);
  assert.equal(schoolDestination(jxust, 'vpn')?.url, 'https://jvpn.jxust.edu.cn/');

  // Verify subpath-rescued portals open directly at their login path
  const njau = findSchools(directory, '南京农业大学').match;
  assert.ok(njau);
  assert.equal(schoolDestination(njau, 'identity')?.url, 'https://authserver.njau.edu.cn/authserver/login');
});
