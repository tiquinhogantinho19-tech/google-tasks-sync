import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSchoolIndex, schoolDestination, resolveSchoolLink } from '../src/utils/schoolDirectory.ts';
import { discoverSchoolLinks, linksFromSavedHomepage } from '../src/utils/schoolDiscovery.ts';
import { decodeSchoolHtml, readSchoolPage, schoolPageLimit } from '../src/utils/schoolPage.ts';
import website from '../desktop/school-website.cjs';

const [school] = buildSchoolIndex([['示例学院', '甲地', 'www.example.edu.cn']], {});
const home = 'https://www.example.edu.cn/';
const signal = () => new AbortController().signal;
const fixture = (pages, seen) => async (_, url) => {
  seen.push(url);
  if (!Object.hasOwn(pages, url)) throw new Error('Unavailable');
  return { url, html: pages[url] };
};

test('无预设学校从官网提取三个带路径的入口，不请求登录页或无关页面', async () => {
  const seen = [];
  const pages = { [home]: `
    <base href="/services/">
    <a href="../study/login?lang=zh&amp;type=student"><span>本科</span>教务管理系统</a>
    <a href="//accounts.example.edu.cn/authserver/login?service=https%3A%2F%2Fwork.example.edu.cn%2F">
      <img alt="统一身份认证" src="logo.png">
    </a>
    <area href="https://offcampus.example.edu.cn/#/login" title="Web VPN">
    <a href="/links">常用链接</a>` };
  const result = await discoverSchoolLinks(school, signal(), fixture(pages, seen));
  assert.deepEqual(seen, [home]);
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.links, {
    academic: home + 'study/login?lang=zh&type=student',
    identity: 'https://accounts.example.edu.cn/authserver/login?service=https%3A%2F%2Fwork.example.edu.cn%2F',
    vpn: 'https://offcampus.example.edu.cn/#/login',
  });
  assert.equal(schoolDestination(school, 'academic', result.links).url, result.links.academic);
});

test('跟随已发布的栏目链接，去重并限制深度，子页面失败仍保留其他入口', async () => {
  const seen = [];
  const pages = {
    [home]: `<a href="https://office.example.edu.cn/">教务处</a>
      <a href="/net/">网络信息中心</a><a href="/net/">常用链接</a>
      <a href="/other">校园导航</a><a href="/news">校园新闻</a>`,
    'https://office.example.edu.cn/': `<a href="/deeper/">快速链接</a>
      <a href="/teacher/">教师教务系统</a>
      <option value="//student.example.edu.cn/jwglxt/">本科生教务系统</option>`,
    [home + 'net/']: `<button onclick="window.open('https://vpn.example.edu.cn/entry')">校外访问</button>
      <a data-href="signin/index.html" href="javascript:void(0)">统一登录</a>`,
  };
  const result = await discoverSchoolLinks(school, signal(), fixture(pages, seen));
  assert.deepEqual(seen, [home, 'https://office.example.edu.cn/', home + 'net/']);
  assert.equal(result.links.academic, 'https://student.example.edu.cn/jwglxt/');
  assert.equal(result.links.vpn, 'https://vpn.example.edu.cn/entry');
  assert.equal(result.links.identity, home + 'net/signin/index.html');
  delete pages[home + 'net/'];
  const partial = await discoverSchoolLinks(school, signal(), fixture(pages, []));
  assert.equal(partial.incomplete, true);
  assert.deepEqual(partial.links, { academic: result.links.academic });
});

test('区分教务处和登录系统，识别首页跳转、图标和静态按钮，不运行脚本表达式', async () => {
  const seen = [];
  const office = 'https://jw.example.edu.cn/';
  const pages = {
    [home]: '<meta http-equiv="refresh" content="0; URL=/cn/">',
    [home + 'cn/']: `
      <a href="${office}">本科生教务处首页</a>
      <a href="/network/">网信中心</a>
      <a href="/help/index.html">WebVPN</a>
      <a href="/password">统一身份认证密码重置</a>
      <button onclick="window.open('/invalid' + token)">教务管理系统</button>`,
    [office]: `<a href="javascript:window.open('/undergrad/', '_blank')">教务在线</a>`,
    [home + 'network/']: `
      <a title="VPN" href="remote.html">VPN</a>
      <a href="#" onclick="location.href='/auth/login'"><img alt="统一身份认证"></a>`,
  };
  const result = await discoverSchoolLinks(school, signal(), fixture(pages, seen));
  assert.deepEqual(seen, [home, home + 'cn/', office, home + 'network/']);
  assert.deepEqual(result.links, {
    academic: office + 'undergrad/', identity: home + 'auth/login', vpn: home + 'network/remote.html',
  });
});

test('不同栏目按到达顺序显示结果，同分入口优先级不随响应顺序改变', async () => {
  let finishTeaching;
  const teaching = new Promise(resolve => { finishTeaching = resolve; });
  const seen = [];
  const load = fixture({
    [home]: '<a href="/office">教务处</a><a href="/nav">常用系统</a>',
    [home + 'nav']: '<a href="/backup">教务系统</a><a href="/remote">校外访问</a>',
    [home + 'office']: '<a href="/primary">教务管理系统</a>',
  }, seen);
  const partial = [];
  const result = await discoverSchoolLinks(school, signal(), async (...args) => {
    if (args[1].endsWith('/office')) await teaching;
    return load(...args);
  }, links => {
    partial.push(links);
    if (links.vpn) finishTeaching();
  });
  assert.equal(partial[1].academic, home + 'backup');
  assert.equal(partial[1].vpn, home + 'remote');
  assert.deepEqual(result.links, { academic: home + 'primary', vpn: home + 'remote' });
});

test('拒绝域外跳转、认证票据、伪装链接和操作说明，不执行脚本或提交表单', async () => {
  const seen = [];
  const raw = ['https://example.edu.cn.phishing.test', '//outside.test/', 'https://user:pass@example.edu.cn/',
    'https://otherexample.edu.cn/', 'https://127.0.0.1/', 'file:///tmp/', 'javascript:alert(1)', 'data:text/html,hi',
    '/p?ticket=temporary', '/login?token=secret', '/cas/login?service=https://outside.test/',
    '/s#access_token=private', '/app;jsessionid=private', '/login?redirect_uri=https://example.edu.cn/x%3Fticket%3Dy',
    'https://example.edu.cn:1234/', '/redirect?to=https%3A%2F%2Foutside.test%2F'];
  for (const input of raw) assert.equal(resolveSchoolLink(school, input, home), null, input);
  const html = raw.map(href => `<a href="${href}">统一身份认证</a>`).join('') + `
    <script>document.write('<a href="/jw/">教务系统</a>')</script>
    <form action="/sso"><input name="ticket" value="private"></form>
    <a href="/vpn.pdf">WebVPN</a><a href="/help">教务系统使用手册</a>
    <a href="/news">统一身份认证维护通知</a><a href="/app">VPN 下载</a>
    <a href="/logout">教务管理系统</a><a href="/login">信息门户</a>
    <a href="https://other.example.test/">教务处</a>`;
  const result = await discoverSchoolLinks(school, signal(), fixture({[home]:html},seen));
  assert.deepEqual(result.links,{});
  assert.deepEqual(seen,[home]);
});

test('识别官网原有域名、图片和 GBK 内容，保留内置兜底并优先使用官网路径', () => {
  const gbk = Uint8Array.from([0xbd,0xcc,0xce,0xf1,0xcf,0xb5,0xcd,0xb3]);
  assert.equal(decodeSchoolHtml(gbk, 'text/html; charset=gb2312'), '教务系统');
  assert.equal(decodeSchoolHtml(gbk), '教务系统');
  assert.throws(() => decodeSchoolHtml(new Uint8Array(schoolPageLimit + 1)));
  const preset = { ...school, shortcuts: { academic: 'old.example.edu.cn', identity: 'cas.example.edu.cn' } };
  const links = linksFromSavedHomepage(preset, `<a href="http://jwxt.example.edu.cn/portal/"><img src="1.jpg"></a>`);
  assert.equal(schoolDestination(preset, 'academic', links).url, 'https://jwxt.example.edu.cn/portal/');
  assert.equal(schoolDestination(preset, 'identity', links).source, 'preset');
  assert.equal(schoolDestination(preset, 'vpn', links), null);
});

test('拒绝指南文章、校外访问提示页与信息中心公告页被误判为直达登录入口', async () => {
  const seen = [];
  const pages = {
    [home]: `
      <a href="https://nic.example.edu.cn/18/5d/c4905a137309/page.htm">VPN登录</a>
      <a href="https://deny.example.edu.cn/info/1022/1234.htm">校外访问</a>
      <a href="https://jwc.example.edu.cn/">教务管理系统</a>
      <a href="https://jw.example.edu.cn/main.htm">纪委监察网</a>`,
    'https://jwc.example.edu.cn/': `
      <a href="https://jwglxt.example.edu.cn/jwglxt/">本科教务管理系统</a>`,
  };
  const result = await discoverSchoolLinks(school, signal(), fixture(pages, seen));
  assert.equal(result.links.vpn, undefined);
  assert.equal(result.links.academic, 'https://jwglxt.example.edu.cn/jwglxt/');
  const withSubpath = { ...school, shortcuts: { academic: 'jwxt.example.edu.cn/jwglxt/', identity: 'cas.example.edu.cn/cas/login' } };
  assert.equal(schoolDestination(withSubpath, 'academic')?.url, 'https://jwxt.example.edu.cn/jwglxt/');
  assert.equal(schoolDestination(withSubpath, 'academic')?.host, 'jwxt.example.edu.cn');
  assert.equal(schoolDestination(withSubpath, 'identity')?.url, 'https://cas.example.edu.cn/cas/login');
  for (const bad of ['jwxt.example.edu.cn/../secret', 'jwxt.example.edu.cn//bad', 'jwxt.example.edu.cn/a;jsessionid=1', 'jwxt.example.edu.cn/%2e%2e/x']) {
    assert.equal(schoolDestination({ ...school, shortcuts: { academic: bad } }, 'academic'), null, bad);
  }
});

test('保存的官网网页使用外站基准地址时，仅保留明确指向本校的链接', () => {
  const links = linksFromSavedHomepage(school, `
    <base href="https://outside.test/">
    <a href="/academic">教务系统</a>
    <a href="identity">统一身份认证</a>
    <a href="https://vpn.example.edu.cn/start">WebVPN</a>`);
  assert.deepEqual(links, { vpn: 'https://vpn.example.edu.cn/start' });
});

test('网页请求不携带凭据或来源，不跟随重定向，不下载非 HTML 或超大响应', async t => {
  globalThis.window = {};
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, home);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.redirect, 'error');
    return new Response('<a href="/edu">教务系统</a>', {headers:{'Content-Type':'text/html; charset=utf-8'}});
  });
  const result = await discoverSchoolLinks(school, signal());
  assert.equal(result.links.academic, home + 'edu');
  fetch.mock.mockImplementation(async () => new Response('pdf', {headers:{'Content-Type':'application/pdf'}}));
  await assert.rejects(readSchoolPage(school, home, signal()));
  fetch.mock.mockImplementation(async () => new Response(new Uint8Array(schoolPageLimit + 1), {headers:{'Content-Type':'text/html'}}));
  await assert.rejects(readSchoolPage(school, home, signal()));
  delete globalThis.window;
});

test('原生读取仅跟随本校公开页面的有限跳转，取消会中止正在读取的文档', async () => {
  const seen = [];
  const reader = {
    async read({url,host}) {
      assert.equal(host, school.host);
      seen.push(url);
      return url === home ? {redirect:'/cn/'} : {
        data: Buffer.from('<a href="school/">教务系统</a>').toString('base64'), contentType:'text/html',
      };
    },
    cancel() {},
  };
  globalThis.window = {Capacitor:{Plugins:{SchoolWebsite:reader}}};
  const result = await discoverSchoolLinks(school,signal());
  assert.equal(result.links.academic, home + 'cn/school/');
  assert.deepEqual(seen,[home,home+'cn/']);
  globalThis.window = {desktopApp:{schoolWebsite:reader}};
  for (const redirect of ['https://outside.test/', '/x?ticket=abc', '/cas/login?ticket=temporary']) {
    let requests = 0;
    reader.read = async () => { requests++; return {redirect}; };
    await assert.rejects(readSchoolPage(school, home, signal()));
    assert.equal(requests,1);
  }
  for (const redirect of ['/authserver/login', 'https://sso.example.edu.cn/']) {
    let requests = 0;
    reader.read = async () => { requests++; return { redirect }; };
    const match = await discoverSchoolLinks(school, signal());
    assert.deepEqual(match.links, { identity: new URL(redirect, home).href });
    assert.equal(requests, 1);
    await assert.rejects(readSchoolPage(school, redirect, signal()));
    assert.equal(requests, 1);
  }
  let cancelled;
  reader.read = () => new Promise(() => {});
  reader.cancel = ({ id }) => { cancelled = id; };
  const controller = new AbortController();
  const pending = readSchoolPage(school, home, controller.signal);
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
  assert.match(cancelled,/^\d+-\d+$/);
  delete globalThis.window;
});

test('桌面主进程独立核验目录、协议、子域和文档地址', () => {
  const allowed = new Set([school.host]);
  assert.ok(website.validatePage(allowed,school.host,home));
  assert.ok(website.validatePage(allowed,school.host,'https://office.example.edu.cn/links'));
  assert.equal(website.validatePage(allowed,'other.example.edu.cn',home),false);
  for (const target of ['http://example.edu.cn',home+'?state=abc',home+'#abc','https://fooexample.edu.cn/',
    'https://a:b@example.edu.cn/', 'https://example.edu.cn:8888', 'https://localhost', 'file:///tmp/test.html']) {
    assert.equal(website.validatePage(allowed,school.host,target),false,target);
  }
});
