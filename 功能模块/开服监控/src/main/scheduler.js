'use strict';
// 调度器：按当前状态决定探测节奏，并对多目标做并发限流。
// 维护时段判断与探测间隔计算是纯函数，便于单元测试。

const { ServerState } = require('./state');

/** 把 "HH:MM" 解析成「当天第几分钟」；解析失败返回 fallback */
function parseHm(text, fallback) {
  const matched = /^(\d{1,2}):(\d{2})$/.exec(String(text == null ? '' : text).trim());
  if (!matched) return fallback;
  const hour = Number(matched[1]);
  const minute = Number(matched[2]);
  if (hour > 23 || minute > 59) return fallback;
  return hour * 60 + minute;
}

/**
 * 判断给定时刻是否落在维护时段内。
 * @param {{enabled:boolean, days:number[], start:string, end:string}} maintenance
 *        days 用 1=周一 … 7=周日
 * @param {Date} now
 * @returns {boolean}
 */
function isMaintenanceNow(maintenance, now = new Date()) {
  if (!maintenance || !maintenance.enabled) return false;

  const days = Array.isArray(maintenance.days) ? maintenance.days : [];
  // JS 的 getDay()：0=周日 … 6=周六
  const dayNumber = now.getDay() === 0 ? 7 : now.getDay();
  if (days.length > 0 && !days.includes(dayNumber)) return false;

  const minutes = now.getHours() * 60 + now.getMinutes();
  const start = parseHm(maintenance.start, 0);
  const end = parseHm(maintenance.end, 24 * 60);

  // 跨零点的时段（如 23:00–02:00）按两段处理
  if (end <= start) return minutes >= start || minutes < end;
  return minutes >= start && minutes < end;
}

/**
 * 计算下一次探测的间隔（毫秒）。返回 0 表示暂停调度（已开服且关闭了保活）。
 * @param {object} settings 配置的 settings 段
 * @param {{networkOk:boolean, serverState:string, maintenanceActive:boolean}} ctx
 * @returns {number}
 */
function computeIntervalMs(settings, ctx) {
  if (!ctx.networkOk) return Number(settings.intervalNetErrorMs) || 15000;
  if (ctx.serverState === ServerState.ONLINE) {
    // 开服即停止（默认行为）：返回 0 表示不再为该目标排下一次探测
    if (settings.stopOnOnline === true) return 0;
    return Number(settings.intervalOnlineMs) || 0;
  }
  return ctx.maintenanceActive
    ? (Number(settings.intervalMaintenanceMs) || 3000)
    : (Number(settings.intervalIdleMs) || 10000);
}

/**
 * 调度器：每个目标维护一条独立的定时链，互不阻塞。
 */
class Scheduler {
  /**
   * @param {object} deps
   * @param {(target:object)=>Promise<object>} deps.runProbe 执行一次探测，返回探测结果
   * @param {(target:object, outcome:object)=>void} deps.onOutcome 探测结果回调
   * @param {(targetId:string)=>{networkOk:boolean, serverState:string, maintenanceActive:boolean}} deps.getContext
   * @param {()=>object} deps.getSettings 取当前 settings
   * @param {(level:string, text:string)=>void} [deps.onLog]
   */
  constructor(deps) {
    this.deps = deps;
    this.entries = new Map();
    this.running = false;
  }

  get isRunning() {
    return this.running;
  }

  /** 开始监控给定的目标数组 */
  start(targets) {
    this.stop();
    this.running = true;
    for (const target of targets) {
      const entry = { target, timer: null, probing: false };
      this.entries.set(target.id, entry);
      this._scheduleNext(entry, 0);
    }
  }

  /** 停止全部监控 */
  stop() {
    this.running = false;
    for (const entry of this.entries.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.entries.clear();
  }

  /** 立即对某个目标探测一次（不改变调度节奏） */
  async probeNow(target) {
    const outcome = await this.deps.runProbe(target);
    this.deps.onOutcome(target, outcome);
    return outcome;
  }

  _scheduleNext(entry, delayMs) {
    if (!this.running) return;
    if (entry.timer) clearTimeout(entry.timer);
    const wait = Math.max(0, delayMs);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      this._run(entry).catch((err) => {
        if (this.deps.onLog) this.deps.onLog('error', `调度探测异常：${err.message}`);
      });
    }, wait);
    if (entry.timer.unref) entry.timer.unref();
  }

  async _run(entry) {
    if (!this.running || entry.probing) return;
    entry.probing = true;
    try {
      const outcome = await this.deps.runProbe(entry.target);
      this.deps.onOutcome(entry.target, outcome);
    } finally {
      entry.probing = false;
    }

    const ctx = this.deps.getContext(entry.target.id);
    const settings = this.deps.getSettings();
    const interval = computeIntervalMs(settings, ctx);
    if (interval <= 0) {
      // 已开服且关闭保活：本轮结束后不再自动调度
      if (this.deps.onLog) this.deps.onLog('info', '已开服且保活间隔为 0，暂停自动探测');
      return;
    }
    this._scheduleNext(entry, interval);
  }
}

module.exports = {
  parseHm,
  isMaintenanceNow,
  computeIntervalMs,
  Scheduler,
};
