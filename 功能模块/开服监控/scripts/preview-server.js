'use strict';
// 极简静态文件服务器：把界面以 HTTP 形式提供给浏览器预览。
// 仅用于本地查看界面与交互，不做任何写操作。
// 用法：node scripts/preview-server.js  （默认端口 8099，可用 PREVIEW_PORT 覆盖）

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PREVIEW_PORT) || 8099;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
};

const server = http.createServer((request, response) => {
  const rawPath = decodeURIComponent(String(request.url || '/').split('?')[0]);
  const relative = rawPath === '/' ? '/src/renderer/index.html' : rawPath;
  const full = path.resolve(ROOT, `.${relative}`);

  // 防目录穿越
  if (!full.startsWith(ROOT)) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('禁止访问该路径');
    return;
  }

  fs.readFile(full, (err, data) => {
    if (err) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(`未找到：${relative}`);
      return;
    }
    response.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(data);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`界面预览服务已启动：http://127.0.0.1:${PORT}/\n`);
  process.stdout.write('（仅用于查看界面；真实探测请用 npm start 启动桌面程序）\n');
});
