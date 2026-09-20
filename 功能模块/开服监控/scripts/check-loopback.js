'use strict';
// 最小对照实验：Electron 到底能不能加载本机 http 服务？
// 用同一进程内的最小 http 服务排除"我的预览服务有 bug"这一可能。
//
// 用法：node_modules\electron\dist\electron.exe scripts\check-loopback.js

const http = require('node:http');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!DOCTYPE html><html><head><meta charset="utf-8"><title>最小服务</title></head>'
      + '<body><h1 id="mark">最小服务正常</h1></body></html>');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const win = new BrowserWindow({ show: false, width: 600, height: 400 });
  const consoleLogs = [];
  win.webContents.on('console-message', (event) => {
    const text = String((event && event.message) || '');
    if (text) consoleLogs.push(text);
  });
  const result = { 端口: port };

  // 方式零：加载外部独立进程运行的预览服务（8099）
  try {
    await win.loadURL('http://127.0.0.1:8099/');
    result.加载外部预览服务 = '成功';
    result.外部服务探针 = await win.webContents.executeJavaScript(`(() => ({
      标题: document.title,
      样式表数量: document.styleSheets.length,
      样式链接数: document.querySelectorAll('link[rel="stylesheet"]').length,
      状态字号: getComputedStyle(document.getElementById('statusText')).fontSize,
      状态文本: document.getElementById('statusText').textContent,
      大区下拉项数: document.getElementById('selRegion').options.length,
      区服下拉项数: document.getElementById('selServer').options.length,
      日志条数: document.getElementById('logList').childElementCount,
    }))()`);
    result.外部服务控制台报错 = consoleLogs.slice();
  } catch (err) {
    result.加载外部预览服务 = `失败：${err.message}`;
    result.外部服务控制台报错 = consoleLogs.slice();
  }

  // 方式一：loadURL 到 http
  try {
    await win.loadURL(`http://127.0.0.1:${port}/`);
    result.loadURL到http = '成功';
    result.loadURL读到的内容 = await win.webContents.executeJavaScript('document.body.innerText');
  } catch (err) {
    result.loadURL到http = `失败：${err.message}`;
  }

  // 方式二：loadFile 到一个本地文件
  const fs = require('node:fs');
  const path = require('node:path');
  const tmp = path.join(app.getPath('temp'), 'dsh-loopback-check.html');
  fs.writeFileSync(tmp, '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><h1 id="m">本地文件正常</h1></body></html>', 'utf8');
  try {
    await win.loadFile(tmp);
    result.loadFile本地文件 = '成功';
    result.loadFile读到的内容 = await win.webContents.executeJavaScript('document.body.innerText');
    fs.unlinkSync(tmp);
  } catch (err) {
    result.loadFile本地文件 = `失败：${err.message}`;
  }

  // 方式三：loadURL 到 file://
  try {
    const fileUrl = require('node:url').pathToFileURL(tmp).href;
    fs.writeFileSync(tmp, '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><h1>fileURL 正常</h1></body></html>', 'utf8');
    await win.loadURL(fileUrl);
    result.loadURL到file = '成功';
    fs.unlinkSync(tmp);
  } catch (err) {
    result.loadURL到file = `失败：${err.message}`;
  }

  server.close();
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  app.quit();
});
