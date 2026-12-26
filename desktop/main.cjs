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
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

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

function normalizePortalUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

const FRAME_EXTRACT_SCRIPT = `(() => {
  try {
    const tables = Array.from(document.querySelectorAll('table'));
    const tableHtmlParts = [];
    for (const t of tables) {
      const txt = (t.innerText || t.textContent || '').trim();
      if (txt.length >= 20) {
        tableHtmlParts.push(t.outerHTML);
      }
    }
    const text = (document.body ? (document.body.innerText || '') : '').trim();
    return {
      url: location.href || '',
      title: document.title || '',
      tableCount: tableHtmlParts.length,
      tablesHtml: tableHtmlParts.join('\\n'),
      text: text.slice(0, 60000),
    };
  } catch (e) {
    return { url: '', title: '', tableCount: 0, tablesHtml: '', text: '' };
  }
})()`;

function openCampusPortalAndExtract(rawUrl) {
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
    const contentView = new WebContentsView({
      webPreferences: {
        session: portalSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    portalWin.contentView.addChildView(contentView);

    const layoutView = () => {
      if (portalWin.isDestroyed()) return;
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
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      ipcMain.removeListener('portal:toolbar-action', onToolbarAction);
      activePortalWindow = null;
      if (!portalWin.isDestroyed()) {
        portalWin.close();
      }
      resolve(payload);
    };

    const pushState = (extra = {}) => {
      if (portalWin.isDestroyed()) return;
      const wc = contentView.webContents;
      if (wc.isDestroyed()) return;
      const nav = wc.navigationHistory;
      portalWin.webContents.send('portal:state', {
        url: wc.getURL() || startUrl,
        title: wc.getTitle() || '',
        loading: wc.isLoading(),
        canGoBack: nav ? nav.canGoBack() : false,
        canGoForward: nav ? nav.canGoForward() : false,
        extracting,
        ...extra,
      });
    };

    // Keep SSO redirects & target="_blank" campus links inside the same portal view
    contentView.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        contentView.webContents.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });

    contentView.webContents.on('did-start-loading', () => pushState({ statusText: '页面加载中...' }));
    contentView.webContents.on('did-stop-loading', () => pushState());
    contentView.webContents.on('did-navigate', () => pushState());
    contentView.webContents.on('did-navigate-in-page', () => pushState());
    contentView.webContents.on('page-title-updated', () => pushState());
    contentView.webContents.on('did-fail-load', (_e, code, desc, validatedUrl, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        pushState({ statusText: `加载失败 (${desc || code})：${validatedUrl || ''}` });
      }
    });

    const onToolbarAction = async (event, action) => {
      if (portalWin.isDestroyed() || event.sender !== portalWin.webContents) return;
      const wc = contentView.webContents;
      if (wc.isDestroyed()) return;

      if (action.type === 'back') {
        if (wc.navigationHistory?.canGoBack()) wc.navigationHistory.goBack();
      } else if (action.type === 'forward') {
        if (wc.navigationHistory?.canGoForward()) wc.navigationHistory.goForward();
      } else if (action.type === 'reload') {
        wc.reload();
      } else if (action.type === 'go') {
        const nextUrl = normalizePortalUrl(action.url);
        if (nextUrl) wc.loadURL(nextUrl).catch(() => {});
      } else if (action.type === 'clear-session') {
        try {
          await portalSession.clearStorageData();
          await portalSession.clearCache();
          pushState({ statusText: '已清除登录态，正在重新加载...' });
          wc.loadURL(startUrl).catch(() => {});
        } catch {
          pushState({ statusText: '清除缓存失败' });
        }
      } else if (action.type === 'cancel') {
        finish({ ok: false, cancelled: true });
      } else if (action.type === 'extract') {
        if (extracting) return;
        extracting = true;
        pushState();
        try {
          const frames = wc.mainFrame?.framesInSubtree || [];
          const htmlParts = [];
          const textParts = [];
          let totalTables = 0;

          for (const frame of frames) {
            try {
              const res = await frame.executeJavaScript(FRAME_EXTRACT_SCRIPT, true);
              if (res && typeof res === 'object') {
                if (res.tablesHtml) {
                  htmlParts.push(res.tablesHtml);
                  totalTables += Number(res.tableCount) || 0;
                }
                if (res.text) {
                  textParts.push(res.text);
                }
              }
            } catch {
              // ignore restricted/destroyed subframe
            }
          }

          let imageDataUrl = '';
          try {
            const captured = await wc.capturePage();
            const size = captured.getSize();
            const resized =
              size.width > 1440 ? captured.resize({ width: 1440, quality: 'good' }) : captured;
            imageDataUrl = `data:image/jpeg;base64,${resized.toJPEG(86).toString('base64')}`;
          } catch {
            // screenshot is optional fallback
          }

          const combinedHtml =
            htmlParts.length > 0
              ? `<!doctype html><html><head><meta charset="utf-8"></head><body>${htmlParts.join('\n')}</body></html>`
              : '';
          const combinedText = textParts.join('\n\n').slice(0, 60000);

          finish({
            ok: true,
            url: wc.getURL() || startUrl,
            title: wc.getTitle() || '',
            html: combinedHtml,
            text: combinedText,
            imageDataUrl: imageDataUrl || undefined,
            frameCount: frames.length,
            tableCount: totalTables,
          });
        } catch (err) {
          extracting = false;
          pushState({
            statusText: `提取失败：${err instanceof Error ? err.message : '请刷新重试'}`,
          });
        }
      }
    };

    ipcMain.on('portal:toolbar-action', onToolbarAction);

    portalWin.on('closed', () => {
      if (!settled) {
        settled = true;
        ipcMain.removeListener('portal:toolbar-action', onToolbarAction);
        activePortalWindow = null;
        resolve({ ok: false, cancelled: true });
      }
    });

    portalWin.webContents.once('did-finish-load', () => {
      layoutView();
      pushState({ url: startUrl, statusText: '正在打开教务系统...' });
      contentView.webContents.loadURL(startUrl).catch(() => {});
    });

    portalWin.loadFile(path.join(__dirname, 'portal-shell.html'));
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
  const webRoot = getWebRoot();
  protocol.handle(APP_SCHEME, (request) => {
    const reqUrl = new URL(request.url);
    let relPath = decodeURIComponent(reqUrl.pathname || '/');
    if (relPath === '/' || relPath === '') {
      relPath = '/index.html';
    }
    const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
    let filePath = path.join(webRoot, safeRel);

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(webRoot, 'index.html');
    }

    return net.fetch(pathToFileURL(filePath).toString());
  });
}

function createWindow() {
  const iconPath = path.join(__dirname, 'build', 'icon.ico');
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: '日程清单 · Tasks',
    backgroundColor: '#F8FAFD',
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

  Menu.setApplicationMenu(null);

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

  win.once('ready-to-show', () => {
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
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') {
      callback(true);
    } else {
      callback(false);
    }
  });

  registerAppProtocol();
  createWindow();

  ipcMain.on('app:set-icon', (_event, iconId) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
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

  ipcMain.handle('portal:open-and-extract', (_event, rawUrl) => openCampusPortalAndExtract(rawUrl));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
