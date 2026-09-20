'use strict';
// 探测引擎单元测试。
// 其中「假在线」用例对应设计文档 §9.2 的 T4，是本项目区别于参考程序的核心防护之一。

const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');

const {
  probeOnce, validatePacket, ProbeResult, MIN_PACKET_LEN, MAX_PACKET_LEN, OBSERVED_PACKET_LEN,
} = require('../src/main/probe');

/** 构造一段与实测结构一致的合法报文：首 2 字节小端 = 44 */
function legalPacket() {
  const buf = Buffer.alloc(OBSERVED_PACKET_LEN);
  buf.writeUInt16LE(OBSERVED_PACKET_LEN, 0);
  buf.writeUInt16LE(0x0020, 2);
  buf[4] = 0xaf;
  buf[5] = 0x10;
  buf[6] = 0x00;
  return buf;
}

function startServer(handler) {
  return new Promise((resolve) => {
    const server = net.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

/** 取一个确定没有被监听的端口 */
async function findClosedPort() {
  const { server, port } = await startServer(() => {});
  await closeServer(server);
  return port;
}

const FAST = { probeTimeoutMs: 700, dataWaitMs: 400 };

test('报文校验：44 字节合法报文通过', () => {
  const result = validatePacket(legalPacket());
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.declared, OBSERVED_PACKET_LEN);
});

test('报文校验：不足 4 字节不通过', () => {
  const result = validatePacket(Buffer.from([0x2c, 0x00]));
  assert.strictEqual(result.ok, false);
});

test('报文校验：长度字段超出区间不通过', () => {
  const tooSmall = Buffer.alloc(16);
  tooSmall.writeUInt16LE(MIN_PACKET_LEN - 1, 0);
  assert.strictEqual(validatePacket(tooSmall).ok, false);

  const tooBig = Buffer.alloc(16);
  tooBig.writeUInt16LE(MAX_PACKET_LEN + 1, 0);
  assert.strictEqual(validatePacket(tooBig).ok, false);
});

test('报文校验：长度字段声明大于实际收到（半包）不通过', () => {
  const partial = Buffer.alloc(10);
  partial.writeUInt16LE(44, 0);
  assert.strictEqual(validatePacket(partial).ok, false);
});

test('探测在线：服务器立即下发合法报文', async () => {
  const { server, port } = await startServer((socket) => socket.write(legalPacket()));
  try {
    const outcome = await probeOnce({ host: '127.0.0.1', port }, FAST);
    assert.strictEqual(outcome.result, ProbeResult.ONLINE);
    assert.strictEqual(outcome.packetLength, OBSERVED_PACKET_LEN);
    assert.ok(outcome.latencyMs >= 0);
  } finally {
    await closeServer(server);
  }
});

test('T4 假在线：只接受连接但不回数据，不得判为已开服', async () => {
  // 对应设计文档 §9.2 的 T4：维护期网关可能保持 TCP 监听但不放行
  const { server, port } = await startServer(() => { /* 故意不回任何数据 */ });
  try {
    const outcome = await probeOnce({ host: '127.0.0.1', port }, FAST);
    assert.strictEqual(outcome.result, ProbeResult.NO_RESPONSE);
    assert.notStrictEqual(outcome.result, ProbeResult.ONLINE);
    assert.strictEqual(outcome.packetLength, 0);
  } finally {
    await closeServer(server);
  }
});

test('收到数据但长度字段非法，不得判为已开服', async () => {
  const { server, port } = await startServer((socket) => {
    const bad = Buffer.alloc(20);
    bad.writeUInt16LE(9999, 0); // 超出合理上限
    socket.write(bad);
  });
  try {
    const outcome = await probeOnce({ host: '127.0.0.1', port }, FAST);
    assert.strictEqual(outcome.result, ProbeResult.NO_RESPONSE);
    assert.strictEqual(outcome.packetLength, 20);
  } finally {
    await closeServer(server);
  }
});

test('T3 连接被拒：判为离线', async () => {
  const port = await findClosedPort();
  const outcome = await probeOnce({ host: '127.0.0.1', port }, FAST);
  assert.strictEqual(outcome.result, ProbeResult.OFFLINE);
});

test('严格模式：报文长度不是 44 时不判在线', async () => {
  const { server, port } = await startServer((socket) => {
    const packet = Buffer.alloc(20);
    packet.writeUInt16LE(20, 0);
    socket.write(packet);
  });
  try {
    const outcome = await probeOnce({ host: '127.0.0.1', port }, { ...FAST, strictPacketCheck: true });
    assert.strictEqual(outcome.result, ProbeResult.NO_RESPONSE);
  } finally {
    await closeServer(server);
  }
});

test('探测不存在的地址：超时后判为无响应而非报错', async () => {
  // 192.0.2.0/24 是保留的测试网段，正常不会有人应答
  const outcome = await probeOnce({ host: '192.0.2.1', port: 3724 }, { probeTimeoutMs: 600, dataWaitMs: 300 });
  assert.strictEqual(outcome.result, ProbeResult.NO_RESPONSE);
});
