'use strict';
// 右下角弹窗页面的交互逻辑。
// 说明：设计文档 §3.3 的目录结构未列出本文件，属实现细节补充。

const api = window.monitorApi;
const card = document.getElementById('card');
const serverName = document.getElementById('serverName');
const pingText = document.getElementById('pingText');
const timeText = document.getElementById('timeText');
const badge = document.getElementById('badge');

function formatTime(iso) {
  try {
    const date = new Date(iso);
    return date.toLocaleTimeString('zh-CN', { hour12: false });
  } catch (err) {
    return '—';
  }
}

if (api && api.popup) {
  api.popup.onData((data) => {
    const payload = data || {};
    serverName.textContent = payload.server || '—';
    pingText.textContent = payload.ping ? `登录网关延时 ${payload.ping} 毫秒` : '延时未知';
    timeText.textContent = formatTime(payload.at);
    badge.textContent = payload.preview ? '预览' : '已开服';
  });

  // 鼠标悬停时暂停自动关闭倒计时
  card.addEventListener('mouseenter', () => api.popup.pauseTimer());
  card.addEventListener('mouseleave', () => api.popup.resumeTimer());

  // 点击卡片：唤起主窗口
  card.addEventListener('click', () => api.popup.activate());

  // 右上角关闭按钮
  document.getElementById('btnClose').addEventListener('click', (event) => {
    event.stopPropagation();
    api.popup.close();
  });
}
