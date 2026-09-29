'use strict';
// 配置兼容性单元测试：验证「用户已保存配置优先、升级只补字段」这条约定。

const test = require('node:test');
const assert = require('node:assert');

const {
  deepMergeDefaults,
  migrateSettings,
  DEFAULT_SETTINGS,
  DEFAULT_SERVERS,
  defaultTargets,
} = require('../src/main/config');

test('空配置时补齐全部默认字段', () => {
  const merged = deepMergeDefaults({}, DEFAULT_SETTINGS);
  assert.strictEqual(merged.settings.probeTimeoutMs, DEFAULT_SETTINGS.settings.probeTimeoutMs);
  assert.strictEqual(merged.settings.notify.cornerPopup, true);
  assert.strictEqual(merged.settings.voice.language, 'zh-CN');
  assert.deepStrictEqual(merged.settings.maintenance.days, [4]);
});

test('用户已设置的值不被默认值覆盖', () => {
  const user = {
    settings: {
      probeTimeoutMs: 9999,
      notify: { sound: false, cornerPopup: false },
      maintenance: { days: [1, 3, 5] },
    },
  };
  const merged = deepMergeDefaults(user, DEFAULT_SETTINGS);

  assert.strictEqual(merged.settings.probeTimeoutMs, 9999, '用户设置必须保留');
  assert.strictEqual(merged.settings.notify.sound, false);
  assert.strictEqual(merged.settings.notify.cornerPopup, false);
  assert.deepStrictEqual(merged.settings.maintenance.days, [1, 3, 5], '数组按用户值整体保留');
});

test('缺失字段用默认值补齐，已有字段不动', () => {
  const user = { settings: { voice: { rate: -3 } } };
  const merged = deepMergeDefaults(user, DEFAULT_SETTINGS);

  assert.strictEqual(merged.settings.voice.rate, -3, '用户设置保留');
  assert.strictEqual(merged.settings.voice.volume, DEFAULT_SETTINGS.settings.voice.volume, '缺失字段补齐');
  assert.strictEqual(merged.settings.voice.language, 'zh-CN');
  assert.ok(merged.settings.notify, '整块缺失的 notify 应补齐');
});

test('用户额外添加的字段不会被丢弃', () => {
  const user = { settings: { myCustomFlag: 'abc' } };
  const merged = deepMergeDefaults(user, DEFAULT_SETTINGS);
  assert.strictEqual(merged.settings.myCustomFlag, 'abc');
});

test('传入 null / undefined 时返回默认值的副本', () => {
  const merged = deepMergeDefaults(null, DEFAULT_SETTINGS);
  assert.strictEqual(merged.settings.probeTimeoutMs, DEFAULT_SETTINGS.settings.probeTimeoutMs);
  // 必须是副本，修改返回值不能污染默认值
  merged.settings.probeTimeoutMs = 1;
  assert.notStrictEqual(DEFAULT_SETTINGS.settings.probeTimeoutMs, 1);
});

test('内置区服库包含 15 条，且长安城被标记为停用', () => {
  assert.strictEqual(DEFAULT_SERVERS.length, 15);
  const changan = DEFAULT_SERVERS.find((item) => item.id === 'dx-changancheng');
  assert.ok(changan, '应包含长安城条目');
  assert.strictEqual(changan.enabled, false, '长安城实测超时，应默认停用');
  assert.strictEqual(changan.checkResult, 'timeout');
});

test('默认监控目标为蝶恋花（依据实测本机客户端连接的区服）', () => {
  const targets = defaultTargets();
  assert.strictEqual(targets.length, 1);
  assert.strictEqual(targets[0].id, 'dx-dielianhua');
  assert.strictEqual(targets[0].host, '109.244.61.112');
  assert.strictEqual(targets[0].port, 3724);
});

// ============ 迁移逻辑的回归测试 ============
//
// 背景：v1.0.2 打包时发现，migrateSettings 里写成 `raw.settings` 而 raw 可能是 null，
// 导致【首次运行（还没有配置文件）时主进程直接抛异常、程序起不来】。
// 这个缺陷在开发机上永远测不出来（开发机一直有配置文件），
// 只有全新安装的用户才会遇到——所以必须在这里锁死。

test('raw 为 null 时迁移不崩溃（首次运行场景）', () => {
  const merged = deepMergeDefaults({}, DEFAULT_SETTINGS);
  assert.doesNotThrow(() => migrateSettings(merged, null), 'raw 为 null 必须安全');
  assert.strictEqual(
    merged.settings.voice.template,
    DEFAULT_SETTINGS.settings.voice.template,
    'null 时不应改动任何值',
  );
});

test('raw 为 undefined 时迁移不崩溃', () => {
  const merged = deepMergeDefaults({}, DEFAULT_SETTINGS);
  assert.doesNotThrow(() => migrateSettings(merged, undefined));
});

test('raw 缺少 settings 段时迁移不崩溃', () => {
  const merged = deepMergeDefaults({}, DEFAULT_SETTINGS);
  assert.doesNotThrow(() => migrateSettings(merged, { version: 1 }), '只有 version 的配置文件也要安全');
});

test('旧的分钟字段换算为毫秒并删除旧字段', () => {
  const raw = {
    settings: {
      repeatAlertMinutes: 2,
      maintenance: { abnormalOfflineMinutes: 45 },
      voice: { template: '已开服' },
    },
  };
  const merged = deepMergeDefaults(raw, DEFAULT_SETTINGS);
  const changed = migrateSettings(merged, raw);

  assert.strictEqual(changed, true, '发生迁移时应返回 true 以便落盘');
  assert.strictEqual(merged.settings.repeatAlertMs, 120000, '2 分钟 → 120000 毫秒');
  assert.strictEqual(merged.settings.maintenance.abnormalOfflineMs, 2700000, '45 分钟 → 2700000 毫秒');
  assert.strictEqual(merged.settings.repeatAlertMinutes, undefined, '旧字段必须删除');
  assert.strictEqual(merged.settings.maintenance.abnormalOfflineMinutes, undefined);
});

test('旧的默认播报文案升级为「区服名 + 已开服」', () => {
  const raw = { settings: { voice: { template: '已开服' } } };
  const merged = deepMergeDefaults(raw, DEFAULT_SETTINGS);
  migrateSettings(merged, raw);
  assert.strictEqual(merged.settings.voice.template, '{server} 已开服');
});

test('用户自定义的播报文案不被迁移覆盖', () => {
  const raw = { settings: { voice: { template: '我的自定义播报' } } };
  const merged = deepMergeDefaults(raw, DEFAULT_SETTINGS);
  migrateSettings(merged, raw);
  assert.strictEqual(merged.settings.voice.template, '我的自定义播报', '用户已保存的配置优先');
});

test('没有需要迁移的内容时返回 false', () => {
  const raw = { settings: { voice: { template: '{server} 已开服' } } };
  const merged = deepMergeDefaults(raw, DEFAULT_SETTINGS);
  assert.strictEqual(migrateSettings(merged, raw), false);
});
