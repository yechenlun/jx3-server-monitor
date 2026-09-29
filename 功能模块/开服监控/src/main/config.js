'use strict';
// 配置读写：内置默认值、深合并、字段迁移。
// 兼容原则（全局规则 §6.3）：用户已保存的配置优先；升级只补新增字段的默认值，绝不覆盖用户设置。

const fs = require('node:fs');
const path = require('node:path');

// 程序根目录（本文件位于 src/main/，上溯两级）
const APP_ROOT = path.resolve(__dirname, '..', '..');
const CONFIG_DIR = path.join(APP_ROOT, 'config');
const LOG_DIR = path.join(APP_ROOT, '日志');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'monitor.json');
const SERVERS_FILE = path.join(CONFIG_DIR, 'servers.json');

// 默认设置（与设计文档 §4.8 一致）
const DEFAULT_SETTINGS = {
  version: 1,
  settings: {
    probeTimeoutMs: 2500,
    dataWaitMs: 1200,
    intervalIdleMs: 10000,
    intervalMaintenanceMs: 3000,
    intervalOnlineMs: 30000,
    intervalNetErrorMs: 15000,
    stopOnOnline: true,        // 判定为「已开服」后是否停止该目标的监控
    skin: 'dark',              // 皮肤：dark（启动器深色）| light（浅色）| system（跟随系统）
    onlineStreak: 2,
    offlineStreak: 3,
    maxConcurrent: 4,
    probeGapMs: 150,
    strictPacketCheck: false,
    protocolDriftAlert: true,
    baseline: {
      enabled: true,
      host: '223.5.5.5',
      port: 443,
      cacheMs: 10000,
    },
    // 各提醒方式独立开关：勾选才执行（设计文档 §4.6.1）
    notify: {
      sound: true,
      voice: true,
      cornerPopup: true,
      cornerPopupDurationMs: 8000,
      cornerPopupMaxStack: 3,
      cornerPopupMonitor: 'primary',
      topmostPopup: false,
      launchGame: false,
      gamePath: '',
    },
    voice: {
      engine: 'auto',
      language: 'zh-CN',
      voiceName: '',
      // 播报文本：默认「区服名 + 已开服」；可用 {server} 与 {ping} 占位符自行调整
      template: '{server} 已开服',
      rate: 0,
      volume: 100,
    },
    maintenance: {
      enabled: true,
      days: [4],
      start: '04:00',
      end: '16:00',
      // 时间字段统一「内部毫秒存储、界面秒展示」，避免各字段单位不一致
      abnormalOfflineMs: 30 * 60 * 1000,
    },
    repeatAlertMs: 0,
    autoStart: false,
    // 标题栏窗口按钮的行为，可在「设置 → 通用」里切换
    minimizeAction: 'tray',    // 「—」：tray 最小化到托盘 | taskbar 最小化到任务栏
    closeAction: 'quit',       // 「✕」：quit 直接退出程序 | tray 最小化到托盘
    alwaysOnTop: false,        // 窗口置顶（标题栏「置顶」开关）
    // 历史字段：仅为兼容既有配置文件保留，程序已不再读取
    closeToTray: true,
  },
  targets: [],
};

// 内置区服库（来源：布丁按键 2.02 内置表 + 2026-09-18 本机实测校验）
const DEFAULT_SERVERS = [
  { id: 'wj-meijianxue', region: '无界区', name: '眉间雪', host: '109.244.61.234', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 79 },
  { id: 'wj-shanhaixf', region: '无界区', name: '山海相逢', host: '109.244.61.231', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 49 },
  { id: 'dx-longzhenghd', region: '电信区', name: '龙争虎斗', host: '109.244.61.69', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 48 },
  { id: 'dx-jiandanqx', region: '电信区', name: '剑胆琴心', host: '109.244.61.42', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 48 },
  { id: 'dx-juedaitj', region: '电信区', name: '绝代天骄', host: '109.244.61.178', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 46 },
  { id: 'dx-douzhuaxy', region: '电信区', name: '斗转星移', host: '109.244.61.133', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 52 },
  { id: 'dx-qiankunyz', region: '电信区', name: '乾坤一掷', host: '109.244.61.154', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 50 },
  { id: 'dx-youyuelun', region: '电信区', name: '幽月轮', host: '109.244.61.117', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 50 },
  { id: 'dx-mengjiangn', region: '电信区', name: '梦江南', host: '109.244.61.59', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 44 },
  { id: 'dx-changancheng', region: '电信区', name: '长安城', host: '109.244.61.52', port: 3724, enabled: false, checkResult: 'timeout', latencyMs: null, remark: '实测 2501 毫秒超时，疑似已合并' },
  { id: 'dx-weiwozun', region: '电信区', name: '唯我独尊', host: '109.244.61.89', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 55 },
  { id: 'dx-dielianhua', region: '电信区', name: '蝶恋花', host: '109.244.61.112', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 57 },
  { id: 'sx-tianeping', region: '双线区', name: '天鹅坪', host: '109.244.62.129', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 53 },
  { id: 'sx-pozhenzi', region: '双线区', name: '破阵子', host: '109.244.62.128', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 43 },
  { id: 'sx-feilongzt', region: '双线区', name: '飞龙在天', host: '109.244.62.130', port: 3724, enabled: true, checkResult: 'ok', latencyMs: 49 },
];

// 默认监控目标：蝶恋花（依据：实测本机 JX3ClientX64 连接的就是 109.244.61.112）
function defaultTargets() {
  const seed = DEFAULT_SERVERS.find((item) => item.id === 'dx-dielianhua') || DEFAULT_SERVERS[0];
  return [{
    id: seed.id,
    region: seed.region,
    name: seed.name,
    host: seed.host,
    port: seed.port,
    monitoring: true,
  }];
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 用默认值补齐用户配置：只补缺失字段，已有值（含数组）一律保留。
 * @param {*} userValue 用户已保存的值
 * @param {*} defaultValue 内置默认值
 */
function deepMergeDefaults(userValue, defaultValue) {
  if (userValue === undefined || userValue === null) {
    return clone(defaultValue);
  }
  if (isPlainObject(defaultValue) && isPlainObject(userValue)) {
    const merged = {};
    for (const key of Object.keys(defaultValue)) {
      merged[key] = deepMergeDefaults(userValue[key], defaultValue[key]);
    }
    // 保留用户额外添加的字段
    for (const key of Object.keys(userValue)) {
      if (!(key in merged)) merged[key] = userValue[key];
    }
    return merged;
  }
  return userValue;
}

function clone(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function ensureDirs() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return null;
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch (err) {
    // 配置损坏：备份后用默认值重建，避免程序起不来
    try {
      const backup = `${file}.bak`;
      fs.renameSync(file, backup);
      process.stderr.write(`[配置] ${path.basename(file)} 解析失败，已备份为 ${path.basename(backup)}：${err.message}\n`);
    } catch (renameErr) {
      process.stderr.write(`[配置] ${path.basename(file)} 解析失败且备份失败：${renameErr.message}\n`);
    }
    return null;
  }
}

function writeJson(file, data) {
  ensureDirs();
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

// 历史默认值清单：仅当用户配置里仍是这些旧默认值时，才跟随新默认值升级；
// 用户自己改过的文案一律不动（全局规则 §6.3：用户已保存的配置优先）。
const LEGACY_VOICE_TEMPLATES = [
  '{server} 已开服，登录网关延时 {ping} 毫秒',
  '已开服',
];

/** 默认值升级迁移：返回是否发生了改动（用于决定是否落盘） */
function migrateSettings(merged, raw) {
  let changed = false;
  const rawSettings = (raw && raw.settings) || {};

  // 1) 播报文本默认值升级：旧默认值 → 新默认值（用户自定义过的文案不动）
  //    必须用带守卫的 rawSettings：首次运行（还没有配置文件）时 raw 为 null
  const rawTemplate = rawSettings.voice ? rawSettings.voice.template : undefined;
  if (LEGACY_VOICE_TEMPLATES.includes(rawTemplate)) {
    merged.settings.voice.template = DEFAULT_SETTINGS.settings.voice.template;
    changed = true;
  }

  // 2) 时间字段统一为毫秒：旧配置里这两个字段是「分钟」，换算后删除旧字段
  if (typeof rawSettings.repeatAlertMinutes === 'number' && rawSettings.repeatAlertMs === undefined) {
    merged.settings.repeatAlertMs = rawSettings.repeatAlertMinutes * 60 * 1000;
    changed = true;
  }
  delete merged.settings.repeatAlertMinutes;

  const rawMaint = rawSettings.maintenance || {};
  if (typeof rawMaint.abnormalOfflineMinutes === 'number' && rawMaint.abnormalOfflineMs === undefined) {
    merged.settings.maintenance.abnormalOfflineMs = rawMaint.abnormalOfflineMinutes * 60 * 1000;
    changed = true;
  }
  if (merged.settings.maintenance) delete merged.settings.maintenance.abnormalOfflineMinutes;

  return changed;
}

/** 读取设置（自动补齐默认值并落盘） */
function loadSettings() {
  ensureDirs();
  const raw = readJson(SETTINGS_FILE, null);
  const merged = deepMergeDefaults(raw || {}, DEFAULT_SETTINGS);
  if (!Array.isArray(merged.targets) || merged.targets.length === 0) {
    merged.targets = defaultTargets();
  }
  const migrated = migrateSettings(merged, raw);
  if (!raw || migrated) writeJson(SETTINGS_FILE, merged);
  return merged;
}

/**
 * 把「设置项」恢复为出厂默认值。
 * 只重置 settings 段；监控目标（targets）与区服名单（servers.json）保持不动——
 * 用户点的是"恢复默认设置"，不该顺带清掉他挑好的区服。
 * @returns {object} 重置后的完整配置
 */
function resetSettings() {
  const current = loadSettings();
  const next = {
    ...current,
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS.settings)),
  };
  writeJson(SETTINGS_FILE, next);
  return next;
}

function saveSettings(settings) {
  writeJson(SETTINGS_FILE, settings);
  return settings;
}

/** 读取区服库（首次运行时用内置表生成） */
function loadServers() {
  ensureDirs();
  const raw = readJson(SERVERS_FILE, null);
  const list = raw && Array.isArray(raw.servers) ? raw.servers : null;
  if (list && list.length > 0) return list;
  const seeded = clone(DEFAULT_SERVERS);
  writeJson(SERVERS_FILE, {
    version: 1,
    updatedAt: new Date().toISOString().slice(0, 10),
    source: '内置区服库（布丁按键 2.02 内置表 + 2026-09-18 实测校验）',
    servers: seeded,
  });
  return seeded;
}

function saveServers(servers) {
  writeJson(SERVERS_FILE, {
    version: 1,
    updatedAt: new Date().toISOString().slice(0, 10),
    source: '用户维护',
    servers,
  });
  return servers;
}

module.exports = {
  APP_ROOT,
  CONFIG_DIR,
  LOG_DIR,
  SETTINGS_FILE,
  SERVERS_FILE,
  DEFAULT_SETTINGS,
  DEFAULT_SERVERS,
  defaultTargets,
  deepMergeDefaults,
  migrateSettings,
  ensureDirs,
  loadSettings,
  saveSettings,
  resetSettings,
  loadServers,
  saveServers,
  readJson,
  writeJson,
};
