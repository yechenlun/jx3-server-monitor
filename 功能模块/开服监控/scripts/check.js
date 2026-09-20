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

// 版本号一致性：版本号只有一个权威来源（package.json）。
// 真实程序由主进程 app.getVersion() 读取，预览模式无法访问包信息，
// 因此断言预览常量与 package.json 相同，避免两处版本显示漂移。
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const appSource = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'app.js'), 'utf8');
const versionMatch = appSource.match(/const PREVIEW_VERSION = '([^']+)'/);
const previewVersion = versionMatch ? versionMatch[1] : null;

if (previewVersion === pkg.version) {
  process.stdout.write(`[通过] 版本号一致：package.json 与预览常量均为 ${pkg.version}\n`);
} else {
  failed += 1;
  process.stdout.write(
    `[失败] 版本号不一致：package.json = ${pkg.version}，app.js 预览常量 = ${previewVersion}\n`
  );
}

process.exit(failed === 0 ? 0 : 1);
