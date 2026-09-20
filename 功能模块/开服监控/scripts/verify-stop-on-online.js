'use strict';
// 端到端验证：「程序启动时服务器已经开着」这一场景下能否正确自动停止。
//
// 这是用户实际使用中最常见的场景——服务器本来就开着，点一下「开始监控」验证。
// 该场景下状态是「检测中 → 已开服」直接跳过去的，不产生 OPENED 事件，
// 因此曾经漏判（探测已停但界面仍显示「监控中」）。
//
// 用法：node scripts/verify-stop-on-online.js

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const DEBUG_PORT = 9355;
const USER_DATA_DIR = path.join(ROOT, '.smoke-data');
const electronPath = require('electron');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPage(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const list = await response.json();
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch (err) {
      // 继续等待
    }
    await delay(400);
  }
  throw new Error('等待页面超时');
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

const READ_STATE = `(() => ({
  开始按钮禁用: document.getElementById('btnStart').disabled,
  状态文字: document.getElementById('statusText').textContent,
  状态副标题: document.getElementById('statusSub').textContent,
  轮询信息: document.getElementById('intervalInfo').textContent,
  连续在线次数: document.getElementById('metricStreak').textContent,
}))()`;

async function readState(webSocketUrl) {
  const result = await cdp(webSocketUrl, 'Runtime.evaluate', {
    expression: READ_STATE,
    returnByValue: true,
  });
  return result.result.value;
}

async function main() {
  const child = spawn(electronPath, [
    '.',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${USER_DATA_DIR}`,
  ], {
    cwd: ROOT,
    env: { ...process.env, JX3_MONITOR_SMOKE_BYPASS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const report = {};
  try {
    const page = await waitForPage();
    await delay(2500);

    report.点击前 = await readState(page.webSocketDebuggerUrl);

    await cdp(page.webSocketDebuggerUrl, 'Runtime.evaluate', {
      expression: "document.getElementById('btnStart').click()",
    });

    // 等待自动停止：最慢需要「连续 2 次在线」，期间最多 30 秒
    let state = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await delay(1500);
      state = await readState(page.webSocketDebuggerUrl);
      if (state.轮询信息.includes('已停止')) break;
    }

    report.点击后 = state;
    report.是否已自动停止 = state.轮询信息.includes('已停止');
    report.是否显示完成提示 = state.状态副标题.includes('监控已完成');
    report.开始按钮已恢复可用 = state.开始按钮禁用 === false;
  } catch (err) {
    report.错误 = err.message;
  } finally {
    try { child.kill(); } catch (err) { /* 忽略 */ }
  }

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(0);
}

main();
