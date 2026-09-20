'use strict';
// 日志：按天写入 JSON Lines 文件，同时保留最近若干条在内存中供界面显示。

const fs = require('node:fs');
const path = require('node:path');
const { LOG_DIR, ensureDirs } = require('./config');

const KEEP_DAYS = 30;          // 日志保留天数
const MEMORY_LIMIT = 500;      // 内存中保留的最近条数（供界面展示）

function pad2(value) {
  return String(value).padStart(2, '0');
}

function dateStamp(date = new Date()) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

function timeText(iso) {
  const date = new Date(iso);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

class Logger {
  constructor() {
    ensureDirs();
    this.records = [];
    this.listeners = new Set();
    this.currentStamp = dateStamp();
    this.stream = null;
    this._openStream();
    this._cleanupOldLogs();
  }

  _openStream() {
    const file = path.join(LOG_DIR, `${this.currentStamp}_开服监控.log`);
    this.stream = fs.createWriteStream(file, { flags: 'a', encoding: 'utf8' });
    this.stream.on('error', () => {
      // 日志写失败不得影响主流程
      this.stream = null;
    });
  }

  _cleanupOldLogs() {
    try {
      const deadline = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
      for (const name of fs.readdirSync(LOG_DIR)) {
        if (!name.endsWith('_开服监控.log')) continue;
        const full = path.join(LOG_DIR, name);
        const stat = fs.statSync(full);
        if (stat.mtimeMs < deadline) fs.unlinkSync(full);
      }
    } catch (err) {
      // 清理失败只忽略，不影响启动
    }
  }

  /** 订阅日志（界面用） */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * 写一条日志。
   * @param {'info'|'warn'|'error'|'state'} level
   * @param {string} text 中文描述
   * @param {object} [extra] 附加字段（如 targetId、state、latencyMs）
   */
  write(level, text, extra = {}) {
    const now = new Date();
    const stamp = dateStamp(now);
    // 跨天时切换日志文件
    if (stamp !== this.currentStamp) {
      this.currentStamp = stamp;
      if (this.stream) this.stream.end();
      this._openStream();
      this._cleanupOldLogs();
    }

    const record = {
      time: now.toISOString(),
      timeText: timeText(now.toISOString()),
      level,
      text,
      ...extra,
    };

    this.records.push(record);
    if (this.records.length > MEMORY_LIMIT) this.records.splice(0, this.records.length - MEMORY_LIMIT);

    if (this.stream) {
      try {
        this.stream.write(`${JSON.stringify(record)}\n`);
      } catch (err) {
        this.stream = null;
      }
    }

    for (const listener of this.listeners) {
      try {
        listener(record);
      } catch (err) {
        // 单个订阅者出错不影响其它订阅者
      }
    }

    return record;
  }

  info(text, extra) { return this.write('info', text, extra); }
  warn(text, extra) { return this.write('warn', text, extra); }
  error(text, extra) { return this.write('error', text, extra); }
  state(text, extra) { return this.write('state', text, extra); }

  recent() {
    return this.records.slice();
  }

  close() {
    if (this.stream) {
      this.stream.end();
      this.stream = null;
    }
  }
}

module.exports = { Logger, dateStamp, timeText, KEEP_DAYS };
