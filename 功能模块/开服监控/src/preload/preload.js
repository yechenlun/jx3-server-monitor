'use strict';
// 预加载脚本：通过 contextBridge 暴露白名单 API。
// contextIsolation 开启，渲染进程拿不到 Node 能力；所有通道均在此显式列出。

const { contextBridge, ipcRenderer } = require('electron');

// 允许渲染进程调用的通道白名单
const INVOKE_CHANNELS = [
  'app:get-init',
  'app:open-log-dir',
  'app:quit',
  'monitor:start',
  'monitor:stop',
  'monitor:probe-once',
  'serverlist:verify',
  'serverlist:save',
  'serverlist:import',
  'serverlist:export',
  'settings:save',
  'notify:toggle',
  'notify:list-voices',
  'notify:test-voice',
  'notify:preview-popup',
  'window:minimize',
  'window:close',
  'window:set-topmost',
  'app:pick-file',
  'settings:reset',
];

function subscribe(channel, callback) {
  const handler = (_event, data) => callback(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('monitorApi', {
  /** 调用主进程的白名单通道 */
  invoke(channel, payload) {
    if (!INVOKE_CHANNELS.includes(channel)) {
      return Promise.reject(new Error(`未授权的通道：${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },

  /** 主进程主动推送：状态更新 */
  onState(callback) {
    return subscribe('state:update', callback);
  },

  /** 主进程主动推送：事件日志 */
  onLog(callback) {
    return subscribe('event:log', callback);
  },

  /** 主进程主动推送：托盘菜单动作 */
  onTrayAction(callback) {
    return subscribe('tray:action', callback);
  },

  /** 右下角弹窗页面专用 */
  popup: {
    onData(callback) {
      return subscribe('popup:data', callback);
    },
    pauseTimer() {
      ipcRenderer.send('popup:pause-timer');
    },
    resumeTimer() {
      ipcRenderer.send('popup:resume-timer');
    },
    activate() {
      ipcRenderer.send('popup:activate');
    },
    close() {
      ipcRenderer.send('popup:close');
    },
  },
});
