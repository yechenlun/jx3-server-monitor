'use strict';
// 状态机与防抖：把连续的单次探测结果归并成稳定的监控状态。
// 本模块不引用任何 Electron API，只依赖 Node 内置模块，便于单元测试。

const { ProbeResult } = require('./probe');

// 区服状态
const ServerState = {
  CHECKING: 'checking',        // 检测中（尚未形成结论）
  ONLINE: 'online',            // 已开服
  MAINTENANCE: 'maintenance',  // 维护中
};

// 状态沿事件
const StateEvent = {
  OPENED: 'opened',              // 维护中 → 已开服（唯一触发强提醒的事件）
  CLOSED: 'closed',              // 已开服 → 维护中
  NET_ERROR: 'netError',         // 本机网络转为异常
  NET_RECOVERED: 'netRecovered', // 本机网络恢复
};

// 状态中文名（供界面与日志使用）
const STATE_TEXT = {
  checking: '检测中',
  online: '已开服',
  maintenance: '维护中',
};

class ServerStateMachine {
  /**
   * @param {{onlineStreak?:number, offlineStreak?:number}} options
   *   onlineStreak  连续多少次「在线」才判已开服（默认 2）
   *   offlineStreak 连续多少次「离线或无响应」才判维护中（默认 3）
   */
  constructor(options = {}) {
    this.onlineStreak = Number(options.onlineStreak) || 2;
    this.offlineStreak = Number(options.offlineStreak) || 3;
    this.reset();
  }

  reset() {
    this.state = ServerState.CHECKING;
    this.onlineCount = 0;
    this.offlineCount = 0;
    this.networkOk = true;
    this.lastResult = null;
    this.lastLatencyMs = 0;
    this.lastCheckAt = 0;
    this.lastPacketLength = 0;
    this.lastDetail = '';
  }

  /**
   * 应用一次探测结果。
   * @param {{result:string, latencyMs?:number, packetLength?:number, detail?:string}} outcome
   * @param {{at?:number, networkOk?:boolean}} meta networkOk=false 表示本轮本机网络异常
   * @returns {{state:string, events:string[], networkOk:boolean}}
   */
  apply(outcome, meta = {}) {
    const events = [];
    const at = meta.at || Date.now();
    this.lastCheckAt = at;

    // 本机网络异常：不改变区服状态，也不累计防抖计数
    if (meta.networkOk === false) {
      const wasOk = this.networkOk;
      this.networkOk = false;
      this.lastResult = ProbeResult.UNKNOWN;
      this.lastDetail = '本机网络异常，本轮不计入判定';
      if (wasOk) events.push(StateEvent.NET_ERROR);
      return { state: this.state, events, networkOk: this.networkOk };
    }

    if (!this.networkOk) {
      this.networkOk = true;
      events.push(StateEvent.NET_RECOVERED);
    }

    this.lastResult = outcome.result;
    if (typeof outcome.latencyMs === 'number') this.lastLatencyMs = outcome.latencyMs;
    if (typeof outcome.packetLength === 'number') this.lastPacketLength = outcome.packetLength;
    this.lastDetail = outcome.detail || '';

    if (outcome.result === ProbeResult.ONLINE) {
      this.onlineCount += 1;
      this.offlineCount = 0;
      if (this.onlineCount >= this.onlineStreak && this.state !== ServerState.ONLINE) {
        const previous = this.state;
        this.state = ServerState.ONLINE;
        if (previous === ServerState.MAINTENANCE) events.push(StateEvent.OPENED);
      }
    } else {
      // OFFLINE 与 NO_RESPONSE 都计入离线方向：
      // 维护期服务器通常是直接不收包（表现为超时）而非回 RST，
      // 若把超时排除在离线之外，将永远判不出「维护中」。
      this.offlineCount += 1;
      this.onlineCount = 0;
      if (this.offlineCount >= this.offlineStreak && this.state !== ServerState.MAINTENANCE) {
        const previous = this.state;
        this.state = ServerState.MAINTENANCE;
        if (previous === ServerState.ONLINE) events.push(StateEvent.CLOSED);
      }
    }

    return { state: this.state, events, networkOk: this.networkOk };
  }

  /** 当前对外展示用的状态：网络异常优先于区服状态 */
  displayState() {
    if (!this.networkOk) return 'netError';
    return this.state;
  }

  /** 状态快照，供界面与日志使用 */
  snapshot() {
    return {
      state: this.state,
      displayState: this.displayState(),
      stateText: this.networkOk ? (STATE_TEXT[this.state] || this.state) : '本机网络异常',
      onlineCount: this.onlineCount,
      offlineCount: this.offlineCount,
      networkOk: this.networkOk,
      lastResult: this.lastResult,
      lastLatencyMs: this.lastLatencyMs,
      lastCheckAt: this.lastCheckAt,
      lastPacketLength: this.lastPacketLength,
      lastDetail: this.lastDetail,
    };
  }
}

module.exports = {
  ServerState,
  StateEvent,
  STATE_TEXT,
  ServerStateMachine,
};
