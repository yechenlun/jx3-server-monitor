'use strict';
// 右下角弹窗：创建无边框、不抢焦点的信息卡片窗口。
//
// 关键约束（设计文档 §4.6.3）：
//   1. focusable: false + showInactive() —— 绝不抢占用户当前焦点；
//   2. 置顶级别用 'normal'（任务栏级），不用 'screen-saver'，
//      避免盖在全屏游戏之上干扰用户；
//   3. 位置固定在屏幕工作区右下角，避开任务栏；
//   4. 多区服并发时纵向堆叠，超过上限则关闭最早的一个。

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');

const POPUP_WIDTH = 320;
const POPUP_HEIGHT = 110;
const MARGIN = 16;   // 距工作区右边 / 下边的距离
const GAP = 8;       // 弹窗之间的纵向间距

class CornerPopupManager {
  /**
   * @param {object} deps
   * @param {()=>object} deps.getSettings 取当前 settings
   * @param {()=>void} [deps.onActivate] 用户点击弹窗时的回调（唤起主窗口）
   * @param {(level:string,text:string,extra?:object)=>void} [deps.onLog]
   */
  constructor(deps = {}) {
    this.deps = deps;
    this.items = []; // 每项：{ win, timer, targetId }
  }

  get count() {
    return this.items.length;
  }

  /**
   * 显示一个右下角弹窗。
   * @param {{server:string, ping:number|null, at:string, targetId:string}} payload
   */
  show(payload) {
    const settings = this.deps.getSettings ? this.deps.getSettings() : {};
    const notify = (settings && settings.notify) || {};
    const durationMs = Math.max(3000, Math.min(30000, Number(notify.cornerPopupDurationMs) || 8000));
    const maxStack = Math.max(1, Math.min(8, Number(notify.cornerPopupMaxStack) || 3));

    // 超出上限时先关掉最早的一个
    while (this.items.length >= maxStack) {
      const oldest = this.items.shift();
      this._destroy(oldest);
    }

    const display = this._pickDisplay(notify.cornerPopupMonitor);
    const win = new BrowserWindow({
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,          // 关键：不抢焦点
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#14161C',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    // 'normal' 表示任务栏级置顶，不会盖住全屏独占的游戏
    win.setAlwaysOnTop(true, 'normal');
    if (win.setVisibleOnAllWorkspaces) {
      try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false }); } catch (err) { /* 忽略 */ }
    }

    const item = { win, timer: null, targetId: payload.targetId, display, payload, shown: false };
    this.items.push(item);

    // 显示动作只执行一次；页面加载完成或兜底超时，谁先到算谁
    const reveal = () => {
      if (win.isDestroyed() || item.shown) return;
      item.shown = true;
      this._relayout();
      win.showInactive(); // 关键：不激活窗口地显示
      if (this.deps.onLog) {
        const ping = payload.ping == null ? '延时未知' : `${payload.ping} 毫秒`;
        this.deps.onLog('info', `右下角弹窗已显示：${payload.server}（${ping}）`);
      }
    };

    win.loadFile(path.join(__dirname, '..', 'popup', 'popup.html'));
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      win.webContents.send('popup:data', payload);
      reveal();
    });
    // 兜底：页面加载异常时也要把窗口显示出来，
    // 否则表现为「开服了但弹窗不出现」且无迹可循（原先只依赖 did-finish-load）
    setTimeout(reveal, 1200);

    win.on('closed', () => {
      const index = this.items.indexOf(item);
      if (index >= 0) this.items.splice(index, 1);
      this._relayout();
    });

    this._startTimer(item, durationMs);
    return item;
  }

  /** 悬停时暂停自动关闭（由弹窗页面通过 IPC 触发） */
  pauseTimer(win) {
    const item = this.items.find((entry) => entry.win === win);
    if (!item || !item.timer) return;
    clearTimeout(item.timer);
    item.timer = null;
  }

  /** 悬停结束，恢复自动关闭 */
  resumeTimer(win) {
    const item = this.items.find((entry) => entry.win === win);
    if (!item) return;
    const settings = this.deps.getSettings ? this.deps.getSettings() : {};
    const notify = (settings && settings.notify) || {};
    const durationMs = Math.max(3000, Math.min(30000, Number(notify.cornerPopupDurationMs) || 8000));
    this._startTimer(item, durationMs);
  }

  /** 点击弹窗：交给上层唤起主窗口 */
  activate(win) {
    const item = this.items.find((entry) => entry.win === win);
    const targetId = item ? item.targetId : null;
    if (this.deps.onActivate) this.deps.onActivate(targetId);
  }

  closeAll() {
    const list = this.items.slice();
    this.items.length = 0;
    for (const item of list) this._destroy(item);
  }

  _startTimer(item, durationMs) {
    if (item.timer) clearTimeout(item.timer);
    item.timer = setTimeout(() => {
      item.timer = null;
      this._destroy(item);
    }, durationMs);
  }

  _destroy(item) {
    if (item.timer) {
      clearTimeout(item.timer);
      item.timer = null;
    }
    if (item.win && !item.win.isDestroyed()) {
      item.win.destroy();
    }
    const index = this.items.indexOf(item);
    if (index >= 0) this.items.splice(index, 1);
    this._relayout();
  }

  _pickDisplay(monitorSetting) {
    try {
      if (monitorSetting && monitorSetting !== 'primary') {
        const wanted = Number(monitorSetting);
        const all = screen.getAllDisplays();
        const found = all.find((d) => d.id === wanted);
        if (found) return found;
      }
      return screen.getPrimaryDisplay();
    } catch (err) {
      return null;
    }
  }

  /** 重新计算每个弹窗的位置（右下角向上堆叠） */
  _relayout() {
    const alive = this.items.filter((item) => item.win && !item.win.isDestroyed());
    const primary = (() => {
      try { return screen.getPrimaryDisplay(); } catch (err) { return null; }
    })();

    // 最新的排在最下面：数组末尾离底边最近
    for (let i = 0; i < alive.length; i += 1) {
      const item = alive[i];
      const display = item.display || primary;
      if (!display) continue;
      const work = display.workArea;
      const fromBottom = alive.length - 1 - i;
      const x = Math.round(work.x + work.width - POPUP_WIDTH - MARGIN);
      const y = Math.round(work.y + work.height - MARGIN - POPUP_HEIGHT - fromBottom * (POPUP_HEIGHT + GAP));
      try {
        item.win.setBounds({ x, y, width: POPUP_WIDTH, height: POPUP_HEIGHT });
      } catch (err) {
        // 窗口可能已销毁，忽略
      }
    }
  }
}

module.exports = { CornerPopupManager, POPUP_WIDTH, POPUP_HEIGHT, MARGIN, GAP };
