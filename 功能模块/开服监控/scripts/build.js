'use strict';
// 打包正式程序（Windows x64 目录版，免安装）。
// 用法：npm run pack
//
// 产物：D:\DeepSeek Harness\Proj_001_剑网三开服监控\发布\目录版\剑网三开服监控_正式版v1.0\
// 特点：整个目录可直接拷贝运行；配置、日志、用户数据都写在产物目录内（不写 C 盘、不写注册表）。
//
// 刻意不使用 asar：
//   图标与提示音走 nativeImage.createFromPath 与真实文件读取，
//   打成 asar 后原生路径读取行为有差异；目录版保持资源为真实文件更稳，也便于出问题时排查。

const fs = require('node:fs');
const path = require('node:path');
const packager = require('electron-packager');

const ROOT = path.resolve(__dirname, '..');              // 功能模块\开服监控
const PROJECT_ROOT = path.resolve(ROOT, '..', '..');     // 项目根
const OUT_ROOT = path.join(PROJECT_ROOT, '发布', '目录版');
const TMP_OUT = path.join(ROOT, '.build-tmp');
const APP_NAME = '剑网三开服监控';

const pkg = require(path.join(ROOT, 'package.json'));
const VERSION = pkg.version;

// Electron 版本以本机实际安装的为准，显式传给 packager，避免它自行推断出错。
const ELECTRON_VERSION = require(path.join(ROOT, 'node_modules', 'electron', 'package.json')).version;

// 本机没有外网，Electron 二进制必须取自本地缓存：
// 默认的包下载器会去 GitHub 拉 zip，报 read ECONNRESET / ETIMEDOUT。
// 缓存目录结构为 <cacheRoot>\<sha256>\electron-v<版本>-win32-x64.zip，
// 而 packager 的 electronZipDir 需要「zip 直接所在的那个目录」，故这里先把它找出来。
const ELECTRON_CACHE = process.env.ELECTRON_CACHE || 'D:\\DSH\\.electron-cache';

/** 在缓存根目录下找出存放指定版本 zip 的那个子目录 */
function findElectronZipDir(cacheRoot, version, platform, arch) {
  const zipName = `electron-v${version}-${platform}-${arch}.zip`;
  if (!fs.existsSync(cacheRoot)) return null;
  for (const entry of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(cacheRoot, entry.name);
    if (fs.existsSync(path.join(dir, zipName))) return dir;
  }
  return null;
}

const ELECTRON_ZIP_DIR = findElectronZipDir(ELECTRON_CACHE, ELECTRON_VERSION, 'win32', 'x64');
// 1.0.0 → 1.0，用于产物目录名与展示
const SHORT_VERSION = VERSION.split('.').slice(0, 2).join('.');
const FINAL_DIR = path.join(OUT_ROOT, `${APP_NAME}_正式版v${SHORT_VERSION}`);

// 不进包的内容：源码与 assets 之外的一切。
// 特别说明两处：
//   config —— 内含运行期用户数据，绝不能打进包；
//   node_modules —— 本程序运行时只用 Node 内置模块与 Electron 自身 API，
//   没有任何运行时依赖；packager 的 prune 清不干净（会残留它自己的依赖包），故整体排除。
const IGNORE = [
  /^\/\.git($|\/)/,
  /^\/\.gitignore$/,
  /^\/\.smoke-data($|\/)/,
  /^\/\.build-tmp($|\/)/,
  /^\/config($|\/)/,
  /^\/日志($|\/)/,
  /^\/资料($|\/)/,
  /^\/tests($|\/)/,
  /^\/scripts($|\/)/,
  /^\/发布($|\/)/,
  /^\/node_modules($|\/)/,
  /^\/.*\.cmd$/,
  /^\/README\.md$/,
];

// 随产物一起交付的使用说明
const USAGE_TEXT = `${APP_NAME} v${SHORT_VERSION}（正式版）

【启动】
双击本目录下的「${APP_NAME}.exe」即可运行，无需安装。

【数据位置】
本程序是绿色目录版，所有数据都写在自己所在的文件夹里，不写 C 盘、不写注册表：
  config\\monitor.json     用户设置
  config\\servers.json     区服名单
  config\\user-data\\      程序运行缓存
  日志\\                   运行日志（按天保存，保留 30 天）
把整个文件夹拷到别的电脑或别的盘，配置会一起带走。

【请注意】
1. 请放在「可写目录」下使用（例如 D 盘任意位置）。
   不要放在 C:\\Program Files 这类需要管理员权限的目录，否则无法保存配置与日志。
2. 程序常驻系统托盘，点关闭按钮默认只是最小化到托盘；
   要真正退出，请右键托盘图标选择「退出」。
3. 本程序只对区服登录网关做 TCP 连接并接收数据，不发送任何游戏协议数据，
   不读写游戏内存、不注入进程、不加载任何驱动、不保存账号密码。

【判定说明】
- 判定端口：3724（登录/网关端口）。
- 「已开服」需同时满足：TCP 连接成功，且收到 ≥ 4 字节、首 2 字节小端长度在 [8, 4096] 的合法报文。
- 状态翻转有防抖：连续 2 次在线才算开服，连续 3 次离线或无响应才算维护中。
- 默认判定「已开服」后自动停止监控，可在「设置 → 探测节奏」中关闭。
`;

function log(message) {
  process.stdout.write(`${message}\n`);
}

async function main() {
  log(`打包 ${APP_NAME} v${VERSION}（win32-x64 目录版）`);
  log(`Electron ${ELECTRON_VERSION}，二进制取自：${ELECTRON_ZIP_DIR}`);

  if (!ELECTRON_ZIP_DIR) {
    throw new Error(
      `未在 ${ELECTRON_CACHE} 下找到 electron-v${ELECTRON_VERSION}-win32-x64.zip；` +
        '本机无外网、无法在线下载，请先把对应版本的 zip 放入该缓存目录'
    );
  }

  if (pkg.version === '0.0.0') {
    throw new Error('包内版本仍是 0.0.0，正式打包前请先递增 package.json 的 version');
  }

  // 每次打包都从干净的临时目录开始，避免上次残留混入
  fs.rmSync(TMP_OUT, { recursive: true, force: true });
  fs.mkdirSync(TMP_OUT, { recursive: true });

  const builtPaths = await packager({
    dir: ROOT,
    out: TMP_OUT,
    name: APP_NAME,
    platform: 'win32',
    arch: 'x64',
    electronVersion: ELECTRON_VERSION,
    electronZipDir: ELECTRON_ZIP_DIR,
    icon: path.join(ROOT, 'assets', 'app-icon.ico'),
    appVersion: VERSION,
    overwrite: true,
    prune: true,
    asar: false,
    ignore: IGNORE,
    win32metadata: {
      CompanyName: 'DSH',
      FileDescription: APP_NAME,
      ProductName: APP_NAME,
      OriginalFilename: `${APP_NAME}.exe`,
    },
    quiet: true,
  });

  if (!builtPaths || builtPaths.length === 0) {
    throw new Error('打包未产出任何目录');
  }
  const built = builtPaths[0];
  log(`打包完成：${built}`);

  // 移到正式交付路径（同名旧产物先删除，保证是全新一份）
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  fs.rmSync(FINAL_DIR, { recursive: true, force: true });
  fs.renameSync(built, FINAL_DIR);
  fs.rmSync(TMP_OUT, { recursive: true, force: true });

  // 精简语言包：界面全中文，Electron 自带的 100 多种语言包用不到，只留中文与英文（约省 45 MB）
  const localesDir = path.join(FINAL_DIR, 'locales');
  const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);
  let removedLocales = 0;
  if (fs.existsSync(localesDir)) {
    for (const name of fs.readdirSync(localesDir)) {
      if (KEEP_LOCALES.has(name)) continue;
      fs.rmSync(path.join(localesDir, name), { force: true });
      removedLocales += 1;
    }
    log(`已精简语言包：保留 zh-CN / en-US，删除 ${removedLocales} 个`);
  }

  // 附上使用说明
  fs.writeFileSync(path.join(FINAL_DIR, '使用说明.txt'), USAGE_TEXT, 'utf8');

  // 产物自检：exe、图标资源、主进程入口必须存在
  const exeFile = path.join(FINAL_DIR, `${APP_NAME}.exe`);
  const checks = [
    ['主程序 exe', exeFile],
    ['应用资源目录', path.join(FINAL_DIR, 'resources', 'app')],
    ['主进程入口', path.join(FINAL_DIR, 'resources', 'app', 'src', 'main', 'index.js')],
    ['程序图标', path.join(FINAL_DIR, 'resources', 'app', 'assets', 'app-icon.ico')],
    ['提示音', path.join(FINAL_DIR, 'resources', 'app', 'assets', 'alert.wav')],
    ['使用说明', path.join(FINAL_DIR, '使用说明.txt')],
  ];
  let missing = 0;
  for (const [label, file] of checks) {
    const exists = fs.existsSync(file);
    if (!exists) missing += 1;
    log(`  [${exists ? '有' : '缺'}] ${label}：${file}`);
  }

  // 产物中不得出现运行期数据目录
  const forbidden = [
    path.join(FINAL_DIR, 'resources', 'app', 'config'),
    path.join(FINAL_DIR, 'resources', 'app', '.smoke-data'),
    path.join(FINAL_DIR, 'resources', 'app', '资料'),
  ];
  for (const dir of forbidden) {
    if (fs.existsSync(dir)) {
      missing += 1;
      log(`  [不该存在] ${dir}`);
    }
  }

  const sizeMb = Math.round(
    (function walk(dir) {
      let total = 0;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        total += entry.isDirectory() ? walk(full) : fs.statSync(full).size;
      }
      return total;
    })(FINAL_DIR) / 1024 / 1024
  );

  log('');
  log(`产物目录：${FINAL_DIR}`);
  log(`产物体积：约 ${sizeMb} MB`);
  log(missing === 0 ? '产物自检：全部通过' : `产物自检：有 ${missing} 项异常`);

  if (missing > 0) process.exit(1);
}

main().catch((err) => {
  process.stderr.write(`打包失败：${err && err.message ? err.message : err}\n`);
  process.exit(1);
});
