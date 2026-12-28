import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const origin = 'https://tasks.test';
let browser;

before(async () => {
  assert.ok(existsSync(join(dist, 'index.html')), '请先运行 npm run build');
  const executablePath = process.env.CHROMIUM_PATH || [
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find(path => existsSync(path));
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
});
after(() => browser?.close());

// Isolated storage and only the built files. Never connect to a real account or school.
async function workspace(t, width, theme, floating = false) {
  const mobile = width <= 768;
  const page = await browser.newPage({
    viewport: { width, height: mobile ? 740 : 820 },
    hasTouch: mobile, isMobile: mobile, colorScheme: theme, locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai', serviceWorkers: 'block',
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const path = resolve(dist, name);
    if (!path.startsWith(resolve(dist) + sep) || !existsSync(path)) return route.fulfill({ status: 404 });
    return route.fulfill({ path });
  });
  await page.clock.setFixedTime(new Date('2026-12-28T09:30:00+08:00'));
  if (floating) await page.addInitScript(() => {
    localStorage.setItem('gts_mobile_dock_mode_v1', 'google-fab');
  });
  await page.goto(origin);
  await page.locator('.task-page').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  return page;
}

async function fits(page, scope) {
  await page.locator(scope).first().waitFor();
  const problems = await page.evaluate(async selector => {
    await document.fonts.ready;
    const bad = [];
    if (document.documentElement.scrollWidth > innerWidth) bad.push('document');
    for (const el of document.querySelectorAll(selector)) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      if (box.left < -1 || box.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1) {
        bad.push([el.className, box.left, box.right, el.scrollWidth, el.clientWidth]);
      }
    }
    return bad;
  }, scope);
  assert.deepEqual(problems, [], scope);
}

for (const [width, theme] of [[320, 'light'], [360, 'light'], [360, 'dark'], [820, 'dark'], [1366, 'light']]) {
  test(`${width}px ${theme} · 任务、课表、导入、日历`, async t => {
    const p = await workspace(t, width, theme);
    const mobile = width <= 768;
    const nav = p.locator(mobile ? '.mobile-nav-wrap' : '.sidebar');
    const button = name => p.getByRole('button', { name, exact: true });
    await fits(p, '.topbar, .task-page-header, .task-scroll, .mobile-nav-wrap');
    await button('新建任务').click();
    const title = '测试任务' + 'Project-A9'.repeat(10);
    await p.getByLabel('任务名称').fill(title);
    await button('限时任务').click();
    await p.getByLabel('截止时间').fill('07:00');
    assert.ok(await button('保存').isDisabled());
    await p.getByLabel('截止时间').fill('19:00');
    await p.locator('.composer-details summary').click();
    await fits(p, '.task-composer, .modal-body, .detail-row-inputs, .modal-footer');
    await button('保存').click();
    await p.locator('.task-title').getByText(title, { exact: true }).waitFor();
    await fits(p, '.task-row, .task-content, .task-meta, .task-title');

    await nav.getByText('课表', { exact: true }).click();
    if (mobile) {
      await fits(p, '.tt-mobile-list, .tt-mobile-bar, .course-line');
      await button('全周').click();
    }
    await fits(p, '.tt-grid-scroll, .tt-grid-head, .tt-course-card, .tt-course-time-tag');
    await button('更多课表操作').click();
    await p.getByRole('menuitem', { name: '导入与分享' }).click();
    await p.locator('#portal-url').waitFor();
    await fits(p, '.timetable-import, .import-mode-tabs, .modal-body');
    await p.keyboard.press('Escape');
    await nav.getByText('日历', { exact: true }).click();
    await fits(p, '.calendar-layout, .calendar-grid, .calendar-agenda, .agenda-header');
    await button('在这一天新建任务').click();
    assert.equal(await p.getByLabel('截止日期').inputValue(), '2026-12-28');
  });
}

test('重叠课程在手机上可逐项打开，宽屏上有空间时并排显示', async t => {
  const page = await workspace(t, 360, 'light');
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('gts_local_data_v1'));
    const course = data.courses[0];
    data.courses = ['写作', '绘画'].map((name, i) => ({ ...course, name, id: 'group-' + i }));
    localStorage.setItem('gts_local_data_v1', JSON.stringify(data));
  });
  await page.reload();
  await page.locator('.mobile-nav-wrap').getByText('课表', { exact: true }).click();
  await page.locator('.tt-mode-toggle-btn').click();
  await page.locator('.tt-group').click();
  await fits(page, '.tt-grid-body, .tt-group, .tt-group-picker, .course-line');
  assert.equal(await page.locator('.tt-group-picker .course-line').count(), 2);
  await page.locator('.tt-group-picker').getByText('绘画', { exact: true }).click();
  await page.getByRole('button', { name: '编辑课程' }).click();
  assert.equal(await page.locator('#c-name').inputValue(), '绘画');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1366, height: 820 });
  await page.locator('.tt-course-card.compact-split').first().waitFor();
  assert.equal(await page.locator('.tt-course-card.compact-split').count(), 2);
});

test('悬浮 AI 不挡住滚动到底部的最后一项，切换屏宽会收起手机抽屉', async t => {
  const page = await workspace(t, 360, 'dark', true);
  const nav = page.locator('.mobile-nav-wrap');
  async function clearsButton(container, last) {
    await page.locator(container).evaluate(el => { el.scrollTop = el.scrollHeight; });
    const box = await page.locator(last).last().boundingBox();
    const fab = await page.locator('.mobile-ai-fab').boundingBox();
    assert.ok(box && fab && box.y + box.height <= fab.y, last);
  }
  await clearsButton('.task-scroll', '.upcoming-day-block');
  await nav.getByText('课表', { exact: true }).click();
  await page.locator('.tt-mode-toggle-btn').click();
  await clearsButton('.tt-grid-scroll', '.tt-grid-body');
  await nav.getByText('日历', { exact: true }).click();
  await clearsButton('.calendar-layout', '.calendar-agenda .task-row');
  await page.locator('.sidebar-toggle-btn').click();
  await page.locator('.sidebar.mobile-open').waitFor();
  await page.setViewportSize({ width: 1024, height: 740 });
  await page.locator('.sidebar.mobile-open').waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.locator('.sidebar-toggle-btn[aria-expanded=false]').waitFor();
});
