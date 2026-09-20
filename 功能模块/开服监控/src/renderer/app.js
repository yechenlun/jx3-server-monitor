'use strict';
// 主窗口渲染进程逻辑：只通过 preload 暴露的白名单通道与主进程通信。

const api = window.monitorApi;

// 状态展示配置（颜色与设计文档 §2.5 一致）
const STATUS_STYLE = {
  idle: { color: '#8A8A8A', text: '未监控', sub: '选择区服后点击「开始监控」' },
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

  const target = currentTarget();
  if (target && list.some((server) => server.id === target.id)) {
    select.value = target.id;
  } else if (list.length > 0) {
    select.value = list[0].id;
  }
  updateTargetIp();
}

function findServer(id) {
  return appState.servers.find((server) => server.id === id) || null;
}

function updateTargetIp() {
  const server = findServer($('selServer').value);
  $('targetIp').textContent = server ? `IP ${server.host}:${server.port}` : '—';
}

// ------------------------------- 状态渲染 -------------------------------

function applyState(payload) {
  appState.state = payload;
  const primary = payload.targets.find((item) => item.monitoring) || payload.targets[0] || null;
  const snapshot = primary ? primary.snapshot : null;

  const displayKey = payload.monitoring ? (snapshot ? snapshot.displayState : 'checking') : 'idle';
  const style = STATUS_STYLE[displayKey] || STATUS_STYLE.idle;

  $('statusDot').style.background = style.color;
  $('statusText').style.color = style.color;
  $('statusText').textContent = style.text;
  $('statusSub').textContent = payload.monitoring && payload.maintenanceActive
    ? `${style.sub}（当前处于维护时段）`
    : style.sub;

  $('metricLatency').textContent = snapshot && snapshot.lastLatencyMs ? `${snapshot.lastLatencyMs} ms` : '—';
  $('metricLastCheck').textContent = snapshot && snapshot.lastCheckAt ? formatClock(snapshot.lastCheckAt) : '—';
  $('metricStreak').textContent = snapshot
    ? `${snapshot.onlineCount} / ${snapshot.offlineCount}`
    : '—';

  if (primary) appState.selectedTargetId = primary.id;

  $('btnStart').disabled = payload.monitoring;
  $('btnStop').disabled = !payload.monitoring;

  const settings = appState.settings || {};
  const interval = payload.maintenanceActive
    ? settings.intervalMaintenanceMs
    : settings.intervalIdleMs;
  $('intervalInfo').textContent = payload.monitoring
    ? `轮询 ${Math.round(interval / 1000)} 秒`
    : '轮询 —';

  updateChannelInfo(payload.enabledChannels || []);
}

function updateChannelInfo(channels) {
  $('channelInfo').textContent = channels.length
    ? `提醒 ${channels.join(' / ')}`
    : '提醒 未启用';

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

  $('setProbeTimeout').value = settings.probeTimeoutMs;
  $('setDataWait').value = settings.dataWaitMs;
  $('setMaxConcurrent').value = settings.maxConcurrent;
  $('setStrictPacket').checked = settings.strictPacketCheck === true;
  $('setDriftAlert').checked = settings.protocolDriftAlert !== false;
  $('setBaselineHost').value = baseline.host || '';
  $('setBaselinePort').value = baseline.port || 443;

  $('setIntervalMaintenance').value = settings.intervalMaintenanceMs;
  $('setIntervalIdle').value = settings.intervalIdleMs;
  $('setIntervalOnline').value = settings.intervalOnlineMs;
  $('setIntervalNetError').value = settings.intervalNetErrorMs;

  $('ntSound').checked = notify.sound === true;
  $('ntVoice').checked = notify.voice === true;
  $('ntCornerPopup').checked = notify.cornerPopup === true;
  $('ntTopmost').checked = notify.topmostPopup === true;
  $('ntLaunchGame').checked = notify.launchGame === true;
  $('setPopupDuration').value = notify.cornerPopupDurationMs;
  $('setPopupStack').value = notify.cornerPopupMaxStack;
  $('setGamePath').value = notify.gamePath || '';
  $('setRepeatAlert').value = settings.repeatAlertMinutes == null ? 0 : settings.repeatAlertMinutes;

  $('setVoiceTemplate').value = voice.template || '';
  $('setVoiceRate').value = voice.rate == null ? 0 : voice.rate;
  $('voiceRateText').textContent = String(voice.rate == null ? 0 : voice.rate);

  $('setMaintEnabled').checked = maintenance.enabled === true;
  $('setMaintStart').value = maintenance.start || '04:00';
  $('setMaintEnd').value = maintenance.end || '16:00';
  $('setMaintAbnormal').value = maintenance.abnormalOfflineMinutes;

  $('setCloseToTray').checked = settings.closeToTray !== false;
  $('setAutoStart').checked = settings.autoStart === true;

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
  base.probeTimeoutMs = Number($('setProbeTimeout').value) || 2500;
  base.dataWaitMs = Number($('setDataWait').value) || 1200;
  base.maxConcurrent = Number($('setMaxConcurrent').value) || 4;
  base.strictPacketCheck = $('setStrictPacket').checked;
  base.protocolDriftAlert = $('setDriftAlert').checked;
  base.baseline = {
    enabled: true,
    host: $('setBaselineHost').value.trim(),
    port: Number($('setBaselinePort').value) || 443,
    cacheMs: (base.baseline && base.baseline.cacheMs) || 10000,
  };

  base.intervalMaintenanceMs = Number($('setIntervalMaintenance').value) || 3000;
  base.intervalIdleMs = Number($('setIntervalIdle').value) || 10000;
  base.intervalOnlineMs = Number($('setIntervalOnline').value) || 0;
  base.intervalNetErrorMs = Number($('setIntervalNetError').value) || 15000;

  base.notify = {
    ...(base.notify || {}),
    sound: $('ntSound').checked,
    voice: $('ntVoice').checked,
    cornerPopup: $('ntCornerPopup').checked,
    cornerPopupDurationMs: Number($('setPopupDuration').value) || 8000,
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
    abnormalOfflineMinutes: Number($('setMaintAbnormal').value) || 30,
  };

  base.closeToTray = $('setCloseToTray').checked;
  base.autoStart = $('setAutoStart').checked;
  base.repeatAlertMinutes = Number($('setRepeatAlert').value) || 0;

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

    const tdName = document.createElement('td');
    tdName.textContent = server.enabled === false ? `${server.name}（已停用）` : server.name;

    const tdHost = document.createElement('td');
    tdHost.textContent = server.host;

    const tdPort = document.createElement('td');
    tdPort.textContent = String(server.port || 3724);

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
  $('selServer').addEventListener('change', updateTargetIp);

  $('btnStart').addEventListener('click', async () => {
    const server = findServer($('selServer').value);
    if (!server) return;
    appState.targets = [{
      id: server.id,
      region: server.region,
      name: server.name,
      host: server.host,
      port: server.port,
      monitoring: true,
    }];
    renderServers();
    await api.invoke('monitor:start', { targetIds: [server.id] });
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

async function boot() {
  if (!api) {
    $('statusText').textContent = '预加载脚本未就绪';
    $('statusSub').textContent = '无法与主进程通信，请检查 preload 配置';
    return;
  }

  const init = await api.invoke('app:get-init');
  appState.settings = init.settings;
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

boot().catch((err) => {
  const el = document.getElementById('statusText');
  if (el) el.textContent = `初始化失败：${err.message}`;
});
