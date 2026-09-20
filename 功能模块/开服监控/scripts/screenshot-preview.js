'use strict';
// 截图工具：把预览页面在不同宽度下渲染并截图，用于核对实际视觉效果。
// 用法：node_modules\electron\dist\electron.exe scripts\screenshot-preview.js
// 可选环境变量：PREVIEW_URL（默认 http://127.0.0.1:8099/；也可传本地文件路径）

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, '资料', '预览截图');
const rawTarget = process.env.PREVIEW_URL || 'http://127.0.0.1:8099/';
const TARGET_URL = /^(https?|file):/i.test(rawTarget)
  ? rawTarget
  : require('node:url').pathToFileURL(rawTarget).href;

// 每次运行只截一张：同一进程内多次 loadURL 在本机会出现 ERR_FAILED，故拆开。
// 可用 SHOT_WIDTH / SHOT_HEIGHT / SHOT_NAME 指定，默认与桌面程序窗口一致（620×640）。
const SHOTS = [{
  name: process.env.SHOT_NAME || '程序窗口宽度-620',
  width: Number(process.env.SHOT_WIDTH) || 620,
  height: Number(process.env.SHOT_HEIGHT) || 640,
}];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const PROBE = `(() => {
  const q = (id) => document.getElementById(id);
  const status = q('statusText');
  const metrics = document.querySelector('.metrics');
  return {
    页面标题: document.title,
    背景色: getComputedStyle(document.body).backgroundColor,
    状态字号: status ? getComputedStyle(status).fontSize : null,
    状态文本: status ? status.textContent : null,
    指标区列数: metrics ? getComputedStyle(metrics).gridTemplateColumns : null,
    大区下拉项数: q('selRegion') ? q('selRegion').options.length : 0,
    区服下拉项数: q('selServer') ? q('selServer').options.length : 0,
    预览标记: !!document.querySelector('.preview-tag'),
    出现横向滚动: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`;

// 阻止「所有窗口关闭即退出」：否则截图窗口销毁后进程立刻结束，
// 写文件与输出结果的代码根本不会执行。
app.on('window-all-closed', () => { });

app.whenReady().then(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const results = [];

  for (const shot of SHOTS) {
    const entry = { 尺寸: `${shot.width}x${shot.height}` };
    results.push(entry);
    let win = null;
    try {
      win = new BrowserWindow({
        width: shot.width,
        height: shot.height,
        show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false },
      });

      const errors = [];
      win.webContents.on('console-message', (event) => {
        const text = String((event && event.message) || '');
        if (text) errors.push(text);
      });

      await win.loadURL(TARGET_URL);
      await delay(1500);

      // 可选：截图前切换皮肤（SHOT_SKIN=dark|light|green|gold|rose|black）
      if (process.env.SHOT_SKIN) {
        await win.webContents.executeJavaScript(
          `document.documentElement.dataset.skin = ${JSON.stringify(process.env.SHOT_SKIN)};`,
        );
        await delay(400);
      }

      // 可选：截图前点击某个元素（如 SHOT_CLICK=btnSkin 展开皮肤菜单）
      if (process.env.SHOT_CLICK) {
        await win.webContents.executeJavaScript(
          `document.getElementById(${JSON.stringify(process.env.SHOT_CLICK)}).click();`,
        );
        await delay(400);
      }

      const image = await win.webContents.capturePage();
      entry.截图 = path.join(OUT_DIR, `${shot.name}.png`);
      fs.writeFileSync(entry.截图, image.toPNG());
      entry.探针 = await win.webContents.executeJavaScript(PROBE);
      entry.控制台 = errors;
    } catch (err) {
      entry.错误 = err.message;
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
    }
    await delay(500);
  }

  // 结果同时写文件与标准输出，避免 stdout 在某些情况下丢失
  const text = JSON.stringify(results, null, 2);
  fs.writeFileSync(path.join(OUT_DIR, '探针结果.json'), text, 'utf8');
  process.stdout.write(`${text}\n`);
  setTimeout(() => app.quit(), 300);
});

process.on('unhandledRejection', (reason) => {
  process.stdout.write(`未处理的异步异常：${reason}\n`);
});
