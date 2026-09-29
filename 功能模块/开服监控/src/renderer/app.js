'use strict';
// 主窗口渲染进程逻辑：只通过 preload 暴露的白名单通道与主进程通信。

// 正常情况下由 preload 注入 window.monitorApi；
// 在浏览器里直接打开本页面时（无 Electron），会切换到内置的模拟数据预览模式。
let api = window.monitorApi;

// 状态展示配置（颜色与设计文档 §2.5 一致）
const STATUS_STYLE = {
  idle: { color: '#8A8A8A', text: '未监控', sub: '「开始监控」' },
  checking: { color: '#3B7DD8', text: '检测中', sub: '正在进行探测，等待连续结果' },
  maintenance: { color: '#D9822B', text: '维护中', sub: '登录网关无响应，服务器尚未开放' },
  online: { color: '#2E9E5B', text: '已开服', sub: '登录网关已开放' },
  netError: { color: '#C0392B', text: '本机网络异常', sub: '已暂停判定，区服状态保持不变' },
};

const WEEKDAYS = [
  { value: 1, label: '一' }, { value: 2, label: '二' }, { value: 3, label: '三' },
  { value: 4, label: '四' }, { value: 5, label: '五' }, { value: 6, label: '六' },
  { value: 7, label: '日' },
];

const CHECK_TEXT = { ok: '正常', refused: '不通', timeout: '超时', unknown: '未校验' };

// 皮肤清单：新增皮肤只要在 style.css 加一个 :root[data-skin="..."] 块，再在这里登记一行即可。
// swatch 是标题栏按钮与菜单里显示的三色预览（底色 / 主色 / 文字色）。
const SKINS = [
  { id: 'dark', name: '启动器深色', swatch: ['#0f1116', '#3b5bff', '#e9ecf2'] },
  { id: 'black', name: '极夜（纯黑）', swatch: ['#000000', '#3b5bff', '#e9ecf2'] },
  { id: 'green', name: '青竹', swatch: ['#0c1210', '#22a06b', '#e6f0eb'] },
  { id: 'gold', name: '暗金', swatch: ['#0f0d09', '#c9a227', '#f2ece0'] },
  { id: 'rose', name: '玫瑰', swatch: ['#120d12', '#d6336c', '#f2e8f0'] },
  { id: 'light', name: '浅色', swatch: ['#f4f5f7', '#2f4ce0', '#1c1f26'] },
  { id: 'system', name: '跟随系统', swatch: ['#0f1116', '#f4f5f7', '#3b5bff'] },
];

const appState = {
  settings: null,
  targets: [],
  servers: [],
  state: null,
  logs: [],
  selectedTargetId: null,
  voiceList: [],
};

function $(id) {
  return document.getElementById(id);
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

function formatClock(value) {
  if (!value) return '—';
  const date = new Date(value);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

// ------------------------------- 顶部目标选择 -------------------------------

function currentTarget() {
  return appState.targets.find((item) => item.monitoring !== false) || appState.targets[0] || null;
}

function renderRegionOptions() {
  const regions = [];
  for (const server of appState.servers) {
    if (!regions.includes(server.region)) regions.push(server.region);
  }
  const select = $('selRegion');
  select.innerHTML = '';
  for (const region of regions) {
    const option = document.createElement('option');
    option.value = region;
    option.textContent = region;
    select.appendChild(option);
  }

  const target = currentTarget();
  if (target && regions.includes(target.region)) select.value = target.region;
  renderServerOptions();
}

function renderServerOptions() {
  const region = $('selRegion').value;
  const list = appState.servers.filter((server) => server.region === region);
  const select = $('selServer');
  select.innerHTML = '';
  for (const server of list) {
    const option = document.createElement('option');
    option.value = server.id;
    option.textContent = server.enabled === false ? `${server.name}（已停用）` : server.name;
    select.appendChild(option);
  }

  // 先按当前监控目标定位下拉；目标不在本大区时退到本大区第一项
  const target = currentTarget();
  if (target && list.some((server) => server.id === target.id)) {
    select.value = target.id;
  } else if (list.length > 0) {
    select.value = list[0].id;
  }
  syncSelectedServer();
}

function findServer(id) {
  return appState.servers.find((server) => server.id === id) || null;
}

/** 运行界面「区服」下拉当前选中的区服 */
function selectedServer() {
  const select = $('selServer');
  return select ? findServer(select.value) : null;
}

/**
 * 状态块第二行显示的就是运行界面选中的区服。
 * 它与「区服管理」共用同一份监控目标数据，选中的区服即可被监控。
 */
function syncSelectedServer() {
  const server = selectedServer();
  const el = $('statusServer');
  if (el) el.textContent = server ? server.name : '未选择区服';
  return server;
}

/** 把某个区服设为唯一监控目标：运行界面的「大区/区服」是单选语义 */
function setSoleTarget(server) {
  appState.targets = [{
    id: server.id,
    region: server.region,
    name: server.name,
    host: server.host,
    port: server.port,
    monitoring: true,
  }];
}

// ------------------------------- 状态渲染 -------------------------------

function applyState(payload) {
  appState.state = payload;
  const primary = payload.targets.find((item) => item.monitoring) || payload.targets[0] || null;
  const snapshot = primary ? primary.snapshot : null;

  // primaryState 由主进程算好：因开服自动停止后仍保留「已开服」，而不是退回「未监控」
  const displayKey = payload.primaryState || 'idle';
  const style = STATUS_STYLE[displayKey] || STATUS_STYLE.idle;

  $('statusDot').style.background = style.color;
  $('statusText').style.color = style.color;
  $('statusText').textContent = style.text;

  // 标题栏：图标固定使用程序图标（随皮肤主色着色），副标题跟随监控状态
  const titleSub = $('titlebarSub');
  if (titleSub) titleSub.textContent = style.text;

  // 状态块第二行：显示运行界面「区服」下拉当前选中的区服，随选择即时更新
  syncSelectedServer();

  // 状态说明与状态同处一行，过长时以省略号收尾，完整内容挂到 title 上供悬停查看
  let subText;
  if (payload.autoStopped) {
    subText = '监控已完成：已开服并自动停止（再次点击「开始监控」可重新开始）';
  } else if (payload.monitoring && payload.maintenanceActive) {
    subText = `${style.sub}（当前处于维护时段）`;
  } else {
    subText = style.sub;
  }
  const statusSub = $('statusSub');
  statusSub.textContent = subText;
  statusSub.title = subText;

  $('metricLatency').textContent = snapshot && snapshot.lastLatencyMs ? `${snapshot.lastLatencyMs} ms` : '—';
  $('metricLastCheck').textContent = snapshot && snapshot.lastCheckAt ? formatClock(snapshot.lastCheckAt) : '—';
  $('metricStreak').textContent = snapshot
    ? `${snapshot.onlineCount} / ${snapshot.offlineCount}`
    : '—';

  if (primary) appState.selectedTargetId = primary.id;

  $('btnStart').disabled = payload.monitoring;
  $('btnStop').disabled = !payload.monitoring;

  updateChannelInfo(payload.enabledChannels || []);
}

function updateChannelInfo(channels) {
  // 页脚已改为只显示版本号，提醒渠道只在设置页提示，避免两处重复表达同一信息
  const hint = $('channelHint');
  if (!hint) return;
  if (channels.length === 0) {
    hint.textContent = '⚠ 未启用任何提醒方式：开服时只会记录日志，不会有声音、语音或弹窗。';
    hint.classList.add('warn');
  } else {
    hint.textContent = `当前已启用：${channels.join('、')}。未勾选的方式不会执行任何动作。`;
    hint.classList.remove('warn');
  }
}

// ------------------------------- 日志 -------------------------------

function renderLogs() {
  const list = $('logList');
  list.innerHTML = '';
  for (const record of appState.logs.slice(0, 300)) {
    list.appendChild(buildLogItem(record));
  }
}

function buildLogItem(record) {
  const item = document.createElement('li');
  item.className = `level-${record.level || 'info'}`;

  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = record.timeText || formatClock(record.time);

  const text = document.createElement('span');
  text.className = 'text';
  text.textContent = record.text || '';

  item.appendChild(time);
  item.appendChild(text);
  return item;
}

function appendLog(record) {
  appState.logs.unshift(record);
  if (appState.logs.length > 500) appState.logs.length = 500;

  const list = $('logList');
  if (list) {
    list.insertBefore(buildLogItem(record), list.firstChild);
    while (list.childElementCount > 300) list.removeChild(list.lastChild);
  }
}

// ------------------------------- 设置面板 -------------------------------

function fillSettingsForm() {
  const settings = appState.settings || {};
  const notify = settings.notify || {};
  const voice = settings.voice || {};
  const maintenance = settings.maintenance || {};
  const baseline = settings.baseline || {};

  $('setProbeTimeout').value = Math.round((settings.probeTimeoutMs || 0) / 1000);
  $('setDataWait').value = Math.round((settings.dataWaitMs || 0) / 1000);
  $('setMaxConcurrent').value = settings.maxConcurrent;
  $('setStrictPacket').checked = settings.strictPacketCheck === true;
  $('setDriftAlert').checked = settings.protocolDriftAlert !== false;
  $('setBaselineHost').value = baseline.host || '';
  $('setBaselinePort').value = baseline.port || 443;

  $('setIntervalMaintenance').value = Math.round((settings.intervalMaintenanceMs || 0) / 1000);
  $('setIntervalIdle').value = Math.round((settings.intervalIdleMs || 0) / 1000);
  $('setIntervalOnline').value = Math.round((settings.intervalOnlineMs || 0) / 1000);
  $('setIntervalNetError').value = Math.round((settings.intervalNetErrorMs || 0) / 1000);
  $('setStopOnOnline').checked = settings.stopOnOnline !== false;

  $('ntSound').checked = notify.sound === true;
  $('ntVoice').checked = notify.voice === true;
  $('ntCornerPopup').checked = notify.cornerPopup === true;
  $('ntTopmost').checked = notify.topmostPopup === true;
  $('ntLaunchGame').checked = notify.launchGame === true;
  $('setPopupDuration').value = Math.round((notify.cornerPopupDurationMs || 0) / 1000);
  $('setPopupStack').value = notify.cornerPopupMaxStack;
  $('setGamePath').value = notify.gamePath || '';
  $('setRepeatAlert').value = Math.round((settings.repeatAlertMs || 0) / 1000);

  $('setVoiceTemplate').value = voice.template || '';
  $('setVoiceRate').value = voice.rate == null ? 0 : voice.rate;
  $('voiceRateText').textContent = String(voice.rate == null ? 0 : voice.rate);

  $('setMaintEnabled').checked = maintenance.enabled === true;
  $('setMaintStart').value = maintenance.start || '04:00';
  $('setMaintEnd').value = maintenance.end || '16:00';
  $('setMaintAbnormal').value = Math.round((maintenance.abnormalOfflineMs || 0) / 1000);

  $('setAutoStart').checked = settings.autoStart === true;
  renderWindowActionSettings();
  renderPinButton();

  renderWeekdays(maintenance.days || []);
  fillVoiceOptions(voice.voiceName || '');
  updateChannelInfo(currentEnabledChannels());
}

function currentEnabledChannels() {
  const notify = (appState.settings && appState.settings.notify) || {};
  const list = [];
  if (notify.sound) list.push('提示音');
  if (notify.voice) list.push('中文语音');
  if (notify.cornerPopup) list.push('右下角弹窗');
  if (notify.topmostPopup) list.push('窗口置顶弹窗');
  return list;
}

function renderWeekdays(selected) {
  const box = $('maintDays');
  box.innerHTML = '';
  for (const day of WEEKDAYS) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = String(day.value);
    input.checked = selected.includes(day.value);
    label.appendChild(input);
    label.appendChild(document.createTextNode(day.label));
    box.appendChild(label);
  }
}

function collectWeekdays() {
  const box = $('maintDays');
  const values = [];
  for (const input of box.querySelectorAll('input[type="checkbox"]')) {
    if (input.checked) values.push(Number(input.value));
  }
  return values;
}

async function fillVoiceOptions(selected) {
  const select = $('selVoice');
  select.innerHTML = '';

  if (appState.voiceList.length === 0 && api) {
    const result = await api.invoke('notify:list-voices');
    appState.voiceList = (result && result.voices) || [];
  }

  if (appState.voiceList.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '系统未安装中文语音包';
    select.appendChild(option);
    select.disabled = true;
    $('ntVoice').disabled = true;
    return;
  }

  select.disabled = false;
  $('ntVoice').disabled = false;
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = '自动（第一个中文发音人）';
  select.appendChild(auto);
  for (const name of appState.voiceList) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    select.appendChild(option);
  }
  select.value = selected && appState.voiceList.includes(selected) ? selected : '';
}

function collectSettings() {
  const base = JSON.parse(JSON.stringify(appState.settings || {}));
  base.probeTimeoutMs = (Number($('setProbeTimeout').value) || 3) * 1000;
  base.dataWaitMs = (Number($('setDataWait').value) || 1) * 1000;
  base.maxConcurrent = Number($('setMaxConcurrent').value) || 4;
  base.strictPacketCheck = $('setStrictPacket').checked;
  base.protocolDriftAlert = $('setDriftAlert').checked;
  base.baseline = {
    enabled: true,
    host: $('setBaselineHost').value.trim(),
    port: Number($('setBaselinePort').value) || 443,
    cacheMs: (base.baseline && base.baseline.cacheMs) || 10000,
  };

  base.intervalMaintenanceMs = (Number($('setIntervalMaintenance').value) || 3) * 1000;
  base.intervalIdleMs = (Number($('setIntervalIdle').value) || 10) * 1000;
  base.intervalOnlineMs = (Number($('setIntervalOnline').value) || 0) * 1000;
  base.intervalNetErrorMs = (Number($('setIntervalNetError').value) || 15) * 1000;
  base.stopOnOnline = $('setStopOnOnline').checked;

  base.notify = {
    ...(base.notify || {}),
    sound: $('ntSound').checked,
    voice: $('ntVoice').checked,
    cornerPopup: $('ntCornerPopup').checked,
    cornerPopupDurationMs: (Number($('setPopupDuration').value) || 8) * 1000,
    cornerPopupMaxStack: Number($('setPopupStack').value) || 3,
    topmostPopup: $('ntTopmost').checked,
    launchGame: $('ntLaunchGame').checked,
    gamePath: $('setGamePath').value.trim(),
  };

  base.voice = {
    ...(base.voice || {}),
    template: $('setVoiceTemplate').value,
    voiceName: $('selVoice').value,
    rate: Number($('setVoiceRate').value) || 0,
  };

  base.maintenance = {
    ...(base.maintenance || {}),
    enabled: $('setMaintEnabled').checked,
    days: collectWeekdays(),
    start: $('setMaintStart').value || '04:00',
    end: $('setMaintEnd').value || '16:00',
    abnormalOfflineMs: (Number($('setMaintAbnormal').value) || 1800) * 1000,
  };

  // closeToTray 不再由界面控制：最小化按钮固定隐藏到托盘、关闭按钮固定退出程序，
  // 该配置字段保留仅为兼容既有配置文件，不再读写。
  base.autoStart = $('setAutoStart').checked;
  base.repeatAlertMs = (Number($('setRepeatAlert').value) || 0) * 1000;
  // 皮肤由标题栏的菜单管理，此处不覆盖（沿用 appState.settings.skin 的当前值）

  return base;
}

// ------------------------------- 区服管理 -------------------------------

function renderServers() {
  const tbody = $('serverRows');
  tbody.innerHTML = '';
  const monitoringIds = appState.targets.filter((item) => item.monitoring !== false).map((item) => item.id);

  for (const server of appState.servers) {
    const tr = document.createElement('tr');

    const tdCheck = document.createElement('td');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = monitoringIds.includes(server.id);
    input.addEventListener('change', () => {
      toggleMonitoring(server.id, input.checked);
    });
    tdCheck.appendChild(input);

    const tdRegion = document.createElement('td');
    tdRegion.textContent = server.region;

    // 区服名 + 启用状态标签：标签可点击，用来切换「启用 / 停用」，
    // 并在悬浮时说明停用原因（如长安城是官方数据互通并入其他服务器后地址失效）
    const tdName = document.createElement('td');
    const nameText = document.createElement('span');
    nameText.textContent = server.name;
    tdName.appendChild(nameText);

    const tag = document.createElement('button');
    if (server.enabled === false) {
      tag.className = 'server-tag disabled';
      tag.textContent = '已停用';
      tag.title = server.remark
        ? `${server.remark}\n点击可重新启用（启用后请点「一键名单校验」或直接改 IP）`
        : '该区服地址实测不可达。点击可重新启用；若地址已变更请直接修改 IP';
      tag.addEventListener('click', () => setServerEnabled(server.id, true));
    } else {
      tag.className = 'server-tag';
      tag.textContent = '启用中';
      tag.title = '点击可停用该区服（停用只是标记，不影响监控勾选）';
      tag.addEventListener('click', () => setServerEnabled(server.id, false));
    }
    tdName.appendChild(tag);

    // IP 与端口可直接编辑：官方合并 / 迁移导致地址变化时，用户可自行修正
    const tdHost = document.createElement('td');
    tdHost.appendChild(makeCellEditor(server, 'host', 'text'));

    const tdPort = document.createElement('td');
    tdPort.appendChild(makeCellEditor(server, 'port', 'number'));

    const tdCheckResult = document.createElement('td');
    tdCheckResult.textContent = CHECK_TEXT[server.checkResult] || server.checkResult || '未校验';
    tdCheckResult.className = server.checkResult === 'ok' ? 'ok' : (server.checkResult && server.checkResult !== 'unknown' ? 'bad' : 'muted');

    const tdLatency = document.createElement('td');
    tdLatency.textContent = server.latencyMs == null ? '—' : `${server.latencyMs} ms`;
    tdLatency.className = 'muted';

    tr.append(tdCheck, tdRegion, tdName, tdHost, tdPort, tdCheckResult, tdLatency);
    tbody.appendChild(tr);
  }
}

/** 表格内可直接编辑的单元格（IP / 端口）：回车或失焦即保存 */
function makeCellEditor(server, field, type) {
  const editor = document.createElement('input');
  editor.className = 'cell-input';
  editor.type = type;
  if (type === 'number') {
    editor.min = '1';
    editor.max = '65535';
  }
  editor.value = String(server[field] == null ? '' : server[field]);
  editor.title = field === 'host' ? '可直接修改 IP，回车或移开焦点即保存' : '可直接修改端口，回车或移开焦点即保存';

  editor.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') editor.blur();
  });

  editor.addEventListener('change', async () => {
    const raw = editor.value.trim();
    const label = field === 'host' ? 'IP' : '端口';

    if (type === 'number') {
      const next = Number(raw);
      if (!Number.isInteger(next) || next < 1 || next > 65535) {
        setHint('verifyHint', `${label}必须是 1–65535 的整数`, true);
        editor.value = String(server[field]);
        return;
      }
      if (next === server[field]) return;
      server[field] = next;
    } else {
      if (!raw) {
        setHint('verifyHint', `${label}不能为空`, true);
        editor.value = String(server[field]);
        return;
      }
      if (raw === server[field]) return;
      server[field] = raw;
    }

    // 地址变了，原来的校验结论就失效了，重置为「未校验」
    server.checkResult = null;
    server.latencyMs = null;
    server.remark = '地址已被手动修改，建议重新执行一次「一键名单校验」';

    await saveServers();
    setHint('verifyHint', `已保存 ${server.name} 的${label}`, false);
    renderServers();
  });

  return editor;
}

/** 切换区服的启用 / 停用标记 */
async function setServerEnabled(serverId, enabled) {
  const server = findServer(serverId);
  if (!server) return;
  server.enabled = enabled;
  await saveServers();
  setHint('verifyHint', `${server.name} 已${enabled ? '启用' : '停用'}`, false);
  renderServers();
}

/** 保存区服库到磁盘 */
async function saveServers() {
  if (!api) return;
  const result = await api.invoke('serverlist:save', { servers: appState.servers });
  if (result && Array.isArray(result.servers)) appState.servers = result.servers;
}

/** 统一的提示文案（成功为绿色，失败为警告色） */
function setHint(id, text, warn) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('warn', warn === true);
}

// ------------------- 窗口按钮行为（二选一，用颜色标示当前项） -------------------

const SEGMENT_OPTIONS = {
  segMinimize: [
    { value: 'tray', label: '最小化到托盘' },
    { value: 'taskbar', label: '最小化到任务栏' },
  ],
  segClose: [
    { value: 'tray', label: '最小化到托盘' },
    { value: 'quit', label: '直接退出' },
  ],
};

/** 渲染一组二选一按钮：选中项带 .active（主色高亮），点另一项即切换 */
function renderSegmented(id, current, onPick) {
  const box = $(id);
  if (!box) return;
  box.innerHTML = '';
  for (const option of SEGMENT_OPTIONS[id] || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = option.value === current ? 'seg-option active' : 'seg-option';
    button.dataset.value = option.value;
    button.textContent = option.label;
    button.title = option.value === current ? '当前选择' : `切换为「${option.label}」`;
    button.addEventListener('click', () => onPick(option.value, option.label));
    box.appendChild(button);
  }
}

/** 「—」与「✕」按钮的行为设置：改动立即保存并重绘，颜色随选中项变化 */
function renderWindowActionSettings() {
  const settings = appState.settings || {};

  renderSegmented('segMinimize', settings.minimizeAction || 'tray', async (value, label) => {
    appState.settings.minimizeAction = value;
    renderWindowActionSettings();
    await persistSettings();
    setHint('saveHint', `「—」按钮已设为「${label}」`, false);
  });

  renderSegmented('segClose', settings.closeAction || 'quit', async (value, label) => {
    appState.settings.closeAction = value;
    renderWindowActionSettings();
    await persistSettings();
    setHint('saveHint', `「✕」按钮已设为「${label}」`, false);
  });
}

/** 保存设置与监控目标（窗口按钮行为改动后立即落盘，无需再点「保存设置」） */
async function persistSettings() {
  if (!api) return;
  await api.invoke('settings:save', { settings: appState.settings, targets: appState.targets });
}

/** 标题栏「置顶」按钮：开启时主色高亮，关闭时与普通工具按钮一致 */
function renderPinButton() {
  const button = $('btnPin');
  if (!button) return;
  const on = appState.settings && appState.settings.alwaysOnTop === true;
  button.classList.toggle('active', on);
  button.title = on ? '窗口置顶：已开启（点击关闭）' : '窗口置顶：已关闭（点击开启）';
}

function toggleMonitoring(serverId, enabled) {
  const server = findServer(serverId);
  if (!server) return;

  if (enabled) {
    if (!appState.targets.some((item) => item.id === serverId)) {
      appState.targets.push({
        id: server.id,
        region: server.region,
        name: server.name,
        host: server.host,
        port: server.port,
        monitoring: true,
      });
    } else {
      for (const item of appState.targets) {
        if (item.id === serverId) item.monitoring = true;
      }
    }
  } else {
    appState.targets = appState.targets.filter((item) => item.id !== serverId);
  }

  persistTargets();
  renderServers();
}

async function persistTargets() {
  if (!api) return;
  await api.invoke('settings:save', { settings: appState.settings, targets: appState.targets });
}

// ------------------------------- 事件绑定 -------------------------------

function bindEvents() {
  // 视图切换
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => {
      for (const item of document.querySelectorAll('.tab')) item.classList.remove('active');
      tab.classList.add('active');
      const view = tab.dataset.view;
      for (const section of document.querySelectorAll('.view')) section.classList.remove('active');
      $(`view-${view}`).classList.add('active');
    });
  }

  $('selRegion').addEventListener('change', renderServerOptions);
  // 运行界面与「区服管理」联动：选中即写入监控目标，区服管理页同步勾选
  $('selServer').addEventListener('change', async () => {
    const server = syncSelectedServer();
    if (!server) return;
    setSoleTarget(server);
    renderServers();
    await persistTargets();
    // 正在监控时切换目标：立刻用新目标重启监控，避免界面目标与主进程不一致
    if (appState.state && appState.state.monitoring) {
      await api.invoke('monitor:start', { targetIds: [server.id] });
    }
  });

  $('btnStart').addEventListener('click', async () => {
    const server = selectedServer();
    if (!server) return;
    setSoleTarget(server);
    renderServers();
    await persistTargets();
    const result = await api.invoke('monitor:start', { targetIds: [server.id] });
    // 监控确实启动后再最小化到托盘：不挡住用户正在做的事，
    // 开服时会由提示音 / 语音 / 弹窗告知（失败或没目标时保持窗口，便于看到原因）
    if (result && result.started) {
      await api.invoke('window:minimize').catch(() => {});
    }
  });

  $('btnStop').addEventListener('click', async () => {
    await api.invoke('monitor:stop');
  });

  $('btnProbeOnce').addEventListener('click', async () => {
    const server = findServer($('selServer').value);
    if (!server) return;
    $('btnProbeOnce').disabled = true;
    try {
      await api.invoke('monitor:probe-once', { targetId: server.id });
    } finally {
      $('btnProbeOnce').disabled = false;
    }
  });

  // 自绘标题栏的窗口控制按钮
  $('btnMinimize').addEventListener('click', () => {
    api.invoke('window:minimize').catch(() => {});
  });
  $('btnClose').addEventListener('click', () => {
    api.invoke('window:close').catch(() => {});
  });

  // 窗口置顶开关（标题栏）：状态以主进程读回的真实值为准，避免"界面亮了但窗口没置顶"
  $('btnPin').addEventListener('click', async () => {
    const current = appState.settings && appState.settings.alwaysOnTop === true;
    const result = await api.invoke('window:set-topmost', { enabled: !current });
    if (!result || result.ok !== true) {
      setHint('saveHint', (result && result.error) || '窗口置顶切换失败', true);
      return;
    }
    appState.settings.alwaysOnTop = result.enabled === true;
    renderPinButton();
    await persistSettings();
    setHint('saveHint', appState.settings.alwaysOnTop ? '窗口已置顶' : '已取消窗口置顶', false);
  });

  // 选择游戏启动器路径（文件对话框由主进程弹出）
  $('btnPickGame').addEventListener('click', async () => {
    const result = await api.invoke('app:pick-file', {
      title: '选择游戏启动器',
      filters: [
        { name: '可执行文件', extensions: ['exe', 'lnk', 'bat', 'cmd'] },
        { name: '全部文件', extensions: ['*'] },
      ],
    });
    if (result && result.ok && result.path) {
      $('setGamePath').value = result.path;
      setHint('saveHint', '已选择游戏启动器路径，点「保存设置」后生效', false);
    }
  });

  // 恢复默认设置：确认框由主进程弹出；只重置设置项，不动监控目标与区服名单
  $('btnResetSettings').addEventListener('click', async () => {
    const result = await api.invoke('settings:reset');
    if (!result || result.ok !== true) {
      if (result && result.canceled) return;   // 用户主动取消，不提示
      setHint('saveHint', (result && result.error) || '恢复默认设置失败', true);
      return;
    }
    appState.settings = result.settings;
    fillSettingsForm();
    applySkin(appState.settings.skin);
    setHint('saveHint', '已恢复默认设置（监控目标与区服名单未改动）', false);
  });

  // 皮肤菜单（标题栏）：按钮开合面板，点击面板外收起
  $('btnSkin').addEventListener('click', (event) => {
    event.stopPropagation();
    const menu = $('skinMenu');
    if (menu.hidden) renderSkinMenu();
    menu.hidden = !menu.hidden;
  });

  document.addEventListener('click', (event) => {
    const menu = $('skinMenu');
    if (!menu || menu.hidden) return;
    if (event.target && event.target.closest && event.target.closest('.titlebar-tools')) return;
    menu.hidden = true;
  });

  $('btnClearLog').addEventListener('click', () => {
    appState.logs = [];
    renderLogs();
  });

  // 提醒方式：勾选即生效
  for (const [id, channel] of [
    ['ntSound', 'sound'],
    ['ntVoice', 'voice'],
    ['ntCornerPopup', 'cornerPopup'],
    ['ntTopmost', 'topmostPopup'],
  ]) {
    $(id).addEventListener('change', async () => {
      const enabled = $(id).checked;
      appState.settings.notify[channel] = enabled;
      const result = await api.invoke('notify:toggle', { channel, enabled });
      updateChannelInfo((result && result.channels) || currentEnabledChannels());
    });
  }

  $('setVoiceRate').addEventListener('input', () => {
    $('voiceRateText').textContent = $('setVoiceRate').value;
  });

  $('btnTestVoice').addEventListener('click', async () => {
    const button = $('btnTestVoice');
    button.disabled = true;
    button.textContent = '试听中…';
    try {
      const result = await api.invoke('notify:test-voice', {
        template: $('setVoiceTemplate').value,
        voiceName: $('selVoice').value,
        rate: Number($('setVoiceRate').value) || 0,
      });
      if (!result.ok) window.alert(`试听失败：${result.error}`);
    } finally {
      button.disabled = false;
      button.textContent = '试听';
    }
  });

  $('btnPreviewPopup').addEventListener('click', async () => {
    await api.invoke('notify:preview-popup', { sample: '这是一条预览' });
  });

  $('btnSaveSettings').addEventListener('click', async () => {
    const settings = collectSettings();
    appState.settings = settings;
    await api.invoke('settings:save', { settings, targets: appState.targets });
    const hint = $('saveHint');
    hint.textContent = '已保存';
    setTimeout(() => { hint.textContent = ''; }, 2000);
  });

  $('btnOpenLogDir').addEventListener('click', async () => {
    await api.invoke('app:open-log-dir');
  });

  $('btnVerifyServers').addEventListener('click', async () => {
    const button = $('btnVerifyServers');
    const hint = $('verifyHint');
    button.disabled = true;
    button.textContent = '校验中…';
    hint.textContent = '正在逐一探测，请稍候';
    try {
      const result = await api.invoke('serverlist:verify');
      appState.servers = result.servers || appState.servers;
      const bad = (result.results || []).filter((item) => item.checkResult !== 'ok');
      hint.textContent = bad.length
        ? `校验完成：${bad.length} 条疑似失效（${bad.map((item) => item.name).join('、')}）`
        : '校验完成：全部正常';
      renderServers();
    } finally {
      button.disabled = false;
      button.textContent = '一键名单校验';
    }
  });

  $('btnImportServers').addEventListener('click', async () => {
    const result = await api.invoke('serverlist:import');
    if (result.ok) {
      appState.servers = result.servers;
      renderRegionOptions();
      renderServers();
      $('verifyHint').textContent = `已导入 ${result.servers.length} 条`;
    } else if (result.error) {
      window.alert(`导入失败：${result.error}`);
    }
  });

  $('btnExportServers').addEventListener('click', async () => {
    const result = await api.invoke('serverlist:export');
    if (result.ok) $('verifyHint').textContent = `已导出到 ${result.filePath}`;
  });
}

// ------------------------------- 启动 -------------------------------

// ------------------------------- 皮肤 -------------------------------

/** 把皮肤设置解析成实际生效的皮肤（处理「跟随系统」） */
function resolveSkin(skin) {
  if (skin === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  // 早先这里写死成 `skin === 'light' ? 'light' : 'dark'`，
  // 导致新增的配色全被解析成深色 —— 表现出来就是「只有黑白两种」。
  // 正确做法：只要在 SKINS 清单里登记过就直接采用。
  return SKINS.some((item) => item.id === skin) ? skin : 'dark';
}

/** 应用皮肤：只切 html 上的 data-skin，具体配色全部由 CSS 变量决定 */
function applySkin(skin) {
  document.documentElement.dataset.skin = resolveSkin(skin);
  appState.skin = skin;
  updateSkinSwatch();
}

/** 当前皮肤设置（保留「跟随系统」这个原值，不解析） */
function currentSkinSetting() {
  return (appState.settings && appState.settings.skin) || 'dark';
}

/** 生成一个三色预览点 */
function buildSwatch(colors) {
  const box = document.createElement('span');
  box.className = 'skin-swatch';
  for (const color of colors) {
    const dot = document.createElement('i');
    dot.style.background = color;
    box.appendChild(dot);
  }
  return box;
}

/** 刷新标题栏按钮上的当前皮肤预览 */
function updateSkinSwatch() {
  const target = $('skinSwatch');
  if (!target) return;
  const skin = SKINS.find((item) => item.id === currentSkinSetting()) || SKINS[0];
  target.innerHTML = '';
  for (const color of skin.swatch) {
    const dot = document.createElement('i');
    dot.style.background = color;
    target.appendChild(dot);
  }
  target.title = skin.name;
}

/** 生成皮肤选择面板 */
function renderSkinMenu() {
  const menu = $('skinMenu');
  if (!menu) return;
  menu.innerHTML = '';

  const title = document.createElement('div');
  title.className = 'skin-menu-title';
  title.textContent = '更换皮肤';
  menu.appendChild(title);

  const current = currentSkinSetting();
  for (const skin of SKINS) {
    const option = document.createElement('button');
    option.className = skin.id === current ? 'skin-option active' : 'skin-option';
    option.append(buildSwatch(skin.swatch));

    const name = document.createElement('span');
    name.className = 'skin-name';
    name.textContent = skin.name;
    option.appendChild(name);

    if (skin.id === current) {
      const check = document.createElement('span');
      check.className = 'skin-check';
      check.textContent = '✓';
      option.appendChild(check);
    }

    option.addEventListener('click', () => { void changeSkin(skin.id); });
    menu.appendChild(option);
  }
}

/** 切换皮肤：即时生效并立即落盘，随后收起面板 */
async function changeSkin(skinId) {
  appState.settings.skin = skinId;
  applySkin(skinId);
  renderSkinMenu();
  const menu = $('skinMenu');
  if (menu) menu.hidden = true;
  await api.invoke('settings:save', { settings: appState.settings, targets: appState.targets });
}

// 页脚版本号：数值来自程序包 package.json（主进程 app.getVersion()），此处只做展示
function renderVersion(version) {
  const el = $('appVersion');
  if (!el) return;
  const text = version ? String(version) : '未知';
  el.textContent = `版本 ${text}`;
  el.title = `版本 ${text}（与程序包 package.json 一致）`;
}

async function boot() {
  if (!api) {
    // 浏览器预览模式：用内置模拟数据驱动界面，便于零依赖查看 Demo
    api = createMockApi();
    mountPreviewBanner();
  }

  const init = await api.invoke('app:get-init');
  renderVersion(init.version);
  appState.settings = init.settings;
  applySkin(init.settings.skin || 'dark');
  appState.targets = init.targets;
  appState.servers = init.servers;
  appState.logs = (init.logs || []).slice().reverse();

  renderRegionOptions();
  fillSettingsForm();
  renderServers();
  renderLogs();
  applyState(init.state);

  api.onState((payload) => applyState(payload));
  api.onLog((record) => appendLog(record));
  api.onTrayAction((payload) => {
    if (payload && payload.action === 'switch-target') {
      // 托盘切换了目标，刷新下拉
      const target = currentTarget();
      if (target) {
        $('selRegion').value = target.region;
        renderServerOptions();
      }
      renderServers();
    }
  });

  bindEvents();

  // 「跟随系统」时，系统深浅色变化要跟着切
  const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
  if (darkMedia.addEventListener) {
    darkMedia.addEventListener('change', () => {
      if (appState.settings && appState.settings.skin === 'system') applySkin('system');
    });
  }

  // 监控时长每秒刷新
  setInterval(() => {
    const state = appState.state;
    if (!state || !state.monitoring || !state.startedAt) {
      $('metricUptime').textContent = '—';
      return;
    }
    $('metricUptime').textContent = formatDuration(Math.floor((Date.now() - state.startedAt) / 1000));
  }, 1000);
}

// ============================================================================
// 浏览器预览模式
//
// 在浏览器里直接打开本页面（没有 Electron、没有 preload）时启用：
// 用内置模拟数据驱动整套界面与交互，便于零依赖查看 Demo 的界面效果。
//
// 重要说明：预览模式**不做任何真实网络请求**，所有探测结果都是模拟值；
// 右下角弹窗也只在页面内绘制卡片，不是真正的系统级窗口。
// 真实探测请运行 `npm start` 启动桌面程序。
// ============================================================================

// 与 src/main/config.js 的 DEFAULT_SERVERS 保持一致（预览模式无法 require，故此处复制）
const PREVIEW_SERVERS = [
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

// 与 src/main/config.js 的 DEFAULT_SETTINGS.settings 保持一致
const PREVIEW_SETTINGS = {
  probeTimeoutMs: 2500,
  dataWaitMs: 1200,
  intervalIdleMs: 10000,
  intervalMaintenanceMs: 3000,
  intervalOnlineMs: 30000,
  intervalNetErrorMs: 15000,
  stopOnOnline: true,
  skin: 'dark',
  onlineStreak: 2,
  offlineStreak: 3,
  maxConcurrent: 4,
  probeGapMs: 150,
  strictPacketCheck: false,
  protocolDriftAlert: true,
  baseline: { enabled: true, host: '223.5.5.5', port: 443, cacheMs: 10000 },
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
    template: '{server} 已开服',
    rate: 0,
    volume: 100,
  },
  maintenance: { enabled: true, days: [4], start: '04:00', end: '16:00', abnormalOfflineMs: 1800000 },
  repeatAlertMs: 0,
  autoStart: false,
  minimizeAction: 'tray',
  closeAction: 'quit',
  alwaysOnTop: false,
};

const PREVIEW_STATE_TEXT = { checking: '检测中', online: '已开服', maintenance: '维护中' };

// 预览模式下没有主进程可读 package.json，这里给出与 package.json 一致的版本号；
// scripts/check.js 会断言两者相同，避免预览与真实程序显示不同版本。
const PREVIEW_VERSION = '1.0.2';

function mountPreviewBanner() {
  // 刻意不插入顶部横幅：横幅会改变布局，使预览效果与真实程序界面不一致。
  // 改为在底部状态栏加一个低调标记，既如实标注数据来源，又不影响版式。
  // 同时给 body 打标记：预览时容器若比桌面窗口更窄，宁可横向滚动也不改变版式。
  document.body.classList.add('preview-mode');

  const info = document.querySelector('.footer-info');
  if (!info) return;
  const tag = document.createElement('span');
  tag.className = 'preview-tag';
  tag.textContent = '预览模式（模拟数据）';
  tag.title = '探测结果为模拟值；真实探测请运行 npm start 启动桌面程序';
  info.appendChild(tag);
}

function createMockApi() {
  const settings = JSON.parse(JSON.stringify(PREVIEW_SETTINGS));
  const servers = PREVIEW_SERVERS.map((item) => ({ ...item }));
  const targets = [{
    id: 'dx-dielianhua', region: '电信区', name: '蝶恋花', host: '109.244.61.112', port: 3724, monitoring: true,
  }];

  const logs = [];
  const stateListeners = new Set();
  const logListeners = new Set();

  let monitoring = false;
  let autoStopped = false;
  let startedAt = 0;
  let timer = null;
  let tick = 0;
  let onlineCount = 0;
  let offlineCount = 0;
  let serverState = 'checking';
  let latency = 0;

  function enabledChannelNames() {
    const list = [];
    if (settings.notify.sound) list.push('提示音');
    if (settings.notify.voice) list.push('中文语音');
    if (settings.notify.cornerPopup) list.push('右下角弹窗');
    if (settings.notify.topmostPopup) list.push('窗口置顶弹窗');
    return list;
  }

  function snapshot() {
    const online = serverState === 'online';
    return {
      state: serverState,
      displayState: serverState,
      stateText: PREVIEW_STATE_TEXT[serverState] || serverState,
      onlineCount,
      offlineCount,
      networkOk: true,
      lastResult: online ? 'online' : 'noResponse',
      lastLatencyMs: latency,
      lastCheckAt: Date.now(),
      lastPacketLength: online ? 44 : 0,
      lastDetail: online ? '' : '连接超时（模拟）',
    };
  }

  function statePayload() {
    // 与桌面程序保持一致：因开服自动停止后，仍显示「已开服」而不是退回「未监控」
    let primaryState = 'idle';
    if (monitoring || autoStopped) primaryState = serverState;

    return {
      monitoring,
      autoStopped,
      startedAt,
      networkOk: true,
      maintenanceActive: false,
      enabledChannels: enabledChannelNames(),
      primaryState,
      targets: targets.map((item) => ({
        ...item,
        monitoring: monitoring && item.monitoring !== false,
        snapshot: (monitoring || autoStopped) ? snapshot() : null,
      })),
    };
  }

  function emitState() {
    const payload = statePayload();
    for (const callback of stateListeners) {
      try { callback(payload); } catch (err) { /* 忽略单个订阅者的异常 */ }
    }
  }

  function emitLog(level, text) {
    const now = new Date();
    const record = {
      time: now.toISOString(),
      timeText: `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`,
      level,
      text,
    };
    logs.push(record);
    for (const callback of logListeners) {
      try { callback(record); } catch (err) { /* 忽略 */ }
    }
  }

  function playBeep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
      setTimeout(() => ctx.close(), 900);
    } catch (err) {
      // 浏览器可能因未发生用户交互而拒绝播放，忽略即可
    }
  }

  function speak(text) {
    try {
      if (!window.speechSynthesis) return;
      const utterance = new SpeechSynthesisUtterance(String(text));
      utterance.lang = 'zh-CN';
      utterance.rate = 1;
      window.speechSynthesis.speak(utterance);
    } catch (err) {
      // 忽略
    }
  }

  function showMockPopup() {
    let layer = document.querySelector('.mock-popup-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'mock-popup-layer';
      document.body.appendChild(layer);
    }
    const now = new Date();
    const card = document.createElement('div');
    card.className = 'mock-popup';

    const head = document.createElement('div');
    head.className = 'mock-head';
    const badge = document.createElement('span');
    badge.className = 'mock-badge';
    badge.textContent = '已开服';
    const hint = document.createElement('span');
    hint.textContent = '模拟弹窗';
    head.append(badge, hint);

    const server = document.createElement('div');
    server.className = 'mock-server';
    server.textContent = '蝶恋花';

    const meta = document.createElement('div');
    meta.className = 'mock-meta';
    const pingSpan = document.createElement('span');
    pingSpan.textContent = `登录网关延时 ${latency} 毫秒`;
    const timeSpan = document.createElement('span');
    timeSpan.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    meta.append(pingSpan, timeSpan);

    card.append(head, server, meta);
    layer.appendChild(card);

    const duration = Math.max(3000, Number(settings.notify.cornerPopupDurationMs) || 8000);
    setTimeout(() => card.remove(), duration);

    const maxStack = Math.max(1, Number(settings.notify.cornerPopupMaxStack) || 3);
    while (layer.childElementCount > maxStack) layer.removeChild(layer.firstChild);
  }

  function triggerAlert() {
    const picked = [];
    if (settings.notify.sound) { playBeep(); picked.push('提示音'); }
    if (settings.notify.voice) {
      // 与桌面程序一致：按播报模板渲染，默认只播报「已开服」
      const voiceText = String(settings.voice.template || '已开服')
        .replace(/\{server\}/g, '蝶恋花')
        .replace(/\{ping\}/g, String(latency));
      speak(voiceText);
      picked.push('中文语音');
    }
    if (settings.notify.cornerPopup) { showMockPopup(); picked.push('右下角弹窗'); }
    if (settings.notify.topmostPopup) picked.push('窗口置顶弹窗');

    if (picked.length === 0) {
      emitLog('info', '未启用任何提醒方式，本次开服仅记录日志（模拟）');
    } else {
      emitLog('info', `蝶恋花 开服提醒已执行：${picked.join('、')}（模拟）`);
    }
  }

  function scheduleNext() {
    if (!monitoring) return;
    if (timer) clearTimeout(timer);
    // 预览模式把节奏加快到 2 秒，方便快速看到状态翻转
    timer = setTimeout(runTick, 2000);
  }

  function runTick() {
    if (!monitoring) return;
    tick += 1;

    if (tick <= 3) {
      // 前 3 次模拟维护中
      offlineCount += 1;
      onlineCount = 0;
      serverState = offlineCount >= 3 ? 'maintenance' : 'checking';
      emitLog('info', `蝶恋花 探测结果 noResponse（连接超时，模拟第 ${tick} 次）`);
    } else {
      onlineCount += 1;
      offlineCount = 0;
      latency = 18 + Math.floor(Math.random() * 22);
      emitLog('info', `蝶恋花 探测结果 online（延时 ${latency} 毫秒，报文 44 字节）`);
      if (onlineCount >= 2 && serverState !== 'online') {
        const wasOffline = serverState === 'maintenance';
        serverState = 'online';
        if (wasOffline) {
          emitLog('state', `蝶恋花 已开服（登录网关延时 ${latency} 毫秒）`);
          triggerAlert();
        }
        // 与桌面程序一致：开服即停止，不依赖是否从「维护中」恢复过来
        if (settings.stopOnOnline === true) {
          monitoring = false;
          autoStopped = true;
          startedAt = 0;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          emitLog('info', '全部监控区服均已开服（蝶恋花），监控已自动停止');
        }
      }
    }

    emitState();
    scheduleNext();
  }

  async function invoke(channel, payload) {
    switch (channel) {
      case 'app:get-init':
        return {
          version: PREVIEW_VERSION,
          settings,
          targets,
          servers,
          state: statePayload(),
          logs: logs.slice(-100),
          channels: enabledChannelNames(),
        };

      case 'monitor:start':
        monitoring = true;
        autoStopped = false;
        startedAt = Date.now();
        tick = 0;
        onlineCount = 0;
        offlineCount = 0;
        serverState = 'checking';
        emitLog('info', '开始监控：蝶恋花（浏览器预览模式，模拟数据）');
        emitState();
        scheduleNext();
        return { ok: true, started: true, state: statePayload() };

      case 'monitor:stop':
        monitoring = false;
        startedAt = 0;
        if (timer) { clearTimeout(timer); timer = null; }
        emitLog('info', '已停止监控');
        emitState();
        return { ok: true, state: statePayload() };

      case 'monitor:probe-once':
        emitLog('info', '立即检测一次（模拟）：蝶恋花 探测结果 online，延时 22 毫秒，报文 44 字节');
        return { ok: true };

      case 'settings:save':
        if (payload && payload.settings) Object.assign(settings, payload.settings);
        if (payload && Array.isArray(payload.targets)) {
          targets.length = 0;
          targets.push(...payload.targets);
        }
        emitLog('info', '设置已保存（浏览器预览模式：仅保存在内存中，刷新即还原）');
        emitState();
        return { ok: true, settings, targets };

      case 'notify:toggle':
        settings.notify[payload.channel] = payload.enabled === true;
        emitLog(
          'info',
          enabledChannelNames().length
            ? `提醒方式已更新：${enabledChannelNames().join('、')}`
            : '提醒方式已全部关闭，开服时只会记录日志',
        );
        emitState();
        return { ok: true, channels: enabledChannelNames() };

      case 'notify:list-voices': {
        const collect = () => (window.speechSynthesis ? window.speechSynthesis.getVoices() : [])
          .filter((voice) => /^zh/i.test(voice.lang))
          .map((voice) => `${voice.name}（${voice.lang}）`);
        let voices = collect();
        if (voices.length === 0 && window.speechSynthesis) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          voices = collect();
        }
        return { ok: true, voices };
      }

      case 'notify:test-voice': {
        const template = (payload && payload.template) || settings.voice.template;
        speak(String(template).replace(/\{server\}/g, '蝶恋花').replace(/\{ping\}/g, '47'));
        emitLog('info', '语音试听（使用浏览器内置中文语音合成）');
        return { ok: true };
      }

      case 'notify:preview-popup':
        showMockPopup();
        emitLog('info', '已预览右下角弹窗（页面内模拟；真实程序为系统级弹窗）');
        return { ok: true };

      case 'serverlist:verify': {
        emitLog('info', `开始校验区服名单，共 ${servers.length} 条（模拟）`);
        const results = servers.map((item) => ({
          id: item.id,
          name: `${item.region}-${item.name}`,
          checkResult: item.checkResult || 'ok',
          latencyMs: item.latencyMs,
        }));
        const dead = results.filter((item) => item.checkResult !== 'ok');
        emitLog(
          'info',
          `名单校验完成（模拟）：正常 ${results.length - dead.length} 条`
          + `${dead.length ? `，疑似失效 ${dead.length} 条（${dead.map((item) => item.name).join('、')}）` : ''}`,
        );
        return { ok: true, results, servers };
      }

      case 'serverlist:save':
        return { ok: true, servers };

      case 'window:minimize':
      case 'window:close':
        emitLog('info', '窗口控制按钮只在桌面程序中生效（浏览器预览没有独立窗口）');
        return { ok: false, error: '浏览器预览模式不支持窗口控制' };

      case 'window:set-topmost':
        // 预览模式没有真实窗口可以置顶，但要返回成功，否则界面状态会误回滚
        return { ok: true, enabled: payload && payload.enabled === true };

      case 'app:pick-file':
        emitLog('info', '文件选择只在桌面程序中生效（浏览器预览无法打开系统对话框）');
        return { ok: false, error: '浏览器预览模式不支持文件选择' };

      case 'settings:reset':
        // 预览模式没有主进程确认框，直接返回预览用的默认设置
        emitLog('info', '预览模式：设置已恢复为默认值');
        return { ok: true, settings: JSON.parse(JSON.stringify(PREVIEW_SETTINGS)) };

      case 'serverlist:import':
      case 'serverlist:export':
        emitLog('warn', '浏览器预览模式不支持文件导入导出，请在桌面程序中使用');
        return { ok: false, error: '浏览器预览模式不支持文件操作' };

      case 'app:open-log-dir':
        emitLog('warn', '浏览器预览模式无法打开日志目录');
        return { ok: false };

      default:
        return { ok: false, error: `预览模式未实现的通道：${channel}` };
    }
  }

  return {
    invoke,
    onState(callback) { stateListeners.add(callback); return () => stateListeners.delete(callback); },
    onLog(callback) { logListeners.add(callback); return () => logListeners.delete(callback); },
    onTrayAction() { return () => {}; },
  };
}

boot().catch((err) => {
  const el = document.getElementById('statusText');
  if (el) el.textContent = `初始化失败：${err.message}`;
});
