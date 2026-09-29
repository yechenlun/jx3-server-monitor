'use strict';
// 主进程入口：窗口、托盘、单实例、IPC 注册、监控编排、电源事件。

const path = require('node:path');
const fs = require('node:fs');
const {
  app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, dialog, powerMonitor,
} = require('electron');

const config = require('./config');
const { Logger } = require('./logger');
const { probeOnce, checkTcpReachable, ProbeResult, OBSERVED_PACKET_LEN } = require('./probe');
const { ServerStateMachine, ServerState, StateEvent, STATE_TEXT } = require('./state');
const { Scheduler, isMaintenanceNow } = require('./scheduler');
const { CornerPopupManager } = require('./popup');
const voice = require('./voice');
const { Notifier, enabledChannels, renderTemplate } = require('./notify');
const serverlist = require('./serverlist');

const APP_ROOT = config.APP_ROOT;
const ASSETS_DIR = path.join(APP_ROOT, 'assets');
const SOUND_FILE = path.join(ASSETS_DIR, 'alert.wav');

// 把 Electron 的用户数据目录固定到程序目录内。
// 默认会落在 C 盘的 %APPDATA%\<应用名>，违反「所有文件只写 D 盘」的存储规则；
// 必须在 app ready 之前设置才生效。
//
// 例外：命令行已显式指定 --user-data-dir（冒烟测试等需要与运行实例隔离的场景）时
// 不覆盖，否则测试实例会与用户正在运行的实例争抢同一个缓存目录。
const hasExplicitUserDataDir = process.argv.some((arg) => arg.startsWith('--user-data-dir'));
if (!hasExplicitUserDataDir) {
  app.setPath('userData', path.join(APP_ROOT, 'config', 'user-data'));
}

// 托盘图标两态：与任务栏图标使用同一个图形（电源符号），只用颜色区分状态。
// 未监控＝红色，监控中＝绿色；图形由 scripts/gen-icon.js 生成。
const ICON_FILES = {
  stopped: 'tray-stopped.png',
  monitoring: 'tray-monitoring.png',
};

// 窗口与任务栏图标：标题栏、托盘、任务栏三处使用同一枚图标，避免多处图形不一致
const APP_ICON_FILE = path.join(ASSETS_DIR, 'app-icon.png');
const APP_ICON_ICO_FILE = path.join(ASSETS_DIR, 'app-icon.ico');

/** 读取应用图标；文件缺失时退回空图标，不阻断启动 */
function appIcon() {
  for (const file of [APP_ICON_ICO_FILE, APP_ICON_FILE]) {
    if (fs.existsSync(file)) return nativeImage.createFromPath(file);
  }
  return nativeImage.createEmpty();
}

// 运行期状态
const runtime = {
  cfg: null,                  // 完整配置：{ version, settings, targets }
  servers: [],
  machines: new Map(),        // targetId -> ServerStateMachine
  networkOk: true,
  baselineCheckedAt: 0,
  monitoring: false,
  startedAt: 0,
  protocolBaselineLen: null,  // 首次观测到的报文长度
  protocolDriftCount: 0,
  offlineSince: new Map(),    // targetId -> 开始持续离线的时间戳
  abnormalAlerted: new Set(), // 已就「异常离线」告警过的 targetId
  autoStopped: false,         // 是否因「已开服」而自动停止了监控
  quitting: false,
};

let logger = null;
let mainWindow = null;
let tray = null;
let popupManager = null;
let notifier = null;
let scheduler = null;

const smokeBypass = process.env.JX3_MONITOR_SMOKE_BYPASS === '1';
const gotLock = smokeBypass ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// ---------------------------- 工具函数 ----------------------------

function assetPath(name) {
  return path.join(ASSETS_DIR, name);
}

function getSettings() {
  return runtime.cfg ? runtime.cfg.settings : {};
}

function findTarget(targetId) {
  if (!runtime.cfg) return null;
  return runtime.cfg.targets.find((item) => item.id === targetId) || null;
}

function activeTargets() {
  if (!runtime.cfg) return [];
  return runtime.cfg.targets.filter((item) => item.monitoring !== false);
}

function ensureMachine(target) {
  let machine = runtime.machines.get(target.id);
  if (!machine) {
    const settings = getSettings();
    machine = new ServerStateMachine({
      onlineStreak: settings.onlineStreak,
      offlineStreak: settings.offlineStreak,
    });
    // 本段「已开服」是否已提醒过（见 maybeDispatchOpenAlert）：
    // 标记放在状态机实例上，离开「已开服」后自动复位，可再次提醒。
    machine.alerted = false;
    runtime.machines.set(target.id, machine);
  }
  return machine;
}

// ---------------------------- 状态与日志推送 ----------------------------

function statePayload() {
  const list = [];
  for (const target of (runtime.cfg ? runtime.cfg.targets : [])) {
    const machine = runtime.machines.get(target.id);
    const snapshot = machine ? machine.snapshot() : null;
    list.push({
      id: target.id,
      region: target.region,
      name: target.name,
      host: target.host,
      port: target.port,
      monitoring: runtime.monitoring && target.monitoring !== false,
      snapshot,
    });
  }
  const primary = list.find((item) => item.monitoring) || list[0] || null;
  const snapshot = primary ? primary.snapshot : null;

  // 因「已开服」自动停止后，仍显示最后一个状态（已开服），而不是退回「未监控」
  let primaryState = 'idle';
  if (runtime.monitoring) primaryState = snapshot ? snapshot.displayState : 'checking';
  else if (runtime.autoStopped && snapshot) primaryState = snapshot.displayState;

  return {
    monitoring: runtime.monitoring,
    autoStopped: runtime.autoStopped,
    startedAt: runtime.startedAt,
    networkOk: runtime.networkOk,
    maintenanceActive: isMaintenanceNow(getSettings().maintenance),
    enabledChannels: enabledChannels(getSettings().notify || {}),
    primaryState,
    targets: list,
  };
}

/**
 * 「开服即停止」：当所有监控目标都已开服时，整体停止监控。
 * 只停开服的那一个是不够的——若其余目标仍在维护，应继续监控它们。
 * @returns {boolean} 是否触发了自动停止
 */
function maybeAutoStop() {
  if (getSettings().stopOnOnline !== true) return false;
  if (!runtime.monitoring) return false;

  const targets = activeTargets();
  if (targets.length === 0) return false;

  const allOnline = targets.every((target) => {
    const machine = runtime.machines.get(target.id);
    return machine && machine.state === ServerState.ONLINE;
  });
  if (!allOnline) return false;

  runtime.monitoring = false;
  runtime.autoStopped = true;
  runtime.startedAt = 0;
  if (scheduler) scheduler.stop();
  if (logger) {
    logger.info(`全部监控区服均已开服（${targets.map((item) => item.name).join('、')}），监控已自动停止`);
  }
  return true;
}

function broadcastState() {
  updateTray();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:update', statePayload());
  }
}

function pushLog(record) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('event:log', record);
  }
}

// ---------------------------- 托盘 ----------------------------

function loadIcon(key) {
  const file = assetPath(ICON_FILES[key] || ICON_FILES.idle);
  if (!fs.existsSync(file)) return nativeImage.createEmpty();
  return nativeImage.createFromPath(file);
}

function trayTooltip() {
  const target = activeTargets()[0] || (runtime.cfg ? runtime.cfg.targets[0] : null);
  if (!target) return '剑网三 开服监控';
  const machine = runtime.machines.get(target.id);
  const snapshot = machine ? machine.snapshot() : null;
  const stateText = snapshot ? snapshot.stateText : (runtime.monitoring ? '检测中' : '未监控');
  const latency = snapshot && snapshot.lastLatencyMs ? ` ${snapshot.lastLatencyMs}ms` : '';
  return `剑网三 开服监控\n${target.name}：${stateText}${latency}`;
}

function buildTrayMenu() {
  const targets = runtime.cfg ? runtime.cfg.targets : [];
  return Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => showMainWindow() },
    { type: 'separator' },
    { label: '开始监控', enabled: !runtime.monitoring, click: () => startMonitoring() },
    { label: '停止监控', enabled: runtime.monitoring, click: () => stopMonitoring() },
    {
      label: '快速切换区服',
      enabled: targets.length > 0,
      submenu: targets.map((target) => ({
        label: `${target.region}-${target.name}`,
        type: 'radio',
        checked: target.monitoring !== false,
        click: () => {
          for (const item of targets) item.monitoring = item.id === target.id;
          persistConfig();
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('tray:action', { action: 'switch-target', targetId: target.id });
          }
          if (runtime.monitoring) {
            stopMonitoring();
            startMonitoring();
          } else {
            broadcastState();
          }
        },
      })),
    },
    { type: 'separator' },
    { label: '退出', click: () => { runtime.quitting = true; app.quit(); } },
  ]);
}

function updateTray() {
  if (!tray) return;
  // 托盘图标只分两态：未监控显示红色，监控中显示绿色
  tray.setImage(loadIcon(runtime.monitoring ? 'monitoring' : 'stopped'));
  tray.setToolTip(trayTooltip());
  tray.setContextMenu(buildTrayMenu());
}

// ---------------------------- 窗口 ----------------------------

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** 读取窗口按钮行为设置，并对取值做兜底（配置文件里可能是脏值） */
function windowActions() {
  const settings = getSettings() || {};
  return {
    minimize: settings.minimizeAction === 'taskbar' ? 'taskbar' : 'tray',
    close: settings.closeAction === 'tray' ? 'tray' : 'quit',
  };
}

/** 「—」按钮：最小化到托盘（隐藏窗口）或最小化到任务栏 */
function applyMinimizeAction() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const action = windowActions().minimize;
  if (action === 'taskbar') {
    mainWindow.minimize();
  } else {
    mainWindow.hide();
  }
  // 记一条日志：两种方式在界面上都是"窗口不见了"，日志能区分实际执行了哪一种
  if (logger) {
    logger.info(`「—」按钮：${action === 'taskbar' ? '已最小化到任务栏' : '已最小化到系统托盘'}`);
  }
}

/** 「✕」按钮：直接退出程序，或最小化到托盘 */
function applyCloseAction() {
  if (windowActions().close === 'tray') {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    if (logger) logger.info('「✕」按钮：已最小化到系统托盘（未退出程序）');
    return;
  }
  if (logger) logger.info('「✕」按钮：正在退出程序');
  runtime.quitting = true;
  app.quit();
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 620,
    // 高度：按「比原先矮 2cm」调整。1cm ≈ 37.8 DIP（CSS 像素），2cm ≈ 76，
    // 故 640 → 564。DIP 是 1/96 英寸的逻辑单位，该换算与系统缩放比例无关。
    height: 564,
    minWidth: 520,
    minHeight: 520,
    title: '剑网三 开服监控',
    // 窗口与任务栏图标：与标题栏、托盘使用同一枚图标
    icon: appIcon(),
    // 无系统边框 + 透明底，由页面自绘 14px 圆角与标题栏（对齐 DSH 启动器）
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // 按设置恢复窗口置顶（标题栏「置顶」开关的状态）
  if (getSettings().alwaysOnTop === true) {
    mainWindow.setAlwaysOnTop(true);
  }

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // Alt+F4 与标题栏「✕」行为一致，都遵循窗口按钮设置
  mainWindow.on('close', (event) => {
    const { close } = windowActions();
    if (!runtime.quitting && close === 'tray') {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    runtime.quitting = true;
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---------------------------- 探测编排 ----------------------------

/** 本机网络基准检查（带缓存），返回本机网络是否正常 */
async function ensureBaseline() {
  const settings = getSettings();
  const baseline = settings.baseline || {};
  if (baseline.enabled === false) {
    runtime.networkOk = true;
    return true;
  }

  const now = Date.now();
  const cacheMs = Number(baseline.cacheMs) || 10000;
  if (now - runtime.baselineCheckedAt < cacheMs) return runtime.networkOk;

  const ok = await checkTcpReachable(baseline.host, baseline.port, 2000);
  runtime.baselineCheckedAt = now;

  if (ok !== runtime.networkOk) {
    runtime.networkOk = ok;
    if (logger) {
      logger.write(ok ? 'info' : 'warn', ok ? '本机网络已恢复，继续判定' : '本机网络异常，暂停判定（区服状态保持不变）');
    }
    // 把网络状态同步给每个状态机（网络异常时不累计防抖计数）
    for (const target of runtime.cfg.targets) {
      const machine = runtime.machines.get(target.id);
      if (machine && !ok) machine.apply({}, { networkOk: false });
    }
    broadcastState();
  } else {
    runtime.networkOk = ok;
  }
  return ok;
}

async function runProbeFor(target) {
  const settings = getSettings();
  const netOk = await ensureBaseline();
  if (!netOk) {
    return {
      result: ProbeResult.UNKNOWN,
      latencyMs: 0,
      packetLength: 0,
      packetHead: '',
      declaredLen: 0,
      detail: '本机网络异常，本轮不计入判定',
      networkOk: false,
    };
  }

  const outcome = await probeOnce(
    { host: target.host, port: target.port },
    {
      probeTimeoutMs: settings.probeTimeoutMs,
      dataWaitMs: settings.dataWaitMs,
      strictPacketCheck: settings.strictPacketCheck,
    },
  );
  return { ...outcome, networkOk: true };
}

/** 协议漂移检测：报文长度连续偏离首次观测值时告警 */
function checkProtocolDrift(outcome) {
  const settings = getSettings();
  if (settings.protocolDriftAlert === false) return;
  if (outcome.result !== ProbeResult.ONLINE) return;

  if (runtime.protocolBaselineLen === null) {
    runtime.protocolBaselineLen = outcome.packetLength;
    if (logger) {
      logger.info(`已记录网关报文基线长度：${outcome.packetLength} 字节（首 4 字节 ${outcome.packetHead || '无'}）`);
    }
    return;
  }

  if (outcome.packetLength !== runtime.protocolBaselineLen) {
    runtime.protocolDriftCount += 1;
    if (runtime.protocolDriftCount === 10) {
      if (logger) {
        logger.warn(
          `网关协议可能变更：报文长度已连续 ${runtime.protocolDriftCount} 次偏离基线`
          + `（基线 ${runtime.protocolBaselineLen} 字节，当前 ${outcome.packetLength} 字节），建议复核`,
        );
      }
    }
  } else {
    runtime.protocolDriftCount = 0;
  }
}

function handleOutcome(target, outcome) {
  const machine = ensureMachine(target);
  const before = machine.state;
  const { events } = machine.apply(outcome, { at: Date.now(), networkOk: outcome.networkOk !== false });
  const snapshot = machine.snapshot();

  checkProtocolDrift(outcome);
  checkAbnormalOffline(target, snapshot);

  // 状态沿日志
  if (events.includes(StateEvent.NET_ERROR)) {
    logger.warn('本机网络异常，区服状态保持不变');
  }
  if (events.includes(StateEvent.NET_RECOVERED)) {
    logger.info('本机网络恢复，继续判定');
  }
  // 开服提醒不挂在此处：它要跟「当前是否已开服」联动判定，见 maybeDispatchOpenAlert。
  // 只认 OPENED（维护中 → 已开服）会漏掉「程序启动时服务器本来就开着」这条最常见的路径。
  if (events.includes(StateEvent.CLOSED)) {
    logger.state(`${target.name} 转为维护中`, { targetId: target.id, state: 'maintenance' });
  }
  if (events.length === 0 && before === machine.state && outcome.result) {
    // 未翻转：只写调试级信息，避免刷屏（每轮一条，便于排查）
    logger.info(
      `${target.name} 探测结果 ${outcome.result}`
      + `（延时 ${outcome.latencyMs} 毫秒，报文 ${outcome.packetLength} 字节）`
      + `${outcome.detail ? '，' + outcome.detail : ''}`,
      { targetId: target.id, result: outcome.result, latencyMs: outcome.latencyMs },
    );
  }

  // 「开服即停止」必须在这里判定，而不是只挂在 OPENED 事件上：
  // 程序启动时服务器若已经开着，状态是「检测中 → 已开服」直接跳过去的，
  // 不会产生 OPENED（那只表示「维护中 → 已开服」），只在 OPENED 里判定会漏掉
  // 这种最常见的场景——表现为探测已停但界面仍显示「监控中」。
  // 开服提醒与监控结果联动：先按当前状态判定是否该提醒，再处理「开服即停止」
  maybeDispatchOpenAlert(target);

  maybeAutoStop();

  broadcastState();
}

/**
 * 开服提醒判定：与「监控到的开服情况」联动，而不是挂在某一次状态迁移事件上。
 *
 * 为什么不能只看 OPENED 事件：OPENED 只表示「维护中 → 已开服」。
 * 程序刚启动、服务器本来就开着时，状态是「检测中 → 已开服」直接跳过去的，
 * 不产生 OPENED —— 表现为「界面显示已开服，但提示音 / 语音 / 弹窗一个都没响」，
 * 而这恰恰是最常见的使用场景。
 *
 * 规则：只要判定进入「已开服」就按勾选的提醒方式提醒一次；
 * 离开该状态后标记复位，下次再开服可再次提醒。
 */
function maybeDispatchOpenAlert(target) {
  const machine = runtime.machines.get(target.id);
  if (!machine) return;

  if (machine.state !== ServerState.ONLINE) {
    machine.alerted = false;
    return;
  }
  if (machine.alerted) return;

  machine.alerted = true;
  const snapshot = machine.snapshot();
  if (logger) {
    logger.state(`${target.name} 已开服（登录网关延时 ${snapshot.lastLatencyMs} 毫秒）`, {
      targetId: target.id,
      state: 'online',
      latencyMs: snapshot.lastLatencyMs,
      notified: false,
    });
  }
  void dispatchOpenAlert(target, snapshot);
}

async function dispatchOpenAlert(target, snapshot) {
  const payload = {
    targetId: target.id,
    server: target.name,
    ping: snapshot.lastLatencyMs || null,
    at: new Date().toISOString(),
  };
  const result = await notifier.alert(payload);
  launchGameIfNeeded(target);
  scheduleRepeatAlert(target, payload);
  if (logger) {
    if (result.skipped) {
      logger.info(`${target.name} 开服提醒已跳过（未启用任何提醒方式）`, { targetId: target.id });
    } else {
      logger.info(
        `${target.name} 开服提醒已执行：${result.executed.join('、') || '无'}`
        + `${result.failed.length ? `；失败通道：${result.failed.map((item) => item.channel).join('、')}` : ''}`,
        { targetId: target.id, notified: result.failed.length === 0 },
      );
    }
  }
  broadcastState();
}

// ---------------------------- 监控开关 ----------------------------

function startMonitoring(targetIds) {
  if (!runtime.cfg) return;
  if (Array.isArray(targetIds) && targetIds.length > 0) {
    for (const target of runtime.cfg.targets) {
      target.monitoring = targetIds.includes(target.id);
    }
    persistConfig();
  }

  const targets = activeTargets();
  if (targets.length === 0) {
    if (logger) logger.warn('没有可监控的目标，请先在区服管理里添加并勾选区服');
    return;
  }

  runtime.monitoring = true;
  runtime.autoStopped = false;
  runtime.startedAt = Date.now();
  runtime.baselineCheckedAt = 0;
  for (const target of targets) ensureMachine(target);

  scheduler.start(targets);
  if (logger) logger.info(`开始监控：${targets.map((item) => item.name).join('、')}`);
  broadcastState();
}

function stopMonitoring() {
  runtime.monitoring = false;
  runtime.autoStopped = false;
  runtime.startedAt = 0;
  if (scheduler) scheduler.stop();
  if (logger) logger.info('已停止监控');
  broadcastState();
}

function persistConfig() {
  try {
    config.saveSettings(runtime.cfg);
  } catch (err) {
    if (logger) logger.error(`保存配置失败：${err.message}`);
  }
  applyAutoStart();
}

/** 应用开机自启设置（用 Electron 内置能力写 HKCU，无需管理员权限） */
function applyAutoStart() {
  if (smokeBypass) return; // 冒烟测试不碰注册表
  try {
    const enabled = getSettings().autoStart === true;
    const current = app.getLoginItemSettings();
    if (current.openAtLogin !== enabled) {
      app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath });
      if (logger) logger.info(enabled ? '已开启开机自启' : '已关闭开机自启');
    }
  } catch (err) {
    if (logger) logger.warn(`设置开机自启失败：${err.message}`);
  }
}

/**
 * 「立即检测」专用：手动点检测并判定为「已开服」时，单独播报一次语音。
 * 只在「之前已经提醒过」的情况下调用，避免与 handleOutcome 的首次提醒重复。
 */
async function speakOpenedNotice(target) {
  try {
    const voiceOptions = getSettings().voice || {};
    const text = renderTemplate(voiceOptions.template, { server: target.name, ping: null });
    const result = await voice.speak(text, voiceOptions);
    if (result && result.ok) {
      if (logger) logger.info(`立即检测到 ${target.name} 已开服，已语音播报：${text}`);
    } else if (logger) {
      logger.warn(`立即检测语音播报失败：${(result && result.error) || '未知原因'}`);
    }
  } catch (err) {
    // 语音失败不得影响检测流程本身
    if (logger) logger.warn(`立即检测语音播报异常：${err.message}`);
  }
}

/** 附带动作：按设置拉起游戏启动器（不做自动登录） */
function launchGameIfNeeded(target) {
  const notify = getSettings().notify || {};
  if (notify.launchGame !== true) return;
  const gamePath = String(notify.gamePath || '').trim();
  if (!gamePath) {
    if (logger) logger.warn('已勾选「开服后自动启动游戏」，但未填写游戏启动器路径，跳过');
    return;
  }
  if (!fs.existsSync(gamePath)) {
    if (logger) logger.warn(`游戏启动器路径不存在，跳过：${gamePath}`);
    return;
  }
  try {
    const child = spawn(gamePath, [], { detached: true, stdio: 'ignore' });
    child.unref();
    if (logger) logger.info(`${target.name} 已开服，正在启动游戏：${gamePath}`);
  } catch (err) {
    if (logger) logger.warn(`启动游戏失败：${err.message}`);
  }
}

/** 可选：N 秒后重复提醒一次（默认 0 = 不重复） */
function scheduleRepeatAlert(target, payload) {
  const repeatMs = Number(getSettings().repeatAlertMs) || 0;
  if (repeatMs <= 0) return;
  setTimeout(() => {
    if (runtime.quitting) return;
    // 若期间已转为维护中，则不再重复提醒
    const machine = runtime.machines.get(target.id);
    if (!machine || machine.state !== ServerState.ONLINE) return;
    void notifier.alert(payload);
    if (logger) logger.info(`${target.name} 重复提醒一次（间隔 ${Math.round(repeatMs / 1000)} 秒）`);
  }, repeatMs);
}

/** 维护时段外的长时间离线：升级为异常离线告警 */
function checkAbnormalOffline(target, snapshot) {
  const settings = getSettings();
  const maintenance = settings.maintenance || {};
  const thresholdMs = Number(maintenance.abnormalOfflineMs) || 30 * 60 * 1000;

  const offline = snapshot.state === ServerState.MAINTENANCE && snapshot.networkOk;
  if (!offline) {
    runtime.offlineSince.delete(target.id);
    runtime.abnormalAlerted.delete(target.id);
    return;
  }

  if (!runtime.offlineSince.has(target.id)) {
    runtime.offlineSince.set(target.id, Date.now());
  }
  const since = runtime.offlineSince.get(target.id);

  // 计划维护时段内的离线属正常，不告警
  if (isMaintenanceNow(maintenance)) return;
  if (Date.now() - since < thresholdMs) return;
  if (runtime.abnormalAlerted.has(target.id)) return;

  runtime.abnormalAlerted.add(target.id);
  if (logger) {
    logger.warn(
      `${target.name} 在维护时段外已连续离线超过 ${Math.round(thresholdMs / 60000)} 分钟，`
      + '可能是临时维护或服务异常，建议关注',
    );
  }
}

// ---------------------------- IPC ----------------------------

function buildInitPayload() {
  return {
    // 版本号的唯一来源是 package.json，由 Electron 的 app.getVersion() 读取，
    // 界面只负责展示，不再各自维护一份版本字符串。
    version: app.getVersion(),
    settings: getSettings(),
    targets: runtime.cfg ? runtime.cfg.targets : [],
    servers: runtime.servers,
    state: statePayload(),
    logs: logger ? logger.recent() : [],
    channels: enabledChannels(getSettings().notify || {}),
  };
}

function registerIpc() {
  ipcMain.handle('app:get-init', () => buildInitPayload());

  ipcMain.handle('app:open-log-dir', async () => {
    await shell.openPath(config.LOG_DIR);
    return { ok: true };
  });

  ipcMain.handle('app:quit', () => {
    runtime.quitting = true;
    app.quit();
    return { ok: true };
  });

  // 自绘标题栏的窗口控制（窗口是 frame:false，没有系统按钮）
  // 两者行为都可在「设置 → 通用」里切换，见 applyMinimizeAction / applyCloseAction
  ipcMain.handle('window:minimize', () => {
    applyMinimizeAction();
    return { ok: true };
  });

  ipcMain.handle('window:close', () => {
    applyCloseAction();
    return { ok: true };
  });

  // 标题栏「置顶」开关：开启后窗口浮在其他窗口之上
  ipcMain.handle('window:set-topmost', (_event, payload) => {
    const enabled = Boolean(payload && payload.enabled === true);
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, error: '窗口尚未就绪' };
    }

    mainWindow.setAlwaysOnTop(enabled);
    // 透明无边框窗口在 Windows 上偶发首次设置未立即生效：读回确认一次。
    // 必须如实返回"窗口的真实状态"，界面以它为准，否则会出现
    //「按钮亮了但窗口其实没置顶」或反过来的不一致。
    if (mainWindow.isAlwaysOnTop() !== enabled) {
      mainWindow.setAlwaysOnTop(enabled);
    }

    const actual = mainWindow.isAlwaysOnTop();
    if (runtime.cfg && runtime.cfg.settings) runtime.cfg.settings.alwaysOnTop = actual;
    if (logger) logger.info(actual ? '窗口已置顶' : '已取消窗口置顶');
    return { ok: true, enabled: actual };
  });

  // 把「设置项」恢复为出厂默认：先弹系统确认框，避免误点毁掉调好的参数
  ipcMain.handle('settings:reset', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, error: '窗口尚未就绪' };
    }
    const answer = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['取消', '恢复默认'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
      title: '恢复默认设置',
      message: '把所有设置项恢复为出厂默认值？',
      detail: '监控目标与区服名单不会被改动。此操作无法撤销。',
    });
    if (answer.response !== 1) return { ok: false, canceled: true };

    runtime.cfg = config.resetSettings();
    if (logger) logger.info('设置已恢复为出厂默认值（监控目标与区服名单未改动）');
    broadcastState();
    return { ok: true, settings: runtime.cfg.settings };
  });

  // 通用文件选择对话框：供「游戏启动器路径」等场景复用
  ipcMain.handle('app:pick-file', async (_event, payload) => {
    const options = payload || {};
    const result = await dialog.showOpenDialog(mainWindow, {
      title: options.title || '选择文件',
      filters: Array.isArray(options.filters) ? options.filters : undefined,
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return { ok: true, path: result.filePaths[0] };
  });

  ipcMain.handle('monitor:start', (_event, payload) => {
    startMonitoring(payload && payload.targetIds);
    // started 告诉界面「监控是否真的起来了」：没有可监控目标时界面不应最小化到托盘
    return { ok: true, started: runtime.monitoring, state: statePayload() };
  });

  ipcMain.handle('monitor:stop', () => {
    stopMonitoring();
    return { ok: true, state: statePayload() };
  });

  ipcMain.handle('monitor:probe-once', async (_event, payload) => {
    const target = findTarget(payload && payload.targetId);
    if (!target) return { ok: false, error: '未找到该区服' };

    // 判断本次探测前是否已经处于「已开服」：
    // 若尚未开服，handleOutcome 会正常触发一次完整提醒（含语音）；
    // 若已开服，alerted 已置位、handleOutcome 不会再播，此时给手动检测补一次语音反馈。
    const machine = runtime.machines.get(target.id);
    const alreadyAlerted = machine ? machine.alerted === true : false;

    const outcome = await runProbeFor(target);
    handleOutcome(target, outcome);

    if (outcome.result === 'online' && alreadyAlerted) {
      void speakOpenedNotice(target);
    }
    return { ok: true, outcome, state: statePayload() };
  });

  ipcMain.handle('serverlist:verify', async () => {
    if (logger) logger.info(`开始校验区服名单，共 ${runtime.servers.length} 条`);
    const results = await serverlist.verifyAll(
      runtime.servers,
      getSettings(),
      getSettings().maxConcurrent,
    );
    runtime.servers = serverlist.applyVerifyResults(runtime.servers, results);
    const dead = results.filter((item) => item.checkResult !== 'ok');
    if (logger) {
      logger.info(
        `名单校验完成：正常 ${results.length - dead.length} 条`
        + `${dead.length ? `，疑似失效 ${dead.length} 条（${dead.map((item) => item.name).join('、')}）` : ''}`,
      );
    }
    return { ok: true, results, servers: runtime.servers };
  });

  ipcMain.handle('serverlist:save', (_event, payload) => {
    if (!payload || !Array.isArray(payload.servers)) return { ok: false, error: '数据格式不正确' };
    runtime.servers = serverlist.saveServers(payload.servers);
    if (logger) logger.info(`区服库已保存，共 ${runtime.servers.length} 条`);
    return { ok: true, servers: runtime.servers };
  });

  ipcMain.handle('serverlist:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入区服名单',
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true };
    try {
      runtime.servers = serverlist.importServers(result.filePaths[0]);
      if (logger) logger.info(`已导入区服名单，共 ${runtime.servers.length} 条`);
      return { ok: true, servers: runtime.servers };
    } catch (err) {
      if (logger) logger.error(`导入区服名单失败：${err.message}`);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('serverlist:export', async () => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出区服名单',
      defaultPath: 'servers-export.json',
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      serverlist.exportServers(runtime.servers, result.filePath);
      if (logger) logger.info(`区服名单已导出到 ${result.filePath}`);
      return { ok: true, filePath: result.filePath };
    } catch (err) {
      if (logger) logger.error(`导出区服名单失败：${err.message}`);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('settings:save', (_event, payload) => {
    if (!payload) return { ok: false, error: '数据格式不正确' };
    if (payload.settings && typeof payload.settings === 'object') {
      runtime.cfg.settings = config.deepMergeDefaults(payload.settings, runtime.cfg.settings);
    }
    if (Array.isArray(payload.targets)) {
      runtime.cfg.targets = payload.targets;
      for (const target of runtime.cfg.targets) ensureMachine(target);
    }
    persistConfig();
    if (logger) logger.info('设置已保存');
    broadcastState();
    return { ok: true, settings: runtime.cfg.settings, targets: runtime.cfg.targets };
  });

  ipcMain.handle('notify:toggle', (_event, payload) => {
    if (!payload || typeof payload.channel !== 'string') return { ok: false, error: '数据格式不正确' };
    runtime.cfg.settings.notify[payload.channel] = payload.enabled === true;
    persistConfig();
    const list = enabledChannels(runtime.cfg.settings.notify);
    if (logger) {
      logger.info(
        `${list.length ? `提醒方式已更新：${list.join('、')}` : '提醒方式已全部关闭，开服时只会记录日志'}`,
      );
    }
    broadcastState();
    return { ok: true, channels: list };
  });

  ipcMain.handle('notify:list-voices', async () => {
    const voices = await voice.listChineseVoices();
    return { ok: true, voices };
  });

  ipcMain.handle('notify:test-voice', async (_event, payload) => {
    const options = getSettings().voice || {};
    const text = payload && payload.template ? payload.template : options.template;
    const rendered = String(text || '')
      .replace(/\{server\}/g, (payload && payload.server) || '蝶恋花')
      .replace(/\{ping\}/g, String((payload && payload.ping) || 47));
    const result = await voice.speakAndWait(rendered, {
      voiceName: (payload && payload.voiceName) || options.voiceName,
      rate: payload && payload.rate !== undefined ? payload.rate : options.rate,
      volume: options.volume,
    });
    if (logger) {
      logger.info(result.ok ? `语音试听完成：${rendered}` : `语音试听失败：${result.error}`);
    }
    return result;
  });

  ipcMain.handle('notify:preview-popup', (_event, payload) => {
    const target = activeTargets()[0] || (runtime.cfg ? runtime.cfg.targets[0] : null);
    popupManager.show({
      targetId: target ? target.id : 'preview',
      server: (target && target.name) || '示例区服',
      ping: 47,
      at: new Date().toISOString(),
      preview: true,
      sample: payload && payload.sample ? payload.sample : '',
    });
    if (logger) logger.info('已预览右下角弹窗（手动预览，不受勾选状态影响）');
    return { ok: true };
  });

  // 右下角弹窗页面发来的消息
  ipcMain.on('popup:pause-timer', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) popupManager.pauseTimer(win);
  });
  ipcMain.on('popup:resume-timer', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) popupManager.resumeTimer(win);
  });
  ipcMain.on('popup:activate', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) popupManager.activate(win);
    showMainWindow();
  });
  ipcMain.on('popup:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.destroy();
  });
}

// ---------------------------- 生命周期 ----------------------------

function createTray() {
  // 启动时未监控 → 红色图标
  tray = new Tray(loadIcon('stopped'));
  tray.setToolTip('剑网三 开服监控');
  tray.setContextMenu(buildTrayMenu());
  tray.on('double-click', () => showMainWindow());
}

function initServices() {
  logger = new Logger();
  logger.subscribe((record) => pushLog(record));

  popupManager = new CornerPopupManager({
    getSettings,
    onActivate: () => showMainWindow(),
    onLog: (level, text) => logger.write(level, text),
  });

  notifier = new Notifier({
    getSettings,
    voice,
    popup: popupManager,
    logger,
    soundFile: SOUND_FILE,
    onTopmostPopup: () => showMainWindow(),
  });

  scheduler = new Scheduler({
    runProbe: (target) => runProbeFor(target),
    onOutcome: (target, outcome) => handleOutcome(target, outcome),
    getContext: (targetId) => {
      const machine = runtime.machines.get(targetId);
      return {
        networkOk: runtime.networkOk,
        serverState: machine ? machine.state : 'checking',
        maintenanceActive: isMaintenanceNow(getSettings().maintenance),
      };
    },
    getSettings,
    onLog: (level, text) => logger.write(level, text),
  });
}

function registerPowerEvents() {
  powerMonitor.on('resume', () => {
    if (logger) logger.info('系统从休眠中唤醒，重置防抖计数并立即补一次探测');
    for (const machine of runtime.machines.values()) {
      machine.onlineCount = 0;
      machine.offlineCount = 0;
    }
    runtime.baselineCheckedAt = 0;
    if (runtime.monitoring) {
      scheduler.stop();
      scheduler.start(activeTargets());
    }
  });
}

function bootstrap() {
  // Windows 任务栏按 AppUserModelID 归组并取图标；不设置时会显示 Electron 默认图标
  app.setAppUserModelId('com.jx3.servermonitor');

  runtime.cfg = config.loadSettings();
  runtime.servers = config.loadServers();

  initServices();
  registerIpc();
  createMainWindow();
  createTray();
  registerPowerEvents();

  // 首次启动引导：目标已由 config.defaultTargets() 落盘，这里只记一条日志
  if (logger) {
    const names = runtime.cfg.targets.map((item) => `${item.region}-${item.name}`).join('、');
    logger.info(`程序已启动，当前监控目标：${names || '（未设置）'}`);
  }
  broadcastState();
}

app.whenReady().then(bootstrap);

app.on('second-instance', () => showMainWindow());

app.on('window-all-closed', () => {
  // 常驻托盘，不随窗口关闭退出（除非用户显式退出）
  if (runtime.quitting) app.quit();
});

app.on('before-quit', () => {
  runtime.quitting = true;
  if (scheduler) scheduler.stop();
  if (popupManager) popupManager.closeAll();
  if (logger) logger.close();
});
