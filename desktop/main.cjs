const {
  app,
  BrowserWindow,
  WebContentsView,
  Menu,
  protocol,
  net,
  shell,
  session,
  ipcMain,
  nativeImage,
  screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { createSchoolReader } = require('./school-website.cjs');

const APP_SCHEME = 'app';
const APP_HOST = 'tasks';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let activePortalWindow = null;
let schoolReader;

function normalizePortalUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || /[\\\x00-\x1f\x7f]/.test(trimmed)) return null;
  const withScheme = /^https?:\/\//i.test(trimmed);
  if (!withScheme && /^[a-z][\w+.-]*:/i.test(trimmed) &&
      !/^(?:localhost|[^/:?#]+\.[^/:?#]+):\d+(?:[/?#]|$)/i.test(trimmed)) return null;
  try {
    const u = new URL(withScheme ? trimmed : `https://${trimmed}`);
    if (u.username || u.password || !['http:', 'https:'].includes(u.protocol)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

// Runs only after the user's extraction request. Retain timetable structure without
// forwarding hidden form values, resource URLs or event handlers to the app.
function extractPortalFrame() {
  if (Array.from(document.querySelectorAll('input[type=password], input[autocomplete=one-time-code]')).some(
    (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden',
  )) {
    return { login: true };
  }
  const tables = [];
  const allowed = new Set(['id', 'class', 'title', 'rowspan', 'colspan']);
  let length = 0;
  for (const table of document.querySelectorAll('table')) {
    // Nested timetables are already included in their outer table.
    if (table.parentElement?.closest('table') || !table.getClientRects().length ||
        getComputedStyle(table).visibility === 'hidden' || table.closest('[aria-hidden="true"]')) continue;
    const copy = table.cloneNode(true);
    copy.querySelectorAll(
      'script,style,template,noscript,input,button,textarea,select,iframe,object,embed,img,svg',
    ).forEach((node) => node.remove());
    for (const node of [copy, ...copy.querySelectorAll('*')]) {
      if (node.matches('[hidden], [aria-hidden="true"], .sr-only') ||
          node.style?.display === 'none' || node.style?.visibility === 'hidden') {
        if (!node.matches('td, th')) {
          node.remove();
          continue;
        }
        // Removing a hidden cell outright can shift the following courses by a day.
        node.replaceChildren();
      }
      for (const attr of node.getAttributeNames()) {
        if (!allowed.has(attr)) node.removeAttribute(attr);
      }
    }
    if (!copy.textContent.trim()) continue;
    const html = copy.outerHTML;
    length += html.length;
    if (length > 1_000_000) return { tooLarge: true };
    tables.push(html);
  }
  return { tables, text: (document.body?.innerText || '').trim().slice(0, 60000) };
}

const FRAME_EXTRACT_SCRIPT = `(${extractPortalFrame.toString()})()`;

function detectPortalFrame() {
  const isVisible = (el) => {
    if (!el || !el.getClientRects?.().length) return false;
    try {
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity || '1') > 0;
    } catch {
      return true;
    }
  };
  if (
    Array.from(document.querySelectorAll('input[type=password], input[autocomplete=one-time-code]')).some(
      (el) => isVisible(el),
    )
  ) {
    return { login: true };
  }
  const smsInputs = Array.from(
    document.querySelectorAll(
      "input[placeholder*='验证码'], input[placeholder*='短信'], input[placeholder*='手机号'], input[name*='captcha'], input[name*='verify']",
    ),
  ).filter((el) => isVisible(el));
  const bodyHead = (document.body?.innerText || '').slice(0, 1200);
  if (smsInputs.length >= 1 && /登录|登入|身份认证|获取验证码|短信登录/.test(bodyHead)) {
    return { login: true };
  }
  const dayTokens = [
    '周一', '周二', '周三', '周四', '周五', '周六', '周日', '周天',
    '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日', '星期天',
  ];
  const periodRe = /第?\s*\d{1,2}\s*[-~～]\s*\d{1,2}\s*节|第\s*[1-9一二三四五六七八九十]\s*大?节|\b0?[89]:\d{2}\b|\b1[0-9]:\d{2}\b/g;
  const weekRangeRe = /\d{1,2}\s*[-~～至到]\s*\d{1,2}\s*周|第\s*\d{1,2}\s*周|[（(][单双]周?[）)]/g;
  const cardScheduleRe = /(?:星期|周)[一二三四五六日天]\s*(?:第?\s*\d{1,2}\s*[-~～—–至到]\s*\d{1,2}\s*节|\d{1,2}\s*[:：]\s*\d{2}\s*[-~～]\s*\d{1,2}\s*[:：]\s*\d{2})/g;
  const appOnlyRe = /获取\s*TOKEN\s*(?:为空|失败)|TOKEN\s*(?:为空|失败|无效|过期)|仅支持.{0,10}客户端|请在.{0,10}(?:APP|客户端|微信|钉钉|学习通).{0,6}打开/i;

  let tableReady = false;
  for (const tbl of document.querySelectorAll('table')) {
    if (!isVisible(tbl)) continue;
    const txt = (tbl.innerText || '').trim();
    if (txt.length < 160) continue;
    const foundDays = new Set();
    dayTokens.forEach((tok, idx) => {
      if (txt.includes(tok)) foundDays.add(idx % 8);
    });
    const pHits = (txt.match(periodRe) || []).length;
    const wHits = (txt.match(weekRangeRe) || []).length;
    if (foundDays.size >= 4 && (pHits >= 3 || wHits >= 2)) {
      tableReady = true;
      break;
    }
  }
  const bodyText = (document.body?.innerText || '').slice(0, 30000);
  const titleHint = /课表|课程表|分享课表|我的课程|学期课表|schedule|timetable/i.test(document.title || '');
  return {
    login: false,
    tableReady,
    cardHits: (bodyText.match(cardScheduleRe) || []).length,
    weekHits: (bodyText.match(weekRangeRe) || []).length,
    titleHint,
    appOnly: appOnlyRe.test(bodyText),
  };
}

const FRAME_DETECT_SCRIPT = `(${detectPortalFrame.toString()})()`;

async function detectPortalPage(wc) {
  const frames = wc.mainFrame?.framesInSubtree || [];
  let tableReady = false;
  let cardHits = 0;
  let weekHits = 0;
  let titleHint = false;
  let appOnly = false;
  for (const frame of frames) {
    if (frame.detached) continue;
    const res = await frame.executeJavaScript(FRAME_DETECT_SCRIPT).catch(() => null);
    if (!res) continue;
    if (res.login) return { status: 'login' };
    if (res.tableReady) tableReady = true;
    cardHits += res.cardHits || 0;
    weekHits += res.weekHits || 0;
    if (res.titleHint) titleHint = true;
    if (res.appOnly) appOnly = true;
  }
  const cardReady = cardHits >= 3 && (weekHits >= 2 || titleHint || cardHits >= 5);
  if (tableReady || cardReady) {
    return { status: 'ready', reason: tableReady ? 'table' : 'cards' };
  }
  if (appOnly) return { status: 'app_only' };
  return { status: 'browsing' };
}

async function readPortalPage(wc) {
  const pageUrl = wc.getURL();
  const mainFrame = wc.mainFrame;
  const frames = mainFrame.framesInSubtree;
  const tables = [];
  const texts = [];
  let totalLength = 0;
  for (const frame of frames) {
    if (frame.detached) continue;
    const result = await frame.executeJavaScript(FRAME_EXTRACT_SCRIPT).catch(() => null);
    if (!result && frame === mainFrame) throw new Error('无法读取页面，请刷新后重试');
    if (!result) continue; // A subframe may have disappeared while loading.
    if (result.login) throw new Error('请先登录并进入个人课表页');
    if (result.tooLarge) throw new Error('页面内容过多，请单独打开课表页');
    for (const table of result.tables) {
      totalLength += table.length;
      if (totalLength > 1_000_000) throw new Error('页面内容过多，请单独打开课表页');
      tables.push(table);
    }
    if (result.text) texts.push(result.text);
  }

  let imageDataUrl;
  try {
    const captured = await wc.capturePage();
    if (!captured.isEmpty()) {
      const size = captured.getSize();
      const image = size.width > 3200
        ? captured.resize({ width: 3200, quality: 'best' }) : captured;
      // Lossless PNG preserves crisp small text in dense timetables without JPEG artifacts
      imageDataUrl = `data:image/png;base64,${image.toPNG().toString('base64')}`;
    }
  } catch {
    // Text or tables alone can still be parsed locally.
  }
  if (wc.isDestroyed() || mainFrame.detached || wc.getURL() !== pageUrl || wc.isLoadingMainFrame()) {
    throw new Error('页面已切换，请重新提取');
  }
  if (!tables.length && !texts.length && !imageDataUrl) throw new Error('未获取到内容，请刷新后重试');
  const stripQueries = (s) => s.replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1');
  return {
    title: stripQueries(wc.getTitle()),
    html: tables.join('\n'),
    text: stripQueries(texts.join('\n\n').slice(0, 60000)),
    imageDataUrl,
    frameCount: frames.length,
    tableCount: tables.length,
  };
}

function openCampusPortalAndExtract(rawUrl, options = {}) {
  return new Promise((resolve) => {
    const startUrl = normalizePortalUrl(rawUrl);
    if (!startUrl) {
      resolve({ ok: false, error: '请输入有效的 http:// 或 https:// 教务系统网址' });
      return;
    }

    if (activePortalWindow && !activePortalWindow.isDestroyed()) {
      activePortalWindow.focus();
      resolve({ ok: false, error: '教务系统窗口已打开，请在已打开窗口中登录并提取' });
      return;
    }

    const TOOLBAR_H = 60;
    const iconPath = path.join(__dirname, 'build', 'icon.ico');
    const portalWin = new BrowserWindow({
      width: 1180,
      height: 780,
      minWidth: 820,
      minHeight: 560,
      parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
      title: '教务系统登录与课表提取 · 日程清单',
      backgroundColor: '#F8FAFD',
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'portal-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    activePortalWindow = portalWin;
    portalWin.setMenu(null);

    const portalSession = session.fromPartition('persist:campus-portal');
    // A dedicated session keeps the campus login separate from the app's permissions.
    portalSession.setPermissionCheckHandler(() => false);
    portalSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    const views = [];
    const current = () => views.at(-1)?.webContents;
    const closeViews = () => {
      for (const view of views.splice(0).reverse()) {
        if (!portalWin.isDestroyed()) portalWin.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed()) view.webContents.close();
      }
    };

    const layoutView = () => {
      const contentView = views.at(-1);
      if (portalWin.isDestroyed() || !contentView) return;
      const [cw, ch] = portalWin.getContentSize();
      contentView.setBounds({
        x: 0,
        y: TOOLBAR_H,
        width: Math.max(0, cw),
        height: Math.max(0, ch - TOOLBAR_H),
      });
    };

    portalWin.on('resize', layoutView);
    portalWin.on('maximize', layoutView);
    portalWin.on('unmaximize', layoutView);

    let settled = false;
    let extracting = false;
    let clearing = false;
    let autoExtractEnabled = Boolean(options?.autoExtract);
    let timetableDetected = false;
    let autoExtractPending = false;
    let sawAppOnly = false;
    let probeTimer = null;
    let autoTimer = null;

    const clearTimers = () => {
      if (probeTimer) {
        clearTimeout(probeTimer);
        probeTimer = null;
      }
      if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
      }
      autoExtractPending = false;
    };

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimers();
      ipcMain.removeListener('portal:toolbar-action', onToolbarAction);
      activePortalWindow = null;
      closeViews();
      if (!portalWin.isDestroyed()) {
        portalWin.close();
      }
      resolve(payload);
    };

    const pushState = (extra = {}) => {
      const wc = current();
      if (settled || portalWin.isDestroyed() || !wc || wc.isDestroyed()) return;
      portalWin.webContents.send('portal:state', {
        url: wc.getURL() || startUrl,
        loading: wc.isLoading(),
        canGoBack: views.length > 1 || wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        extracting,
        clearing,
        autoExtractEnabled,
        autoExtractPending,
        timetableDetected,
        ...extra,
      });
    };

    const runExtraction = async (triggeredByAuto = false) => {
      const wc = current();
      if (settled || !wc || wc.isDestroyed() || extracting || clearing) return;
      if (wc.isLoadingMainFrame()) {
        if (!triggeredByAuto) pushState({ statusText: '请等待课表页面加载完成' });
        else scheduleProbe(1200);
        return;
      }
      clearTimers();
      extracting = true;
      pushState({ statusText: triggeredByAuto ? '检测到课表，正在自动提取...' : '正在读取课表与子页面...' });
      let timeout;
      try {
        const result = await Promise.race([
          readPortalPage(wc),
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('提取超时，请刷新后重试')), 10000);
          }),
        ]);
        if (wc !== current()) throw new Error('页面已切换，请重新提取');
        finish({ ok: true, url: startUrl, autoExtracted: triggeredByAuto, ...result });
      } catch (err) {
        extracting = false;
        pushState({ statusText: err.message || '提取失败，请刷新重试' });
        scheduleProbe(2200);
      } finally {
        clearTimeout(timeout);
      }
    };

    const startAutoExtractCountdown = () => {
      if (autoTimer) clearTimeout(autoTimer);
      autoTimer = null;
      if (settled || extracting || clearing) return;
      autoExtractPending = true;
      pushState({ statusText: '已检测到课表，1.5秒后自动提取（点「暂停自动」可手动切换学期）' });
      autoTimer = setTimeout(() => {
        autoTimer = null;
        if (!autoExtractPending || settled || extracting || clearing) return;
        autoExtractPending = false;
        void runExtraction(true);
      }, 1500);
    };

    const scheduleProbe = (delayMs = 1800) => {
      if (probeTimer) clearTimeout(probeTimer);
      probeTimer = null;
      if (settled || extracting || clearing || autoExtractPending) return;
      probeTimer = setTimeout(() => {
        probeTimer = null;
        void runProbe();
      }, delayMs);
    };

    const runProbe = async () => {
      const wc = current();
      if (settled || !wc || wc.isDestroyed() || extracting || clearing || autoExtractPending) return;
      if (wc.isLoadingMainFrame()) {
        scheduleProbe(1200);
        return;
      }
      const res = await detectPortalPage(wc).catch(() => ({ status: 'browsing' }));
      if (settled || wc !== current() || extracting || clearing || autoExtractPending) return;
      if (res.status === 'ready' || res.status === 'login') sawAppOnly = false;
      if (res.status === 'ready') {
        timetableDetected = true;
        if (autoExtractEnabled) {
          startAutoExtractCountdown();
        } else {
          pushState({ statusText: '已检测到课表，点击右侧按钮立即提取' });
        }
        return;
      }
      timetableDetected = false;
      if (res.status === 'login') {
        pushState({
          statusText: autoExtractEnabled ? '请先完成登录，进入课表页后将自动提取' : '请先登录并进入课表页',
        });
        scheduleProbe(2200);
      } else if (res.status === 'app_only') {
        sawAppOnly = true;
        pushState({ statusText: '该页面限制在原 App 内打开，可返回使用原图/截图导课' });
        scheduleProbe(2600);
      } else {
        pushState();
        scheduleProbe(2000);
      }
    };

    const allowedNavigation = (url) => url === 'about:blank' ||
      (/^https?:\/\//i.test(url) && normalizePortalUrl(url) !== null);

    // Let Chromium open new targets itself. Replaying their URL as a GET loses
    // form POST data and breaks SSO flows relying on window.opener / window.close().
    const openView = (options = {}) => {
      const view = new WebContentsView({
        ...options,
        webPreferences: {
          ...options.webPreferences,
          session: portalSession,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
        },
      });
      const wc = view.webContents;
      views.at(-1)?.setVisible(false);
      views.push(view);
      portalWin.contentView.addChildView(view);
      layoutView();
      wc.setWindowOpenHandler(({ url }) => {
        if (wc !== current() || views.length >= 5 || !allowedNavigation(url)) {
          return { action: 'deny' };
        }
        return { action: 'allow', createWindow: openView };
      });
      const guardNavigation = (event) => {
        if (event.isMainFrame && !allowedNavigation(event.url)) {
          event.preventDefault();
          if (/^[a-z][a-z0-9+.-]*:\/\//i.test(event.url || '')) {
            sawAppOnly = true;
            if (wc === current()) {
              pushState({ statusText: '页面尝试唤起外部 App，若无法登录可返回用原图导课' });
            }
            return;
          }
          if (wc === current()) pushState({ statusText: '仅支持 HTTP 或 HTTPS 网页' });
        }
      };
      wc.on('will-navigate', guardNavigation);
      wc.on('will-redirect', guardNavigation);
      let loadError = '';
      const update = () => {
        if (wc === current()) pushState({ statusText: loadError });
      };
      wc.on('did-start-loading', () => {
        loadError = '';
        if (wc === current()) {
          clearTimers();
          timetableDetected = false;
        }
        update();
      });
      wc.on('did-stop-loading', () => {
        update();
        if (wc === current() && !loadError) scheduleProbe(900);
      });
      wc.on('did-navigate', () => {
        if (wc === current()) {
          clearTimers();
          timetableDetected = false;
        }
        update();
      });
      wc.on('did-navigate-in-page', () => {
        update();
        if (wc === current()) scheduleProbe(900);
      });
      wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
        if (!isMainFrame || code === -3) return;
        loadError = `加载失败 (${desc || code})，请检查网址或刷新`;
        update();
      });
      wc.once('destroyed', () => {
        const index = views.indexOf(view);
        if (index === -1 || settled) return;
        views.splice(index, 1);
        if (!views.length || portalWin.isDestroyed()) {
          finish({ ok: false, cancelled: true });
          return;
        }
        portalWin.contentView.removeChildView(view);
        views.at(-1).setVisible(true);
        layoutView();
        pushState();
      });
      return wc;
    };

    const onToolbarAction = async (event, action) => {
      if (portalWin.isDestroyed() || event.sender !== portalWin.webContents) return;
      const wc = current();
      if (!wc || wc.isDestroyed() || extracting || clearing) return;

      if (action.type === 'back') {
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        else if (views.length > 1) wc.close();
      } else if (action.type === 'forward') {
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      } else if (action.type === 'reload') {
        wc.reload();
      } else if (action.type === 'go') {
        const nextUrl = normalizePortalUrl(action.url);
        if (nextUrl) wc.loadURL(nextUrl).catch(() => {});
        else pushState({ statusText: '请输入有效的教务网址' });
      } else if (action.type === 'clear-session') {
        clearTimers();
        timetableDetected = false;
        clearing = true;
        pushState();
        closeViews();
        try {
          await portalSession.clearStorageData();
          await portalSession.clearAuthCache();
          await portalSession.clearCache();
        } catch {
          finish({ ok: false, error: '清除登录态失败，请重新打开教务页面后重试' });
          return;
        }
        clearing = false;
        if (!settled) openView().loadURL(startUrl).catch(() => {});
      } else if (action.type === 'toggle-auto') {
        if (autoExtractPending) {
          clearTimers();
          autoExtractEnabled = false;
          pushState({ statusText: '已暂停自动提取，确认学期后点击右侧按钮提取' });
        } else {
          autoExtractEnabled = !autoExtractEnabled;
          if (autoExtractEnabled && timetableDetected) {
            startAutoExtractCountdown();
          } else {
            pushState();
            if (autoExtractEnabled) scheduleProbe(400);
          }
        }
      } else if (action.type === 'cancel') {
        finish({ ok: false, cancelled: true, ...(sawAppOnly ? { appOnlyBlocked: true } : {}) });
      } else if (action.type === 'extract') {
        await runExtraction(false);
      }
    };

    ipcMain.on('portal:toolbar-action', onToolbarAction);

    portalWin.once('closed', () =>
      finish({ ok: false, cancelled: true, ...(sawAppOnly ? { appOnlyBlocked: true } : {}) }),
    );
    portalWin.loadFile(path.join(__dirname, 'portal-shell.html')).then(() => {
      if (!settled) openView().loadURL(startUrl).catch(() => {});
    }).catch(() => finish({ ok: false, error: '无法加载教务浏览器' }));
  });
}

function getWebRoot() {
  const packagedWeb = path.join(__dirname, 'web');
  if (fs.existsSync(path.join(packagedWeb, 'index.html'))) {
    return packagedWeb;
  }
  return path.resolve(__dirname, '..', 'dist');
}

function registerAppProtocol() {
  const webRoot = path.resolve(getWebRoot());
  const rootPrefix = webRoot.endsWith(path.sep) ? webRoot : webRoot + path.sep;
  const fallbackIndex = path.join(webRoot, 'index.html');

  protocol.handle(APP_SCHEME, (request) => {
    const reqUrl = new URL(request.url);
    let relPath = '/';
    try {
      relPath = decodeURIComponent(reqUrl.pathname || '/');
    } catch {
      return net.fetch(pathToFileURL(fallbackIndex).toString());
    }
    if (relPath === '/' || relPath === '') {
      relPath = '/index.html';
    }
    const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
    let filePath = path.resolve(webRoot, safeRel);

    if (!filePath.startsWith(rootPrefix) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = fallbackIndex;
    }

    return net.fetch(pathToFileURL(filePath).toString());
  });
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  const defaults = { width: 1280, height: 820, isMaximized: false, theme: 'light' };
  try {
    const filePath = getWindowStatePath();
    if (!fs.existsSync(filePath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const width = Number.isFinite(raw.width) ? Math.max(900, Math.min(3840, Math.round(raw.width))) : defaults.width;
    const height = Number.isFinite(raw.height) ? Math.max(620, Math.min(2160, Math.round(raw.height))) : defaults.height;
    const theme = raw.theme === 'dark' ? 'dark' : 'light';
    const isMaximized = Boolean(raw.isMaximized);

    let x;
    let y;
    if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const rx = Math.round(raw.x);
      const ry = Math.round(raw.y);
      const visibleOnAnyDisplay = screen.getAllDisplays().some((d) => {
        const wa = d.workArea;
        return rx + width > wa.x + 80 && rx < wa.x + wa.width - 80 && ry + 40 > wa.y && ry < wa.y + wa.height - 80;
      });
      if (visibleOnAnyDisplay) {
        x = rx;
        y = ry;
      }
    }
    return { width, height, x, y, isMaximized, theme };
  } catch {
    return defaults;
  }
}

let savedWindowState = null;

function persistWindowState(win, themeOverride) {
  try {
    const prev = savedWindowState || loadWindowState();
    const next = {
      ...prev,
      ...(themeOverride ? { theme: themeOverride } : {}),
    };
    if (win && !win.isDestroyed()) {
      const maximized = win.isMaximized();
      next.isMaximized = maximized;
      if (!maximized && !win.isMinimized()) {
        const b = win.getBounds();
        next.x = b.x;
        next.y = b.y;
        next.width = b.width;
        next.height = b.height;
      }
    }
    savedWindowState = next;
    fs.writeFileSync(getWindowStatePath(), JSON.stringify(next), 'utf8');
  } catch {
    // Ignore disk write errors
  }
}

function createWindow() {
  const iconPath = path.join(__dirname, 'build', 'icon.ico');
  const ws = loadWindowState();
  savedWindowState = ws;
  const win = new BrowserWindow({
    width: ws.width,
    height: ws.height,
    ...(typeof ws.x === 'number' && typeof ws.y === 'number' ? { x: ws.x, y: ws.y } : {}),
    minWidth: 900,
    minHeight: 620,
    title: '日程清单 · Tasks',
    backgroundColor: ws.theme === 'dark' ? '#131314' : '#F8FAFD',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  let saveTimer = null;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => persistWindowState(win), 350);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('maximize', scheduleSave);
  win.on('unmaximize', scheduleSave);
  win.on('close', () => {
    clearTimeout(saveTimer);
    persistWindowState(win);
  });

  Menu.setApplicationMenu(null);
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  win.webContents.on('did-finish-load', () => {
    win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${APP_SCHEME}://${APP_HOST}`)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url).catch(() => {});
      }
    }
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if ((input.control || input.meta) && input.key.toLowerCase() === 'r' && !input.shift) {
      event.preventDefault();
      win.webContents.reload();
    } else if (input.key === 'F12' || ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i')) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    }
  });

  // A reload discards the renderer's pending IPC promise. Close its orphaned
  // login window so the next extraction request gets its own result.
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) schoolReader?.close();
    if (isMainFrame && !isSameDocument && activePortalWindow && !activePortalWindow.isDestroyed()) {
      activePortalWindow.close();
    }
  });

  win.once('ready-to-show', () => {
    if (ws.isMaximized) win.maximize();
    win.show();
  });

  win.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`);
  mainWindow = win;
}

app.setAppUserModelId('com.longer.tasks.desktop');

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const isMainApp = Boolean(mainWindow && !mainWindow.isDestroyed() && webContents === mainWindow.webContents);
    if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') {
      callback(true);
    } else if (permission === 'notifications' && isMainApp) {
      callback(true);
    } else if (
      permission === 'media' &&
      isMainApp &&
      (!details?.mediaTypes ||
        (details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === 'video')))
    ) {
      callback(true);
    } else {
      callback(false);
    }
  });

  registerAppProtocol();
  createWindow();

  const isAppFrame = event => mainWindow && !mainWindow.isDestroyed() && event.senderFrame &&
    event.sender === mainWindow.webContents && event.senderFrame === event.sender.mainFrame &&
    event.senderFrame.url.startsWith(`${APP_SCHEME}://${APP_HOST}/`);

  ipcMain.on('app:set-icon', (event, iconId) => {
    if (!isAppFrame(event)) return;
    const allowed = ['porcelain', 'sapphire', 'midnight', 'acrylic'];
    const safeId = allowed.includes(iconId) ? iconId : 'porcelain';
    const pngPath = path.join(__dirname, 'build', 'icons', `${safeId}.png`);
    if (fs.existsSync(pngPath)) {
      const img = nativeImage.createFromPath(pngPath);
      if (!img.isEmpty()) {
        mainWindow.setIcon(img);
      }
    }
  });

  ipcMain.on('app:set-theme', (event, rawTheme) => {
    if (!isAppFrame(event)) return;
    const mode = rawTheme === 'dark' ? 'dark' : 'light';
    mainWindow.setBackgroundColor(mode === 'dark' ? '#131314' : '#F8FAFD');
    persistWindowState(mainWindow, mode);
  });

  ipcMain.handle('school:read', (event, request) => {
    if (!isAppFrame(event) || !request) return null;
    if (!schoolReader) {
      const hosts = fs.readFileSync(path.join(getWebRoot(), 'school-hosts.txt'), 'utf8');
      schoolReader = createSchoolReader(new Set(hosts.trim().split(/\r?\n/)));
    }
    return schoolReader.read(request);
  });
  ipcMain.on('school:cancel', (event, request) => {
    if (isAppFrame(event)) schoolReader?.cancel(request?.id);
  });
  ipcMain.handle('portal:open-and-extract', (event, rawUrl, options) => {
    if (!isAppFrame(event)) {
      return { ok: false, error: '请从日程清单中打开教务页面' };
    }
    return openCampusPortalAndExtract(rawUrl, options);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
