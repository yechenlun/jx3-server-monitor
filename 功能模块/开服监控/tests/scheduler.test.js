'use strict';
// 调度器纯函数单元测试：维护时段判断与探测间隔计算。

const test = require('node:test');
const assert = require('node:assert');

const { isMaintenanceNow, computeIntervalMs, parseHm } = require('../src/main/scheduler');
const { ServerState } = require('../src/main/state');

const MAINTENANCE = { enabled: true, days: [4], start: '04:00', end: '16:00' };

function at(dayOfWeek, hour, minute = 0) {
  // 2026-09-20 是周日，用它作为基准推算任意星期几
  const base = new Date(2026, 8, 20, hour, minute, 0); // 月份从 0 开始，8 = 九月
  const offset = dayOfWeek - base.getDay();
  return new Date(2026, 8, 20 + offset, hour, minute, 0);
}

test('parseHm 解析正常与异常输入', () => {
  assert.strictEqual(parseHm('04:00', -1), 240);
  assert.strictEqual(parseHm('16:30', -1), 990);
  assert.strictEqual(parseHm('', -1), -1);
  assert.strictEqual(parseHm('25:00', -1), -1);
  assert.strictEqual(parseHm('04:70', -1), -1);
});

test('维护时段未启用时恒为 false', () => {
  assert.strictEqual(isMaintenanceNow({ ...MAINTENANCE, enabled: false }, at(4, 10)), false);
});

test('维护时段内为 true，时段外为 false', () => {
  assert.strictEqual(isMaintenanceNow(MAINTENANCE, at(4, 4, 0)), true);
  assert.strictEqual(isMaintenanceNow(MAINTENANCE, at(4, 10, 30)), true);
  assert.strictEqual(isMaintenanceNow(MAINTENANCE, at(4, 15, 59)), true);
  assert.strictEqual(isMaintenanceNow(MAINTENANCE, at(4, 16, 0)), false);
  assert.strictEqual(isMaintenanceNow(MAINTENANCE, at(4, 3, 59)), false);
});

test('非维护日恒为 false', () => {
  assert.strictEqual(isMaintenanceNow(MAINTENANCE, at(3, 10)), false);
  assert.strictEqual(isMaintenanceNow(MAINTENANCE, at(5, 10)), false);
});

test('跨零点的维护时段正确处理', () => {
  const overnight = { enabled: true, days: [4], start: '23:00', end: '02:00' };
  assert.strictEqual(isMaintenanceNow(overnight, at(4, 23, 30)), true);
  assert.strictEqual(isMaintenanceNow(overnight, at(4, 1, 30)), true);
  assert.strictEqual(isMaintenanceNow(overnight, at(4, 12, 0)), false);
});

test('维护日为空数组时不限制星期', () => {
  const everyDay = { enabled: true, days: [], start: '04:00', end: '16:00' };
  assert.strictEqual(isMaintenanceNow(everyDay, at(1, 10)), true);
  assert.strictEqual(isMaintenanceNow(everyDay, at(7, 10)), true);
});

const SETTINGS = {
  intervalNetErrorMs: 15000,
  intervalOnlineMs: 30000,
  intervalMaintenanceMs: 3000,
  intervalIdleMs: 10000,
};

test('间隔计算：网络异常优先', () => {
  const interval = computeIntervalMs(SETTINGS, {
    networkOk: false,
    serverState: ServerState.ONLINE,
    maintenanceActive: true,
  });
  assert.strictEqual(interval, 15000);
});

test('间隔计算：已开服走保活间隔（未开启开服即停止）', () => {
  const interval = computeIntervalMs({ ...SETTINGS, stopOnOnline: false }, {
    networkOk: true,
    serverState: ServerState.ONLINE,
    maintenanceActive: false,
  });
  assert.strictEqual(interval, 30000);
});

test('开服即停止：stopOnOnline 为真时返回 0，不再排下一次探测', () => {
  const interval = computeIntervalMs({ ...SETTINGS, stopOnOnline: true }, {
    networkOk: true,
    serverState: ServerState.ONLINE,
    maintenanceActive: false,
  });
  assert.strictEqual(interval, 0);
});

test('开服即停止只对已开服生效，维护中仍按节奏探测', () => {
  assert.strictEqual(
    computeIntervalMs({ ...SETTINGS, stopOnOnline: true }, {
      networkOk: true,
      serverState: ServerState.MAINTENANCE,
      maintenanceActive: true,
    }),
    3000,
  );
  assert.strictEqual(
    computeIntervalMs({ ...SETTINGS, stopOnOnline: true }, {
      networkOk: true,
      serverState: ServerState.MAINTENANCE,
      maintenanceActive: false,
    }),
    10000,
  );
});

test('开服即停止不影响网络异常时的重试节奏', () => {
  const interval = computeIntervalMs({ ...SETTINGS, stopOnOnline: true }, {
    networkOk: false,
    serverState: ServerState.ONLINE,
    maintenanceActive: false,
  });
  assert.strictEqual(interval, 15000);
});

test('间隔计算：未开服时按是否处于维护时段取不同间隔', () => {
  assert.strictEqual(
    computeIntervalMs(SETTINGS, { networkOk: true, serverState: ServerState.MAINTENANCE, maintenanceActive: true }),
    3000,
  );
  assert.strictEqual(
    computeIntervalMs(SETTINGS, { networkOk: true, serverState: ServerState.MAINTENANCE, maintenanceActive: false }),
    10000,
  );
});

test('间隔计算：保活间隔为 0 时返回 0（表示暂停自动调度）', () => {
  const interval = computeIntervalMs({ ...SETTINGS, intervalOnlineMs: 0 }, {
    networkOk: true,
    serverState: ServerState.ONLINE,
    maintenanceActive: false,
  });
  assert.strictEqual(interval, 0);
});
