'use strict';
// 界面一致性检查：确认 app.js 里引用的元素 id 都能在 index.html 中找到。
// 这类拼写错误在 Electron 与浏览器预览模式下都会导致功能静默失效。

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'app.js'), 'utf8');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
const usedIds = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]));

const missing = [...usedIds].filter((id) => !htmlIds.has(id)).sort();
const unused = [...htmlIds].filter((id) => !usedIds.has(id)).sort();

process.stdout.write(`index.html 中定义的 id：${htmlIds.size} 个\n`);
process.stdout.write(`app.js 中引用的 id：${usedIds.size} 个\n`);
process.stdout.write(`引用了但不存在的 id：${missing.length ? missing.join('、') : '无'}\n`);
process.stdout.write(`定义了但未被脚本引用的 id：${unused.length ? unused.join('、') : '无'}\n`);

process.exit(missing.length === 0 ? 0 : 1);
