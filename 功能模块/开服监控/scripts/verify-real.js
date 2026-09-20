'use strict';
// 实测验证：对真实剑网三区服执行一次探测，核对判定结果是否符合预期。
// 需要联网；不属于单元测试，按需单独运行。
// 用法：node scripts/verify-real.js

const { probeOnce, ProbeResult } = require('../src/main/probe');
const { DEFAULT_SETTINGS } = require('../src/main/config');

// 期望值：
//   online    期望判为已开服（在线）
//   notOnline 期望不判为已开服（离线或无响应）
const TARGETS = [
  { name: '电信区-蝶恋花', host: '109.244.61.112', expect: 'online' },
  { name: '双线区-天鹅坪', host: '109.244.62.129', expect: 'online' },
  { name: '电信区-长安城（实测疑似已合并）', host: '109.244.61.52', expect: 'notOnline' },
  { name: '保留测试网段（必然不可达）', host: '192.0.2.1', expect: 'notOnline' },
];

const RESULT_TEXT = {
  online: '已开服',
  offline: '离线（连接被拒）',
  noResponse: '无响应（超时或无报文）',
  unknown: '未知',
};

async function main() {
  const settings = DEFAULT_SETTINGS.settings;
  process.stdout.write('对真实剑网三登录网关执行探测（端口 3724）\n');
  process.stdout.write(`命中判定条件：连上且收到合法报文（长度字段 ∈ [8, 4096]）\n\n`);

  let failed = 0;

  for (const target of TARGETS) {
    const outcome = await probeOnce(
      { host: target.host, port: 3724 },
      {
        probeTimeoutMs: settings.probeTimeoutMs,
        dataWaitMs: settings.dataWaitMs,
        strictPacketCheck: settings.strictPacketCheck,
      },
    );

    const isOnline = outcome.result === ProbeResult.ONLINE;
    const ok = target.expect === 'online' ? isOnline : !isOnline;
    if (!ok) failed += 1;

    process.stdout.write(
      `${ok ? '[符合预期]' : '[不符合预期]'} ${target.name}\n`
      + `            地址 ${target.host}:3724\n`
      + `            判定 ${RESULT_TEXT[outcome.result] || outcome.result}`
      + `，延时 ${outcome.latencyMs} 毫秒`
      + `，报文 ${outcome.packetLength} 字节`
      + `${outcome.packetHead ? `，首 4 字节 ${outcome.packetHead}` : ''}\n`
      + `${outcome.detail ? `            说明 ${outcome.detail}\n` : ''}\n`,
    );
  }

  process.stdout.write(`共 ${TARGETS.length} 项，不符合预期 ${failed} 项\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stderr.write(`实测验证异常：${err.message}\n`);
  process.exit(1);
});
