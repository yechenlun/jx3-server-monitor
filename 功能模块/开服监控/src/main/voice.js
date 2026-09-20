'use strict';
// 中文语音合成：把播报文本交给 Windows 语音引擎朗读。
//
// Demo 阶段的实现说明（如实记录）：
//   设计文档规划「WinRT 优先、SAPI 回退」，但 WinRT 的 SpeechSynthesizer
//   从 Node 调用需要额外的 WinRT 绑定层；Demo 阶段先落地 SAPI（System.Speech），
//   它是 Windows 自带组件、支持 zh-CN 发音人、语速与音量，足够验证功能。
//   engine 配置项保留，winrt 分支在正式版实现。
//
// 异常隔离要求（设计文档 §4.6.4）：本模块任何失败只返回错误信息，绝不抛到调用方，
// 以免阻断监控主流程与其它提醒通道。

const { execFile, spawn } = require('node:child_process');

const PS_ARGS = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command'];

function clamp(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/** 转义 PowerShell 单引号字符串：内部的单引号需要写成两个 */
function psQuote(text) {
  return `'${String(text == null ? '' : text).replace(/'/g, "''")}'`;
}

/**
 * 列出系统已安装的中文发音人。
 * @returns {Promise<string[]>} 失败时返回空数组
 */
function listChineseVoices() {
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    "$s.GetInstalledVoices() | ForEach-Object { if ($_.VoiceInfo.Culture.Name -like 'zh*') { $_.VoiceInfo.Name } }",
  ].join('; ');

  return new Promise((resolve) => {
    execFile('powershell', PS_ARGS.concat([script]), { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) {
        resolve([]);
        return;
      }
      const list = String(stdout || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      resolve(list);
    });
  });
}

/**
 * 朗读一段文本（不等待朗读结束，朗读在独立进程中进行）。
 * @param {string} text 已渲染好的中文文本
 * @param {{voiceName?:string, rate?:number, volume?:number}} options
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
function speak(text, options = {}) {
  return new Promise((resolve) => {
    const content = String(text == null ? '' : text).trim();
    if (!content) {
      resolve({ ok: false, error: '播报文本为空' });
      return;
    }

    const rate = clamp(options.rate, -10, 10, 0);
    const volume = clamp(options.volume, 0, 100, 100);
    const voiceName = options.voiceName ? String(options.voiceName) : '';

    const parts = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    ];
    if (voiceName) {
      // 指定的音色不存在时静默忽略，改用系统默认发音人
      parts.push(`try { $s.SelectVoice(${psQuote(voiceName)}) } catch { }`);
    }
    parts.push(`$s.Rate = ${rate}`);
    parts.push(`$s.Volume = ${volume}`);
    parts.push(`$s.Speak(${psQuote(content)})`);

    try {
      const child = spawn('powershell', PS_ARGS.concat([parts.join('; ')]), {
        windowsHide: true,
        stdio: 'ignore',
        detached: false,
      });
      child.once('error', (err) => {
        resolve({ ok: false, error: `语音进程启动失败：${err.message}` });
      });
      child.once('spawn', () => {
        resolve({ ok: true });
      });
    } catch (err) {
      resolve({ ok: false, error: `语音调用异常：${err.message}` });
    }
  });
}

/**
 * 同步等待朗读完成（仅用于设置面板的「试听」，让用户能感知结果）。
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
function speakAndWait(text, options = {}) {
  return new Promise((resolve) => {
    const content = String(text == null ? '' : text).trim();
    if (!content) {
      resolve({ ok: false, error: '播报文本为空' });
      return;
    }
    const rate = clamp(options.rate, -10, 10, 0);
    const volume = clamp(options.volume, 0, 100, 100);
    const voiceName = options.voiceName ? String(options.voiceName) : '';

    const parts = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    ];
    if (voiceName) parts.push(`try { $s.SelectVoice(${psQuote(voiceName)}) } catch { }`);
    parts.push(`$s.Rate = ${rate}`);
    parts.push(`$s.Volume = ${volume}`);
    parts.push(`$s.Speak(${psQuote(content)})`);

    execFile('powershell', PS_ARGS.concat([parts.join('; ')]), { windowsHide: true, timeout: 30000 }, (err) => {
      if (err) resolve({ ok: false, error: `试听失败：${err.message}` });
      else resolve({ ok: true });
    });
  });
}

module.exports = {
  listChineseVoices,
  speak,
  speakAndWait,
  psQuote,
};
