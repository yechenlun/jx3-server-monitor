'use strict';
// 状态机与防抖单元测试。

const test = require('node:test');
const assert = require('node:assert');

const { ServerStateMachine, ServerState, StateEvent } = require('../src/main/state');
const { ProbeResult } = require('../src/main/probe');

const ONLINE = { result: ProbeResult.ONLINE, latencyMs: 45, packetLength: 44 };
const OFFLINE = { result: ProbeResult.OFFLINE, detail: '连接被对端拒绝' };
const TIMEOUT = { result: ProbeResult.NO_RESPONSE, detail: '连接超时' };

test('初始状态为检测中', () => {
  const machine = new ServerStateMachine({});
  assert.strictEqual(machine.state, ServerState.CHECKING);
  assert.strictEqual(machine.networkOk, true);
});

test('连续 2 次在线才判已开服', () => {
  const machine = new ServerStateMachine({ onlineStreak: 2, offlineStreak: 3 });
  machine.apply(ONLINE, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.CHECKING, '第 1 次在线不应立即判开服');

  const result = machine.apply(ONLINE, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.ONLINE);
  // 从「检测中」直接进入「已开服」不触发 OPENED（OPENED 专指维护中→已开服）
  assert.deepStrictEqual(result.events, []);
});

test('连续 3 次超时判维护中，且超时计入离线方向', () => {
  const machine = new ServerStateMachine({ onlineStreak: 2, offlineStreak: 3 });
  machine.apply(TIMEOUT, { networkOk: true });
  machine.apply(TIMEOUT, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.CHECKING, '第 2 次超时还不应翻转');

  machine.apply(TIMEOUT, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.MAINTENANCE);
});

test('离线与超时混合计数，累计到阈值即翻转', () => {
  const machine = new ServerStateMachine({ onlineStreak: 2, offlineStreak: 3 });
  machine.apply(OFFLINE, { networkOk: true });
  machine.apply(TIMEOUT, { networkOk: true });
  machine.apply(OFFLINE, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.MAINTENANCE);
});

test('维护中转为已开服时产生 OPENED 事件（唯一强提醒事件）', () => {
  const machine = new ServerStateMachine({ onlineStreak: 2, offlineStreak: 3 });
  for (let i = 0; i < 3; i += 1) machine.apply(TIMEOUT, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.MAINTENANCE);

  machine.apply(ONLINE, { networkOk: true });
  const result = machine.apply(ONLINE, { networkOk: true });

  assert.strictEqual(machine.state, ServerState.ONLINE);
  assert.ok(result.events.includes(StateEvent.OPENED));
});

test('已开服转为维护中时产生 CLOSED 事件', () => {
  const machine = new ServerStateMachine({ onlineStreak: 2, offlineStreak: 3 });
  machine.apply(ONLINE, { networkOk: true });
  machine.apply(ONLINE, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.ONLINE);

  machine.apply(TIMEOUT, { networkOk: true });
  machine.apply(TIMEOUT, { networkOk: true });
  const result = machine.apply(TIMEOUT, { networkOk: true });

  assert.strictEqual(machine.state, ServerState.MAINTENANCE);
  assert.ok(result.events.includes(StateEvent.CLOSED));
});

test('本机网络异常：不改变区服状态、不累计防抖计数', () => {
  const machine = new ServerStateMachine({ onlineStreak: 2, offlineStreak: 3 });
  machine.apply(ONLINE, { networkOk: true });
  machine.apply(ONLINE, { networkOk: true });
  assert.strictEqual(machine.state, ServerState.ONLINE);

  // 连续 10 次网络异常
  for (let i = 0; i < 10; i += 1) {
    machine.apply({ result: ProbeResult.UNKNOWN }, { networkOk: false });
  }

  assert.strictEqual(machine.state, ServerState.ONLINE, '网络异常期间区服状态必须保持不变');
  assert.strictEqual(machine.networkOk, false);
  assert.strictEqual(machine.displayState(), 'netError');
  assert.strictEqual(machine.onlineCount, 2, '防抖计数不应被网络异常清零');
});

test('网络恢复后发出 NET_RECOVERED 事件并继续判定', () => {
  const machine = new ServerStateMachine({ onlineStreak: 2, offlineStreak: 3 });
  machine.apply({}, { networkOk: false });
  assert.strictEqual(machine.networkOk, false);

  const result = machine.apply(TIMEOUT, { networkOk: true });
  assert.strictEqual(machine.networkOk, true);
  assert.ok(result.events.includes(StateEvent.NET_RECOVERED));
});

test('快照包含界面需要的字段', () => {
  const machine = new ServerStateMachine({});
  machine.apply(ONLINE, { networkOk: true });
  const snapshot = machine.snapshot();
  for (const key of ['state', 'displayState', 'stateText', 'onlineCount', 'offlineCount', 'networkOk', 'lastLatencyMs']) {
    assert.ok(key in snapshot, `快照应包含字段 ${key}`);
  }
  assert.strictEqual(snapshot.lastLatencyMs, 45);
});
