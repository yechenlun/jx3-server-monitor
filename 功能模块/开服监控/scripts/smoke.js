'use strict';
// Electron 冒烟测试：真实启动应用，通过调试协议检查界面是否正常渲染。
// 用法：node scripts/smoke.js
//
// 说明：使用 JX3_MONITOR_SMOKE_BYPASS=1 绕过单实例锁，避免与正在运行的程序冲突。

const { spawn } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DEBUG_PORT = 9333;
// 冒烟测试使用独立的用户数据目录：
// 否则会与用户正在运行的实例争抢 Electron 的磁盘缓存目录，导致
// "Unable to move the cache: 拒绝访问 (0x5)" 之类的假失败。
const USER_DATA_DIR = path.join(ROOT, '.smoke-data');
const electronPath = require('electron');

const checks = [];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function record(name, ok, detail) {
  checks.push({ name, ok, detail: detail == null ? '' : String(detail) });
}

/** 等待调试端口出现目标页面 */
async function waitForPage(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '尚未就绪';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const list = await response.json();
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
      lastError = `已连上调试端口，但暂无页面（当前 ${list.length} 项）`;
    } catch (err) {
      lastError = err.message;
    }
    await delay(400);
  }
  throw new Error(`等待页面超时：${lastError}`);
}

/** 通过 CDP 在页面里求值 */
function evaluate(webSocketUrl, expression, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketUrl);
    const timer = setTimeout(() => {
      try { socket.close(); } catch (err) { /* 忽略 */ }
      reject(new Error('CDP 求值超时'));
    }, timeoutMs);

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true },
      }));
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
      if (message.result && message.result.exceptionDetails) {
        reject(new Error(message.result.exceptionDetails.text || '页面求值异常'));
        return;
      }
      resolve(message.result && message.result.result ? message.result.result.value : undefined);
    });

    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP 连接失败'));
    });
  });
}

const PROBE_EXPRESSION = `(() => {
  const q = (id) => document.getElementById(id);
  return {
    title: document.title,
    statusText: q('statusText') ? q('statusText').textContent : null,
    statusFilled: !!(q('statusText') && q('statusText').textContent.trim()),
    tabs: document.querySelectorAll('.tab').length,
    views: document.querySelectorAll('.view').length,
    checkboxes: ['ntSound', 'ntVoice', 'ntCornerPopup', 'ntTopmost', 'ntLaunchGame'].map((id) => !!q(id)),
    channelHint: q('channelHint') ? q('channelHint').textContent : null,
    serverOptionCount: q('selServer') ? q('selServer').options.length : 0,
    regionOptionCount: q('selRegion') ? q('selRegion').options.length : 0,
    voiceSelectDisabled: q('selVoice') ? q('selVoice').disabled : null,
    logCount: q('logList') ? q('logList').childElementCount : 0,
    apiReady: typeof window.monitorApi === 'object' && window.monitorApi !== null,
  };
})()`;

async function main() {
  let child = null;
  try {
    child = spawn(electronPath, [
      '.',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${USER_DATA_DIR}`,
    ], {
      cwd: ROOT,
      env: { ...process.env, JX3_MONITOR_SMOKE_BYPASS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrText = '';
    child.stderr.on('data', (chunk) => { stderrText += chunk.toString(); });

    const page = await waitForPage();
    record('调试端口出现页面', true, page.title);

    // 等页面脚本完成初始化
    await delay(1500);

    const data = await evaluate(page.webSocketDebuggerUrl, PROBE_EXPRESSION);

    record('页面标题正确', data.title === '剑网三 开服监控', data.title);
    record('preload 已就绪（monitorApi 可用）', data.apiReady === true);
    record('状态文字已填充', data.statusFilled === true, data.statusText);
    record('状态文字不是初始化失败', !String(data.statusText || '').startsWith('初始化失败'), data.statusText);
    record('存在三个视图页签', data.tabs === 3, `实际 ${data.tabs}`);
    record('存在三个视图容器', data.views === 3, `实际 ${data.views}`);
    record('四个提醒方式复选框齐全', data.checkboxes.slice(0, 4).every(Boolean) === true, JSON.stringify(data.checkboxes));
    record('提醒方式提示文字已生成', !!data.channelHint, data.channelHint);
    record('大区下拉已填充', data.regionOptionCount > 0, `${data.regionOptionCount} 项`);
    record('区服下拉已填充', data.serverOptionCount > 0, `${data.serverOptionCount} 项`);
    record('日志区已渲染', typeof data.logCount === 'number', `${data.logCount} 条`);

    // Electron 在开启调试端口后会往 stderr 打印 "DevTools listening on ..."，
    // 这是正常输出而非错误，需要排除后再判断。
    const stderrLines = stderrText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('DevTools listening'));
    if (stderrLines.length > 0) {
      record('主进程无异常输出', false, stderrLines.join(' | ').slice(0, 400));
    } else {
      record('主进程无异常输出', true);
    }
  } catch (err) {
    record('冒烟测试执行', false, err.message);
  } finally {
    if (child && !child.killed) {
      try { child.kill(); } catch (err) { /* 忽略 */ }
    }
  }

  process.stdout.write('\n========== Electron 冒烟测试结果 ==========\n');
  let failed = 0;
  for (const item of checks) {
    if (!item.ok) failed += 1;
    process.stdout.write(`${item.ok ? '[通过]' : '[失败]'} ${item.name}${item.detail ? ` —— ${item.detail}` : ''}\n`);
  }
  process.stdout.write(`\n共 ${checks.length} 项，失败 ${failed} 项\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
