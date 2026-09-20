'use strict';
// 语法检查：对所有 JavaScript 源文件做一次解析校验（等价于 node --check）。
// 用法：node scripts/check.js

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'config', '日志']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (entry.name.endsWith('.js')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

const files = walk(ROOT);
let failed = 0;

for (const file of files) {
  const relative = path.relative(ROOT, file);
  try {
    const source = fs.readFileSync(file, 'utf8');
    // 只解析不执行，因此不需要真实的 window / electron 环境
    new vm.Script(source, { filename: file });
    process.stdout.write(`[通过] ${relative}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`[失败] ${relative}：${err.message}\n`);
  }
}

process.stdout.write(`\n共检查 ${files.length} 个文件，失败 ${failed} 个\n`);
process.exit(failed === 0 ? 0 : 1);
