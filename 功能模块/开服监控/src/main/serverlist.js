'use strict';
// 区服名单管理：读写、批量校验、导入导出。
// 批量校验会真实探测每个条目，用于发现「名单已过期」的情况。

const fs = require('node:fs');
const { probeOnce, ProbeResult } = require('./probe');
const { loadServers, saveServers } = require('./config');

/**
 * 对单个区服条目做一次存活校验。
 * @param {{host:string, port:number}} server
 * @param {object} settings
 */
async function verifyOne(server, settings) {
  const outcome = await probeOnce(
    { host: server.host, port: server.port || 3724 },
    {
      probeTimeoutMs: settings.probeTimeoutMs,
      dataWaitMs: settings.dataWaitMs,
      strictPacketCheck: settings.strictPacketCheck,
    },
  );

  let checkResult;
  if (outcome.result === ProbeResult.ONLINE) checkResult = 'ok';
  else if (outcome.result === ProbeResult.OFFLINE) checkResult = 'refused';
  else checkResult = 'timeout';

  return {
    id: server.id,
    name: `${server.region}-${server.name}`,
    host: server.host,
    port: server.port || 3724,
    checkResult,
    latencyMs: outcome.result === ProbeResult.ONLINE ? outcome.latencyMs : null,
    result: outcome.result,
    detail: outcome.detail,
  };
}

/**
 * 批量校验整个名单（并发受限）。
 * @param {Array} servers
 * @param {object} settings
 * @param {number} maxConcurrent
 * @returns {Promise<Array>}
 */
async function verifyAll(servers, settings, maxConcurrent = 4) {
  const list = Array.isArray(servers) ? servers.slice() : [];
  const results = new Array(list.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await verifyOne(list[index], settings);
    }
  };

  const workers = [];
  const limit = Math.max(1, Math.min(Number(maxConcurrent) || 4, list.length || 1));
  for (let i = 0; i < limit; i += 1) workers.push(worker());
  await Promise.all(workers);

  return results;
}

/** 把校验结果写回名单（更新 checkResult 与 latencyMs） */
function applyVerifyResults(servers, results) {
  const map = new Map(results.map((item) => [item.id, item]));
  const updated = servers.map((server) => {
    const hit = map.get(server.id);
    if (!hit) return server;
    return {
      ...server,
      checkResult: hit.checkResult,
      latencyMs: hit.latencyMs,
      lastCheck: new Date().toISOString().slice(0, 10),
    };
  });
  saveServers(updated);
  return updated;
}

/** 导出名单到指定文件 */
function exportServers(servers, filePath) {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    servers,
  };
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return filePath;
}

/**
 * 从文件导入名单。
 * 兼容两种结构：{servers:[...]} 或直接是数组。
 * 返回规范化后的数组；导入非法数据时抛错，由调用方提示用户。
 */
function importServers(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.servers) ? parsed.servers : null;
  if (!list) throw new Error('文件格式不正确：未找到 servers 数组');

  const normalized = [];
  for (const item of list) {
    if (!item || typeof item.host !== 'string' || !item.host.trim()) continue;
    const region = String(item.region || '未分区').trim();
    const name = String(item.name || item.host).trim();
    normalized.push({
      id: String(item.id || `${region}-${name}`).replace(/\s+/g, '-').toLowerCase(),
      region,
      name,
      host: item.host.trim(),
      port: Number(item.port) || 3724,
      enabled: item.enabled !== false,
      checkResult: item.checkResult || 'unknown',
      latencyMs: typeof item.latencyMs === 'number' ? item.latencyMs : null,
      remark: item.remark || '',
    });
  }
  if (normalized.length === 0) throw new Error('文件中没有可用的区服条目');
  saveServers(normalized);
  return normalized;
}

module.exports = {
  loadServers,
  saveServers,
  verifyOne,
  verifyAll,
  applyVerifyResults,
  exportServers,
  importServers,
};
