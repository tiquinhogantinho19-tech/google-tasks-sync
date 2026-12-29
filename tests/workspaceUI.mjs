import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import QRCode from 'qrcode';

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

const portalShareUrl = 'https://jwxt.example.edu/schedule?ticket=demo-only';

// Exercise the real QR decoder with synthetic schedule screenshots. No user data or external service.
async function samplePictures(page) {
  const code = await QRCode.toDataURL(portalShareUrl, { width: 218, margin: 2, errorCorrectionLevel: 'H' });
  return page.evaluate(async code => {
    const drawBase = (width, height) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#bdd6ff';
      ctx.fillRect(124, 944, 92, 235);
      ctx.fillStyle = '#152a56';
      ctx.font = '28px sans-serif';
      ctx.fillText('周一', 135, 908);
      ctx.fillText('示例课', 127, 1030);
      ctx.fillText('1', 70, 992);
      ctx.fillText('2', 70, 1137);
      return { canvas, ctx };
    };

    const { canvas, ctx } = drawBase(864, 1920);
    const plain = canvas.toDataURL();
    const image = new Image();
    image.src = code;
    await image.decode();
    ctx.drawImage(image, 542, 635);
    ctx.fillStyle = '#ff8033';
    ctx.fillRect(637, 730, 28, 28);
    const poster = canvas.toDataURL();

    const tall = drawBase(864, 3400);
    tall.ctx.drawImage(image, 542, 3080);
    const tallPoster = tall.canvas.toDataURL();

    return { code, plain, poster, tallPoster };
  }, code);
}

function pictureFile(url) {
  return { name: 'schedule.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64') };
}

async function openImport(page, tab) {
  await page.locator('.mobile-nav-wrap:visible, .sidebar:visible').getByText('课表', { exact: true }).first().click();
  await page.getByRole('button', { name: '更多课表操作' }).click();
  await page.getByRole('menuitem', { name: '导入与分享' }).click();
  await page.getByRole('tab', { name: tab }).click();
}

async function checkMaskedPoster(page) {
  await page.locator('.info-banner').getByText(/已遮挡图中二维码/).waitFor();
  assert.equal(await page.getByRole('tab', { name: '文件' }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('.import-image-card').count(), 1);
  assert.equal(await page.locator('.ocr-action-btn').count(), 1);
  await fits(page, '.timetable-import, .modal-body, .import-precision-bar, .import-image-grid, .import-actions');
  const preview = page.locator('.import-image-card img');
  const pixels = await preview.evaluate(async img => {
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [canvas.width, canvas.height,
      ctx.getImageData(553, 646, 196, 196).data.every(byte => byte === 255),
      [...ctx.getImageData(130, 946, 1, 1).data]];
  });
  assert.deepEqual(pixels, [864, 1920, true, [189, 214, 255, 255]]);
  return preview.getAttribute('src');
}

function fakeAndroid(initial) {
  window.opened = [];
  window.pending = initial;
  window.TasksAndroidBridge = {
    isCampusPortalSupported: () => true,
    openCampusPortal: url => { window.opened.push(url); return false; },
    openCampusPortalWithOptions: url => {
      window.opened.push(url);
      queueMicrotask(() => window.__onNativePortalResult?.({ ok: false, cancelled: true }));
      return true;
    },
    consumePendingShare: () => {
      const next = window.pending;
      window.pending = null;
      return next ? JSON.stringify(next) : '';
    },
  };
}

test('Android 360px · 拍照识码、独立码与含小码截图分流，且不显示完美校园入口', async t => {
  const p = await workspace(t, 360, 'light');
  await p.evaluate(fakeAndroid);
  const { code, poster, plain } = await samplePictures(p);
  await openImport(p, '二维码');
  assert.equal(await p.getByText(/完美校园/).count(), 0);
  const photo = p.locator('input[capture=environment]');
  const gallery = p.locator('input[accept="image/*"]:not([multiple]):not([capture])');
  const chooser = p.waitForEvent('filechooser');
  await p.getByRole('button', { name: '拍照识码' }).click();
  assert.equal(await (await chooser).element().getAttribute('capture'), 'environment');
  await photo.setInputFiles(pictureFile(code));
  await p.getByText('已识别校园教务链接', { exact: true }).waitFor();
  await fits(p, '.modal-body, .qr-dropzone, .qr-code-paste-row, .qr-auth-card');
  assert.deepEqual(await p.evaluate(() => window.opened), [portalShareUrl]);
  assert.doesNotMatch(await p.locator('.timetable-import').innerText(), /demo-only|完美校园/);
  await gallery.setInputFiles(pictureFile(poster));
  await checkMaskedPoster(p);
  assert.deepEqual(await p.evaluate(() => window.opened), [portalShareUrl]);
  await p.getByRole('button', { name: '移除第 1 张原图' }).click();
  await p.locator('input[accept*=".png"]').setInputFiles(pictureFile(plain));
  await p.locator('.import-image-card img').waitFor();
  assert.equal(await p.locator('.import-image-card').count(), 1);
  assert.equal(await p.locator('.import-image-card img').getAttribute('src'), plain);
  await fits(p, '.timetable-import, .import-sources, .import-precision-bar, .import-actions');
});

test('网页 320px · 文件 3 按钮单行紧凑对齐、含码图遮挡并展示账号 ID 登录', async t => {
  const p = await workspace(t, 320, 'light');
  const { poster } = await samplePictures(p);
  await openImport(p, '文件');
  await fits(p, '.timetable-import, .import-sources');
  await p.locator('input[accept="image/*"][multiple]').setInputFiles(pictureFile(poster));
  await checkMaskedPoster(p);
  assert.equal(await p.getByText(/完美校园/).count(), 0);
  assert.equal(await p.getByText('设置 AI', { exact: true }).count(), 1);
  await p.keyboard.press('Escape');
  await p.evaluate(() => localStorage.setItem('gts_supabase_config_v1', JSON.stringify({
    url: 'https://project.example.test',
    anonKey: 'sb_publishable_examplePublicClientKey1234',
  })));
  await p.reload();
  await p.getByRole('button', { name: '账号与云端同步设置' }).click();
  await p.getByLabel('账号 ID').waitFor();
  assert.equal(await p.getByLabel('账号 ID').getAttribute('type'), 'text');
  await fits(p, '.sync-settings, .modal-body');
});

test('Android 暗色 · 冷启动分享、超长含码图遮挡与 AI 导入只使用已遮码图片，默认追加', async t => {
  const p = await workspace(t, 360, 'dark');
  const { poster, plain, tallPoster } = await samplePictures(p);
  const shared = { kind: 'images', images: [{ fileName: 'sample.png', mimeType: 'image/png', dataUrl: poster }] };
  const requests = [];
  await p.route('https://model.test/**', route => {
    requests.push(route.request().postDataJSON().messages);
    const content = JSON.stringify({
      periods: [
        { period: 1, start: '08:10', end: '08:55' },
        { period: 2, start: '09:00', end: '09:45' },
      ],
      courses: [{ name: '示例课', dayOfWeek: 1, startPeriod: 1, endPeriod: 2, startWeek: 1, endWeek: 10 }],
    });
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { choices: [{ message: { content } }] },
    });
  });
  await p.evaluate(() => localStorage.setItem('gts_ai_config_local_v1', JSON.stringify({
    providerId: 'custom', model: 'test-vision', baseUrl: 'https://model.test', apiKey: 'mock',
  })));
  await p.addInitScript(fakeAndroid, shared);
  await p.reload();
  await checkMaskedPoster(p);
  const send = payload => p.evaluate(payload => {
    window.pending = payload;
    window.__onNativeSharedImportReady();
    window.__onNativeSharedImportReady();
  }, payload);
  await send({ kind: 'text', text: `教务课表入口：${portalShareUrl}。` });
  await p.getByText('已识别校园教务链接', { exact: true }).waitFor();
  assert.equal(await p.getByLabel('链接或分享口令').inputValue(), '');
  assert.deepEqual(await p.evaluate(() => window.opened), []);
  await send(shared);
  const masked = await checkMaskedPoster(p);
  assert.equal(requests.length, 0);
  const courses = () => p.evaluate(() => JSON.parse(localStorage.getItem('gts_local_data_v1')).courses.map(c => c.id));
  const existing = await courses();
  await p.getByRole('button', { name: 'AI 识别', exact: true }).click();
  await p.locator('.import-preview-name').getByText('示例课').waitFor();
  assert.equal(requests.length, 1);
  assert.match(requests[0][0].content, /遮挡/);
  const images = requests[0][1].content.filter(item => item.type === 'image_url').map(item => item.image_url.url);
  assert.ok(images.includes(masked) && !images.includes(poster));
  assert.doesNotMatch(JSON.stringify(requests), /demo-only/);
  assert.equal(await p.getByLabel('替换现有课表').isChecked(), false);
  assert.equal(await p.getByLabel('更新作息').isChecked(), false);
  await fits(p, '.modal-body, .import-preview-list, .import-preview-row, .modal-footer');
  assert.deepEqual(await courses(), existing);
  await p.getByRole('button', { name: /确认导入 1 门/ }).click();
  await p.waitForFunction(n => JSON.parse(localStorage.getItem('gts_local_data_v1')).courses.length === n, existing.length + 1);
  const updated = await courses();
  assert.ok(existing.every(id => updated.includes(id)));

  // Ultra-tall screenshot with a bottom-corner QR masks cleanly without throwing
  await send({ kind: 'images', images: [{ fileName: 'tall.png', mimeType: 'image/png', dataUrl: tallPoster }] });
  await p.locator('.info-banner').getByText(/已遮挡图中二维码/).waitFor();
  const tallMaskedOk = await p.locator('.import-image-card img').evaluate(async img => {
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(553, 3091, 196, 196).data.every(byte => byte === 255);
  });
  assert.equal(tallMaskedOk, true);
  assert.equal(requests.length, 1);

  // Plain screenshot via system share auto-runs AI recognition
  await send({ kind: 'images', images: [{ fileName: 'plain.png', mimeType: 'image/png', dataUrl: plain }] });
  await p.locator('.import-preview-name').getByText('示例课').waitFor();
  assert.equal(requests.length, 2);
  assert.ok(requests[1][1].content.some(item => item.image_url?.url === plain));
  assert.deepEqual(await courses(), updated);
});

test('粘贴含小码截图自动遮挡并保留图片，不误跳转外部网页', async t => {
  const p = await workspace(t, 360, 'dark');
  await p.evaluate(fakeAndroid);
  const { poster } = await samplePictures(p);
  await openImport(p, '文件');
  await p.evaluate(async dataUrl => {
    const file = new File([await (await fetch(dataUrl)).blob()], 'paste.png', { type: 'image/png' });
    const clipboardData = new DataTransfer();
    clipboardData.items.add(file);
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData }));
  }, poster);
  await checkMaskedPoster(p);
  assert.deepEqual(await p.evaluate(() => window.opened), []);
});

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

test('AI 助手 · 快捷查询本地秒出、流式出字、停止生成与清空对话彻底中断请求', async t => {
  const p = await workspace(t, 360, 'light');
  let chatRequests = 0;
  await p.evaluate(() => localStorage.setItem('gts_ai_config_local_v1', JSON.stringify({
    providerId: 'custom', model: 'test-stream', baseUrl: 'https://chat.test', apiKey: 'mock',
  })));
  await p.reload();

  await p.route('https://chat.test/**', async route => {
    chatRequests += 1;
    const body = route.request().postDataJSON();
    const lastUser = body.messages[body.messages.length - 1]?.content || '';
    if (lastUser.includes('慢请求')) {
      await new Promise(resolve => setTimeout(resolve, 10000));
      return route.abort().catch(() => {});
    }
    const sse = [
      'data: {"choices":[{"delta":{"content":"## 今日小结\\n- **状态**："}}]}',
      'data: {"choices":[{"delta":{"content":"今天安排很轻松\\n- 建议看下 `离散数学`"}}]}',
      'data: [DONE]',
      '',
    ].join('\n\n');
    return route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-origin': '*',
        'content-type': 'text/event-stream',
      },
      body: sse,
    });
  });

  const viewportContent = await p.locator('meta[name="viewport"]').getAttribute('content');
  assert.match(viewportContent || '', /maximum-scale=1\.0/);
  assert.match(viewportContent || '', /user-scalable=no/);

  await p.locator('.mobile-nav-wrap').getByText('AI', { exact: true }).click();
  await p.getByRole('button', { name: '下一节课' }).click();
  await p.locator('.ai-bubble.assistant').getByText(/本地即时读取课表与任务/).waitFor();
  assert.equal(chatRequests, 0);

  // Quick-action shortcuts stay accessible in a compact bottom strip even after chatting
  await p.locator('.ai-quick-strip').waitFor();
  await p.locator('.ai-quick-strip').getByRole('button', { name: '明日课表' }).click();
  assert.equal(await p.locator('.ai-bubble.assistant').count(), 2);
  assert.equal(chatRequests, 0);

  // Streaming normal Q&A renders rich Markdown + Copy button and persists across reload
  await p.getByLabel('消息').fill('帮我总结一下今天怎么样');
  await p.getByRole('button', { name: '发送' }).click();
  await p.locator('.ai-bubble.assistant .ai-md-heading').getByText('今日小结').waitFor();
  await p.locator('.ai-bubble.assistant .ai-md-list li').first().waitFor();
  await p.locator('.ai-bubble.assistant .ai-inline-code').getByText('离散数学').waitFor();
  assert.ok((await p.locator('.ai-copy-btn').count()) >= 1);
  assert.equal(chatRequests, 1);

  // Reloading keeps persisted chat history
  await p.reload();
  await p.locator('.mobile-nav-wrap').getByText('AI', { exact: true }).click();
  await p.locator('.ai-bubble.assistant .ai-md-heading').getByText('今日小结').waitFor();

  // Slow hanging request -> clicking Stop or Clear cancels cleanly (no stuck thinking bubble!)
  await p.getByLabel('消息').fill('测试一个慢请求');
  await p.getByRole('button', { name: '发送' }).click();
  await p.getByRole('button', { name: '停止生成' }).waitFor();
  await p.getByRole('button', { name: '清空对话' }).click();
  await p.getByText('今天想安排什么？').waitFor();
  assert.equal(await p.locator('.ai-bubble.assistant').count(), 0);
  assert.equal(await p.getByRole('button', { name: '下一节课' }).isDisabled(), false);
});

test('全局搜索覆盖课表课程，且设置页支持手动检查更新与提醒开关', async t => {
  const p = await workspace(t, 360, 'light');
  await p.route('https://api.github.com/repos/**/releases/latest', route =>
    route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-origin': '*',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        tag_name: 'v9.9.9',
        html_url: 'https://github.com/tiquinhogantinho19-tech/google-tasks-sync/releases/tag/v9.9.9',
      }),
    }),
  );

  // Search matches seeded timetable course
  await p.getByRole('button', { name: '搜索' }).click();
  await p.getByLabel('搜索任务').fill('数据结构');
  await p.locator('section[aria-label="匹配的课程"] .course-line').first().waitFor();
  await fits(p, '.task-scroll, section[aria-label="匹配的课程"]');
  await p.getByRole('button', { name: '清除搜索' }).click();

  // Open SyncModal -> check update pill + reminder switch
  await p.locator('.avatar-btn').click();
  await p.locator('.sync-settings').waitFor();
  await p.locator('.version-check-btn').click();
  await p.locator('.update-banner').getByText('发现新版本 v9.9.9').waitFor();
  const reminderSwitch = p.getByRole('switch', { name: '课前与考试提醒' });
  assert.equal(await reminderSwitch.getAttribute('aria-checked'), 'true');
  await reminderSwitch.click();
  assert.equal(await reminderSwitch.getAttribute('aria-checked'), 'false');
  await p.locator('.settings-section summary').filter({ hasText: '备份与恢复' }).click();
  await p.getByRole('button', { name: '导出日历 (.ics)' }).waitFor();
  await fits(p, '.sync-settings, .modal-body, .update-banner');
  await p.keyboard.press('Escape');

  // Inline list deletion confirmation (no blocking window.confirm) + undo restoration
  let nativeDialogTriggered = false;
  p.on('dialog', dialog => {
    nativeDialogTriggered = true;
    dialog.dismiss().catch(() => {});
  });
  await p.locator('.sidebar-toggle-btn').click();
  await p.locator('.sidebar.mobile-open').waitFor();
  await p.locator('.sidebar .list-edit-trigger').last().click();
  await p.getByRole('button', { name: '删除列表' }).click();
  await p.getByRole('button', { name: '确认删除' }).click();
  assert.equal(nativeDialogTriggered, false);
  await p.locator('.snackbar').getByRole('button', { name: '撤销' }).click();

  // Close mobile sidebar before switching to timetable via bottom nav
  if (await p.locator('.sidebar.mobile-open').isVisible()) {
    await p.getByRole('button', { name: '关闭导航栏' }).click();
  }

  // Timetable menu has .ics export and CourseEditModal shows live conflict warning
  await p.locator('.mobile-nav-wrap').getByText('课表', { exact: true }).click();
  await p.getByRole('button', { name: '更多课表操作' }).click();
  await p.getByRole('menuitem', { name: '导出到系统日历 (.ics)' }).waitFor();
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: '添加课程' }).click();
  await p.locator('#c-sp').selectOption('5');
  await p.locator('.course-conflict-hint').getByText(/数据结构与算法/).waitFor();
  await fits(p, '.modal-card, .course-conflict-hint');
  await p.keyboard.press('Escape');

  // Calendar displays statutory China holidays (休 / 班) and festival name cleanly without overflow
  await p.locator('.mobile-nav-wrap').getByText('日历', { exact: true }).click();
  await p.getByRole('button', { name: '下个月' }).click();
  await p.locator('.planner-title').getByText('2027年1月').waitFor();
  await p.locator('.cal-holiday-badge.rest').first().waitFor();
  await p.locator('.cal-festival-label').getByText('元旦').waitFor();
  await p.locator('.cal-holiday-badge.work').first().waitFor();
  await p.locator('.calendar-cell.is-holiday-rest').first().click();
  await p.locator('.agenda-holiday-pill.rest').getByText(/休 · 元旦/).waitFor();
  await fits(p, '.calendar-layout, .calendar-grid, .calendar-agenda, .agenda-header');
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

test('官网 HTML 仅补充缺少的入口，不覆盖已验证的内置域名', async t => {
  const p = await workspace(t, 360, 'dark');
  const rows = JSON.parse(readFileSync('src/data/schools.json', 'utf8'));
  const presets = JSON.parse(readFileSync('src/data/school-shortcuts.json', 'utf8'));
  const [name, , host] = rows.find(([, , h]) => {
    const item = presets[h.replace(/^www\./, '')];
    return item?.academic && !item.identity;
  });
  const domain = host.replace(/^www\./, '');
  await openImport(p, '教务登录');
  await p.locator('#portal-url').fill(name);
  const input = p.locator('.school-status input[type=file]');
  await input.waitFor({ state: 'attached' });
  const saved = `<a href="https://alternate.${domain}/jwglxt/">教务系统</a>
    <a href="https://sso.${domain}/cas/login">统一身份认证</a>`;
  await input.setInputFiles({ name: 'home.html', mimeType: 'text/html', buffer: Buffer.from(saved) });
  await p.locator('.school-entrances input[value=identity]:enabled').waitFor({ state: 'attached' });
  const selected = p.locator('.school-entrances label.selected');
  assert.equal(await selected.locator('input').inputValue(), 'academic');
  assert.equal(await selected.locator('small').innerText(), '内置 · ' + presets[domain].academic.split('/')[0]);
  await fits(p, '.school-entrances, .school-entrances label, .school-status, .portal-action-row');
});

// The packaged SDK and React UI run normally. Only the HTTP responses and
// authenticated test session are fixtures. The WebSocket never leaves Chromium.
async function syncWorkspace(t) {
  const p = await workspace(t, 360, 'light');
  const server = { hold: null, failCourses: false, failLogout: false, writes: [] };
  const title = '仅属于测试账号的任务';
  const rows = {
    task_lists: [{ id: 'list', name: '测试清单', is_default: true }],
    tasks: [{ id: 'task', list_id: 'list', title, due_date: '2026-12-28' }],
    subtasks: [],
    courses: [{ id: 'course', name: '示例课', day_of_week: 3, start_period: 1, end_period: 2,
      start_week: 1, end_week: 12, week_type: 'all' }],
    user_settings: [{ ai_config: { apiKey: 'test-ai', ocrApiKey: 'test-ocr', syncKeysToCloud: true } }],
  };
  await p.routeWebSocket('**/*', () => {});
  await p.route('https://sync.test/**', async route => {
    const req = route.request();
    const table = new URL(req.url()).pathname.split('/').pop();
    const send = (status, json) => route.fulfill({
      status, json, headers: { 'access-control-allow-origin': origin },
    });
    if (table === 'logout') return server.failLogout ? send(503, { message: 'offline' }) : send(204);
    if (table === 'courses' && server.failCourses) return send(400, { message: 'unavailable' });
    if (req.method() === 'GET') {
      const snapshot = structuredClone(rows[table]);
      if (table === 'tasks' && server.hold) await server.hold;
      return send(200, snapshot);
    }
    server.writes.push(req.postDataJSON());
    return send(201, {});
  });
  await p.evaluate(() => {
    localStorage.setItem('gts_supabase_config_v1', JSON.stringify({
      url: 'https://sync.test', anonKey: 'sb_publishable_examplePublicClientKey1234',
    }));
    localStorage.setItem('sb-sync-auth-token', JSON.stringify({
      access_token: 'fixture', refresh_token: 'fixture', expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'demo', email: 'demo@example.test' }, token_type: 'bearer',
    }));
  });
  await p.reload();
  const row = p.locator('.task-row').filter({ hasText: title });
  await row.waitFor();
  await p.locator('.avatar-btn').click();
  await p.locator('.account-summary').getByText(/已同步/).waitFor();
  const button = name => p.getByRole('button', { name, exact: true }).first();
  const pull = async () => {
    const deferred = Promise.withResolvers();
    server.hold = deferred.promise;
    t.after(deferred.resolve);
    const isRead = req => req.method() === 'GET' && req.url().startsWith('https://sync.test/rest/v1/tasks?');
    const started = p.waitForRequest(isRead);
    await button('同步').click();
    await started;
    return async () => {
      const done = p.waitForResponse(r => isRead(r.request()));
      deferred.resolve();
      await (await done).finished();
      await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    };
  };
  const backup = async () => {
    const settings = p.locator('.settings-section').filter({ hasText: '备份与恢复' });
    if (!(await settings.evaluate(el => el.open))) await settings.locator('summary').click();
    const download = p.waitForEvent('download');
    await button('导出备份').click();
    const json = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    assert.deepEqual(Object.keys(json.data).sort(), ['courses', 'lists', 'subtasks', 'tasks', 'timetableSettings']);
    return json.data;
  };
  return { p, server, row, button, pull, backup };
}

test('360px · 导出备份隔离 AI 配置，退出后丢弃旧账号的迟到响应', async t => {
  const { p, row, button, pull, backup } = await syncWorkspace(t);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.gts_ai_config_user_demo).apiKey === 'test-ai'), true);
  assert.equal(await p.evaluate(() => 'aiConfig' in JSON.parse(localStorage.gts_cloud_cache_v1_demo)), false);
  assert.equal((await backup()).tasks[0].id, 'task');
  const finish = await pull();
  await button('退出').click();
  await p.locator('#sync-account').waitFor();
  await finish();
  assert.equal(await row.count(), 0);
  assert.equal((await backup()).tasks.some(task => task.id === 'task'), false);
  await fits(p, '.sync-settings, .modal-body');
});

test('手动同步不覆盖刚完成的编辑，即使请求返回前队列已清空', async t => {
  const { p, server, row, pull } = await syncWorkspace(t);
  const finish = await pull();
  await p.keyboard.press('Escape');
  await row.locator('[aria-label="加星标"]').click();
  await p.waitForFunction(() => JSON.parse(localStorage.gts_cloud_cache_v1_demo).tasks[0].isStarred &&
    !localStorage.gts_offline_sync_queue_v1_demo);
  assert.equal(server.writes[0].is_starred, true);
  await finish();
  assert.equal(await row.locator('[aria-label="取消星标"]').count(), 1);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.gts_cloud_cache_v1_demo).tasks[0].isStarred), true);
});

test('课表读取失败保留已缓存课程，退出失败明确提示账号仍登录', async t => {
  const { p, server, button, backup } = await syncWorkspace(t);
  server.failCourses = true;
  await button('同步').click();
  await p.locator('.account-summary').getByText(/同步异常/).waitFor();
  assert.equal((await backup()).courses[0].id, 'course');
  server.failLogout = true;
  await button('退出').click();
  await p.locator('.sync-settings').getByRole('alert').filter({ hasText: /退出失败/ }).waitFor();
  assert.equal(await p.locator('#sync-account').count(), 0);
  assert.equal(await p.locator('.account-summary').count(), 1);
  await fits(p, '.sync-settings, .info-banner, .modal-body');
});

test('PWA · 第一次安装即支持离线重开，与同源其它应用的缓存隔离', async t => {
  // Register the real service worker under a Pages-style subpath on loopback.
  const scope = '/tasks/';
  const mime = {
    '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
  };
  let offline = false;
  const server = createServer((req, res) => {
    if (offline) return req.socket.destroy();
    if (req.url === '/seed') return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>test</title>');
    if (!req.url.startsWith(scope)) return res.writeHead(404).end();
    const file = resolve(dist, req.url.slice(scope.length) || 'index.html');
    if (!file.startsWith(resolve(dist) + sep) || !existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const p = await browser.newPage({ viewport: { width: 360, height: 740 }, serviceWorkers: 'allow' });
  p.setDefaultTimeout(10000);
  t.after(async () => {
    await p.close();
    server.close();
    server.closeAllConnections();
  });
  await p.context().route('**/*', r => r.request().url().startsWith(base + '/') ? r.continue() : r.abort());
  await p.goto(base + '/seed');
  await p.evaluate(async () => {
    const cache = await caches.open('another-application');
    await cache.put('/other', new Response('preserved'));
  });
  await p.goto(base + scope);
  await p.locator('.task-page').waitFor();
  await p.waitForFunction(() => navigator.serviceWorker.controller !== null);
  assert.equal(await p.evaluate(async () => (await caches.match('/other'))?.text()), 'preserved');
  offline = true;
  await p.context().setOffline(true);
  await (await p.context().newCDPSession(p)).send('Network.clearBrowserCache');
  await p.reload();
  await p.locator('.task-page').waitFor();
  await p.waitForFunction(() => [...document.images].every(img => img.naturalWidth > 0));
  await openImport(p, '教务登录');
  await p.locator('#portal-url').waitFor();
  await fits(p, '.timetable-import, .modal-body');
});
