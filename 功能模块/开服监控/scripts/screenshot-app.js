'use strict';
// 截图真实运行的应用窗口（含自绘标题栏与 14px 圆角）。
// 浏览器预览看不到窗口圆角，必须用真实窗口截图。
// 用法：node scripts/screenshot-app.js

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, '资料', '预览截图');
const DEBUG_PORT = 9344;
const USER_DATA_DIR = path.join(ROOT, '.smoke-data');
const electronPath = require('electron');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPage(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '尚未就绪';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const list = await response.json();
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
      lastError = `暂无页面（${list.length} 项）`;
    } catch (err) {
      lastError = err.message;
    }
    await delay(400);
  }
  throw new Error(`等待页面超时：${lastError}`);
}

function cdp(webSocketUrl, method, params = {}, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketUrl);
    const timer = setTimeout(() => {
      try { socket.close(); } catch (err) { /* 忽略 */ }
      reject(new Error('CDP 调用超时'));
    }, timeoutMs);

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ id: 1, method, params }));
    });
    socket.addEventListener('message', (event) => {
      let message = null;
      try {
        message = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      if (message.id !== 1) return;
      clearTimeout(timer);
      try { socket.close(); } catch (err) { /* 忽略 */ }
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP 连接失败'));
    });
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const child = spawn(electronPath, [
    '.',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${USER_DATA_DIR}`,
  ], {
    cwd: ROOT,
    env: { ...process.env, JX3_MONITOR_SMOKE_BYPASS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const page = await waitForPage();
    await delay(2500);

    const shot = await cdp(page.webSocketDebuggerUrl, 'Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });

    const file = path.join(OUT_DIR, '真实窗口-无边框.png');
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    process.stdout.write(`已保存真实窗口截图：${file}\n`);
  } catch (err) {
    process.stdout.write(`截图失败：${err.message}\n`);
  } finally {
    try { child.kill(); } catch (err) { /* 忽略 */ }
  }

  process.exit(0);
}

main();
