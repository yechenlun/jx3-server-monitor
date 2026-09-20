'use strict';
// 探测引擎：对单个区服的登录网关端口做一次 TCP 连通性与报文校验。
// 本模块刻意不引用任何 Electron API，只依赖 Node 内置模块，便于单元测试，
// 也为将来并入 Proj_005 剑3按键助手预留边界。

const net = require('node:net');

// 单次探测结果。
// ONLINE / OFFLINE / NO_RESPONSE 由本模块产出；
// UNKNOWN 不由本模块产出，由调用方在「本机网络异常」时用于标记该轮。
const ProbeResult = {
  ONLINE: 'online',           // 连接成功且收到合法报文
  OFFLINE: 'offline',         // 连接被对端拒绝（RST）
  NO_RESPONSE: 'noResponse',  // 连接超时，或连上但未收到合法报文
  UNKNOWN: 'unknown',         // 本机网络异常（不计入防抖）
};

// 报文长度字段的合理区间。
// 下限取 8：长度字段本身占 2 字节，再小不可能是完整报文。
// 上限取 4096：实测报文 44 字节，留足余量同时挡住异常大值。
const MIN_PACKET_LEN = 8;
const MAX_PACKET_LEN = 4096;

// 实测的报文总长度，仅用于「严格模式」与协议漂移比对，不写死为判定条件。
const OBSERVED_PACKET_LEN = 44;

/**
 * 校验报文是否合法（默认宽松模式）。
 * 规则：已收字节数 >= 4；首 2 字节按小端解析出的长度落在合理区间；
 *       且已收字节数不少于该长度字段声明的长度（避免半包误判）。
 * @param {Buffer} buffer 已累积收到的字节
 * @returns {{ok:boolean, declared:number, reason:string}}
 */
function validatePacket(buffer) {
  if (!buffer || buffer.length < 4) {
    return { ok: false, declared: 0, reason: '已收字节不足 4 字节' };
  }
  const declared = buffer.readUInt16LE(0);
  if (declared < MIN_PACKET_LEN || declared > MAX_PACKET_LEN) {
    return {
      ok: false,
      declared,
      reason: `长度字段 ${declared} 超出合理区间 [${MIN_PACKET_LEN}, ${MAX_PACKET_LEN}]`,
    };
  }
  if (buffer.length < declared) {
    return {
      ok: false,
      declared,
      reason: `报文未收全（已收 ${buffer.length}，声明 ${declared}）`,
    };
  }
  return { ok: true, declared, reason: '' };
}

/**
 * 对单个目标执行一次探测。
 * @param {{host:string, port:number}} target 目标地址
 * @param {{probeTimeoutMs?:number, dataWaitMs?:number, strictPacketCheck?:boolean}} options 探测参数
 * @returns {Promise<{result:string, latencyMs:number, packetLength:number, packetHead:string, declaredLen:number, detail:string}>}
 */
function probeOnce(target, options = {}) {
  const host = target.host;
  const port = target.port;
  const probeTimeoutMs = Number(options.probeTimeoutMs) || 2500;
  const dataWaitMs = Number(options.dataWaitMs) || 1200;
  const strict = options.strictPacketCheck === true;

  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    let latencyMs = 0;
    let dataTimer = null;
    const chunks = [];
    const socket = new net.Socket();

    const finish = (result, detail) => {
      if (settled) return;
      settled = true;
      if (dataTimer) {
        clearTimeout(dataTimer);
        dataTimer = null;
      }
      socket.removeAllListeners();
      socket.destroy();

      const merged = Buffer.concat(chunks);
      const validation = merged.length >= 4 ? validatePacket(merged) : { declared: 0 };
      resolve({
        result,
        latencyMs: latencyMs || (Date.now() - startedAt),
        packetLength: merged.length,
        packetHead: merged.subarray(0, 4).toString('hex').toUpperCase(),
        declaredLen: validation.declared || 0,
        detail: detail || '',
      });
    };

    socket.setTimeout(probeTimeoutMs);

    socket.once('connect', () => {
      latencyMs = Date.now() - startedAt;
      // 连接已建立，改用「等待报文」的计时器
      socket.setTimeout(0);
      dataTimer = setTimeout(() => {
        const merged = Buffer.concat(chunks);
        finish(
          ProbeResult.NO_RESPONSE,
          merged.length > 0
            ? `已收到 ${merged.length} 字节但未通过报文校验`
            : `连接成功但 ${dataWaitMs} 毫秒内未收到报文`,
        );
      }, dataWaitMs);
    });

    socket.on('data', (buf) => {
      chunks.push(buf);
      const merged = Buffer.concat(chunks);
      if (merged.length < 4) return;

      if (strict) {
        if (merged.length >= OBSERVED_PACKET_LEN && merged.readUInt16LE(0) === OBSERVED_PACKET_LEN) {
          finish(ProbeResult.ONLINE, '');
        }
        return;
      }

      if (validatePacket(merged).ok) {
        finish(ProbeResult.ONLINE, '');
      }
    });

    socket.once('timeout', () => {
      finish(ProbeResult.NO_RESPONSE, `连接超时（${probeTimeoutMs} 毫秒无响应）`);
    });

    socket.once('error', (err) => {
      if (err && err.code === 'ECONNREFUSED') {
        finish(ProbeResult.OFFLINE, '连接被对端拒绝');
      } else {
        finish(ProbeResult.NO_RESPONSE, `连接失败：${(err && (err.code || err.message)) || '未知错误'}`);
      }
    });

    try {
      socket.connect(port, host);
    } catch (err) {
      finish(ProbeResult.NO_RESPONSE, `发起连接失败：${err.message}`);
    }
  });
}

/**
 * 只判断某个地址的 TCP 端口是否可连通（用于本机网络基准检查）。
 * 与探测目标的区别：不等待业务报文，只确认能建立连接。
 * @returns {Promise<boolean>}
 */
function checkTcpReachable(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();

    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));

    try {
      socket.connect(port, host);
    } catch (err) {
      finish(false);
    }
  });
}

module.exports = {
  ProbeResult,
  validatePacket,
  probeOnce,
  checkTcpReachable,
  MIN_PACKET_LEN,
  MAX_PACKET_LEN,
  OBSERVED_PACKET_LEN,
};
