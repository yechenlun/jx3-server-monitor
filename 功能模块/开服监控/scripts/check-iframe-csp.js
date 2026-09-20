'use strict';
// 诊断：在 sandbox="allow-scripts"（无 allow-same-origin）的 iframe 中，
// 子页面自带的 CSP `script-src 'self'` 是否会阻止它加载同源脚本？
//
// 这决定了界面能否在 DSH 侧边卡片的「HTML 查看器」里正常渲染
// （该查看器的 iframe sandbox 就是 'allow-scripts allow-popups allow-downloads allow-modals'）。
//
// 用法：node_modules\electron\dist\electron.exe scripts\check-iframe-csp.js

const http = require('node:http');
const { app, BrowserWindow } = require('electron');

// 子页面：CSP 与项目 index.html 完全一致
const CHILD_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'">
<title>child</title></head>
<body>
<div id="mark">脚本未执行</div>
<script src="child.js"></script>
</body></html>`;

// 子页面脚本：改动 DOM 并通知父页面
const CHILD_JS = `
document.getElementById('mark').textContent = '脚本已执行';
parent.postMessage({ type: 'child-script-ran' }, '*');
`;

// 父页面：用与 DSH HTML 查看器相同的 sandbox 承载子页面
const PARENT_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>parent</title></head>
<body>
<iframe id="frame" sandbox="allow-scripts allow-popups allow-downloads allow-modals"
        src="/child.html" style="width:900px;height:500px;border:1px solid #999"></iframe>
<script>
  window.__probe = { messages: [] };
  window.addEventListener('message', (event) => { window.__probe.messages.push(event.data); });
</script>
</body></html>`;

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const url = String(request.url || '/').split('?')[0];
      if (url === '/child.html') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(CHILD_HTML);
      } else if (url === '/child.js') {
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        response.end(CHILD_JS);
      } else {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(PARENT_HTML);
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

app.whenReady().then(async () => {
  const { server, port } = await startServer();
  const win = new BrowserWindow({ show: false, width: 960, height: 640 });

  const consoleMessages = [];
  win.webContents.on('console-message', (event) => {
    const text = String((event && event.message) || '');
    if (text) consoleMessages.push(text);
  });

  await win.loadURL(`http://127.0.0.1:${port}/parent.html`);
  await new Promise((resolve) => setTimeout(resolve, 1800));

  const probe = await win.webContents.executeJavaScript('window.__probe');

  process.stdout.write(`${JSON.stringify({
    子页面是否回传消息: probe.messages.some((m) => m && m.type === 'child-script-ran'),
    父页面收到的消息: probe.messages,
    控制台消息: consoleMessages,
  }, null, 2)}\n`);

  server.close();
  app.quit();
});
