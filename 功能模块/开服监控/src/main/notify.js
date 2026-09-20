'use strict';
// 提醒分发：按勾选项把「已开服」事件分发到各提醒通道。
//
// 核心模型（设计文档 §4.6.1）：勾选才执行。
//   - 未勾选的通道完全不执行（不响、不播、不弹）；
//   - 全部未勾选时由界面提示「未启用任何提醒方式」；
//   - 各通道相互独立：任一通道抛错只记该通道的失败日志，不影响其它通道与监控主流程。

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { psQuote } = require('./voice');

// 提醒通道定义（顺序即界面展示顺序）
const CHANNELS = [
  { key: 'sound', label: '提示音' },
  { key: 'voice', label: '中文语音' },
  { key: 'cornerPopup', label: '右下角弹窗' },
  { key: 'topmostPopup', label: '窗口置顶弹窗' },
];

/** 渲染播报文本：把 {server} 与 {ping} 替换成实际值 */
function renderTemplate(template, data = {}) {
  return String(template == null ? '' : template)
    .replace(/\{server\}/g, data.server == null ? '' : String(data.server))
    .replace(/\{ping\}/g, data.ping == null ? '未知' : String(data.ping));
}

/** 返回当前被勾选的通道中文名数组 */
function enabledChannels(notify = {}) {
  return CHANNELS.filter((channel) => notify[channel.key] === true).map((channel) => channel.label);
}

class Notifier {
  /**
   * @param {object} deps
   * @param {()=>object} deps.getSettings
   * @param {object} deps.voice 语音模块
   * @param {object} deps.popup 右下角弹窗管理器
   * @param {object} deps.logger 日志
   * @param {string} deps.soundFile 提示音文件路径
   * @param {(payload:object)=>void} [deps.onTopmostPopup]
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * 触发一次「已开服」提醒。
   * @param {{server:string, ping:number|null, at:string, targetId:string}} payload
   * @returns {Promise<{executed:string[], failed:Array<{channel:string,error:string}>, skipped:boolean}>}
   */
  async alert(payload) {
    const settings = this.deps.getSettings() || {};
    const notify = settings.notify || {};
    const executed = [];
    const failed = [];

    const picked = CHANNELS.filter((channel) => notify[channel.key] === true);
    if (picked.length === 0) {
      // 全部未勾选：只记日志，不做任何打扰
      if (this.deps.logger) {
        this.deps.logger.info('未启用任何提醒方式，本次开服仅记录日志', { targetId: payload.targetId });
      }
      return { executed, failed, skipped: true };
    }

    for (const channel of picked) {
      try {
        await this._runChannel(channel.key, payload, settings);
        executed.push(channel.label);
      } catch (err) {
        const message = (err && err.message) || String(err);
        failed.push({ channel: channel.label, error: message });
        if (this.deps.logger) {
          this.deps.logger.warn(`${channel.label}提醒执行失败：${message}`, { targetId: payload.targetId });
        }
      }
    }

    return { executed, failed, skipped: false };
  }

  async _runChannel(key, payload, settings) {
    if (key === 'sound') {
      this._playSound();
      return;
    }
    if (key === 'voice') {
      const voiceOptions = settings.voice || {};
      const text = renderTemplate(voiceOptions.template, payload);
      const result = await this.deps.voice.speak(text, voiceOptions);
      if (!result.ok) throw new Error(result.error || '语音播报失败');
      return;
    }
    if (key === 'cornerPopup') {
      if (!this.deps.popup) throw new Error('弹窗模块未就绪');
      this.deps.popup.show(payload);
      return;
    }
    if (key === 'topmostPopup') {
      if (!this.deps.onTopmostPopup) throw new Error('置顶弹窗回调未注册');
      this.deps.onTopmostPopup(payload);
    }
  }

  /** 播放提示音：交给 PowerShell 的 SoundPlayer 异步播放，不阻塞主流程 */
  _playSound() {
    const file = this.deps.soundFile;
    if (!file || !fs.existsSync(file)) {
      throw new Error(`提示音文件不存在：${file || '(未配置)'}`);
    }
    const script = `(New-Object Media.SoundPlayer ${psQuote(file)}).PlaySync()`;
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore',
    });
    child.once('error', (err) => {
      if (this.deps.logger) this.deps.logger.warn(`提示音播放失败：${err.message}`);
    });
  }
}

module.exports = { CHANNELS, renderTemplate, enabledChannels, Notifier };
