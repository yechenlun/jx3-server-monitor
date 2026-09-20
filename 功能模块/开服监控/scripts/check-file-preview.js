'use strict';
// 检查能否用 file:// 直接打开界面（即用户双击 HTML 文件的场景）。
// 用 Electron（同为 Chromium 内核）加载并读取渲染结果，用来判断
// 严格 CSP 与相对路径脚本在 file:// 下是否仍然可用。
//
// 用法：node_modules\electron\dist\electron.exe scripts\check-file-preview.js

const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const PAGE = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
const messages = [];

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 960,
    height: 720,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });

  win.webContents.on('console-message', (event, level, message, line, sourceId) => {
    const text = event && event.message ? event.message : message;
    const source = (event && event.sourceId) || sourceId || '';
    messages.push(`${text}${source ? `  ← ${source}:${(event && event.lineNumber) || line || 0}` : ''}`);
  });

  try {
    await win.loadFile(PAGE);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: `加载失败：${err.message}`, messages }, null, 2)}\n`);
    app.quit();
    return;
  }

  // 给脚本一点执行时间
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const result = await win.webContents.executeJavaScript(`(() => {
    const q = (id) => document.getElementById(id);
    const status = q('statusText');
    return {
      hasMonitorApi: typeof window.monitorApi !== 'undefined',
      statusText: status ? status.textContent : null,
      statusFontSize: status ? getComputedStyle(status).fontSize : null,
      previewBanner: document.querySelector('.preview-bar') ? '已显示' : '未显示',
      serverOptions: q('selServer') ? q('selServer').options.length : 0,
      channelHint: q('channelHint') ? q('channelHint').textContent : null,
      logItems: q('logList') ? q('logList').childElementCount : 0,
    };
  })()`);

  process.stdout.write(`${JSON.stringify({ ok: true, page: PAGE, result, messages }, null, 2)}\n`);
  app.quit();
});
