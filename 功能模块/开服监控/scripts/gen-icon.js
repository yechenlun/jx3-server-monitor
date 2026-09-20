'use strict';
// 生成程序图标素材（纯 Node 实现，不依赖任何第三方库，也不依赖 PowerShell 编码环境）。
// 图形为「电源符号」：外圈留缺口 + 顶部竖线，表示「启动 / 开服」，在 16px 下仍可辨识。
//
// 产物：
//   assets/app-icon.png    256×256  蓝色圆角方底 + 白色符号，用作窗口图标与任务栏图标
//   assets/app-icon.ico    多尺寸   Windows 图标（16/32/48/64/128/256），供 exe 与任务栏使用
//   assets/logo-mask.png   256×256  纯白符号 + 透明底，供标题栏用 CSS mask 随皮肤着色
//   assets/tray-*.png      32×32    五个状态色的符号 + 透明底，供系统托盘显示监控状态
//
// 用法：node scripts/gen-icon.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const ASSETS = path.join(ROOT, 'assets');

// ------------------------------ 图形参数（归一化坐标，y 轴向下） ------------------------------

const RING = { cx: 0.5, cy: 0.56, r: 0.3, half: 0.055, gapHalf: 30 }; // 外圈：半径 0.30，线宽 0.11，顶部留 60° 缺口
const BAR = { x1: 0.5, y1: 0.125, x2: 0.5, y2: 0.42, half: 0.055 };   // 顶部竖线：宽 0.11，两端圆头
const CARD_RADIUS = 0.22;                                            // 圆角方底的圆角半径
const SUPERSAMPLE = 4;                                               // 每个方向 4 倍超采样，用于抗锯齿

// 状态色与当前界面配色保持一致
const STATE_COLORS = {
  idle: '#8a8a8a',        // 未监控
  checking: '#3b7dd8',    // 检测中
  maintenance: '#d9822b', // 维护中
  online: '#2e9e5b',      // 已开服
  netError: '#c0392b',    // 本机网络异常
};

const BRAND_COLOR = '#3b5bff'; // 与启动器主色一致，用作任务栏图标底色
const SYMBOL_COLOR = '#ffffff';

// ------------------------------ 几何判定 ------------------------------

function hexToRgb(hex) {
  const value = hex.replace('#', '');
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

/** 圆环（可留缺口）：到圆心的距离落在半宽内，且不位于顶部缺口扇区 */
function ringShape() {
  const { cx, cy, r, half, gapHalf } = RING;
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    if (Math.abs(Math.hypot(dx, dy) - r) > half) return false;
    // 顶部正上方对应 atan2 的 -90°，缺口即 |角度 + 90| < gapHalf
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    return Math.abs(angle + 90) >= gapHalf;
  };
}

/** 胶囊（圆头线段）：到线段的距离不超过半宽 */
function capsuleShape() {
  const { x1, y1, x2, y2, half } = BAR;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSq = dx * dx + dy * dy;
  return (x, y) => {
    let t = ((x - x1) * dx + (y - y1) * dy) / lengthSq;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)) <= half;
  };
}

/** 圆角矩形：铺满 0~1 的画布，四角为指定半径的圆角 */
function roundRectShape() {
  return (x, y) => {
    if (x < 0 || x > 1 || y < 0 || y > 1) return false;
    const ix = Math.min(Math.max(x, CARD_RADIUS), 1 - CARD_RADIUS);
    const iy = Math.min(Math.max(y, CARD_RADIUS), 1 - CARD_RADIUS);
    return Math.hypot(x - ix, y - iy) <= CARD_RADIUS;
  };
}

const symbolShape = (x, y) => ringShape()(x, y) || capsuleShape()(x, y);

// ------------------------------ 光栅化 ------------------------------

/** 超采样求覆盖率：返回 size×size 的 0~1 数组，行优先 */
function coverageMask(size, test) {
  const big = size * SUPERSAMPLE;
  const acc = new Float32Array(size * size);
  const inv = 1 / big;

  for (let by = 0; by < big; by += 1) {
    const y = (by + 0.5) * inv;
    const row = ((by / SUPERSAMPLE) | 0) * size;
    for (let bx = 0; bx < big; bx += 1) {
      const x = (bx + 0.5) * inv;
      if (test(x, y)) acc[row + ((bx / SUPERSAMPLE) | 0)] += 1;
    }
  }

  const norm = 1 / (SUPERSAMPLE * SUPERSAMPLE);
  for (let i = 0; i < acc.length; i += 1) acc[i] *= norm;
  return acc;
}

/** 按「先底层、后上层」的顺序做 source-over 合成，返回 RGBA 缓冲 */
function compose(size, layers) {
  const out = Buffer.alloc(size * size * 4);

  for (let i = 0; i < size * size; i += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;

    for (const layer of layers) {
      const la = layer.mask[i];
      if (la <= 0) continue;
      const na = la + a * (1 - la);
      if (na <= 0) continue;
      r = (layer.color[0] * la + r * a * (1 - la)) / na;
      g = (layer.color[1] * la + g * a * (1 - la)) / na;
      b = (layer.color[2] * la + b * a * (1 - la)) / na;
      a = na;
    }

    const o = i * 4;
    out[o] = Math.round(r);
    out[o + 1] = Math.round(g);
    out[o + 2] = Math.round(b);
    out[o + 3] = Math.round(a * 255);
  }

  return out;
}

// ------------------------------ PNG / ICO 编码 ------------------------------

let crcTable = null;

function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // 过滤器类型 0（None）
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // 颜色类型：RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 组装 ICO 容器：目录项 + 直接内嵌 PNG（Vista 及以上支持） */
function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // 类型：图标
  header.writeUInt16LE(images.length, 4);

  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;

  images.forEach((image, i) => {
    const o = i * 16;
    // 256 尺寸在 ICO 目录中用 0 表示
    dir[o] = image.size >= 256 ? 0 : image.size;
    dir[o + 1] = image.size >= 256 ? 0 : image.size;
    dir[o + 2] = 0; // 调色板数量
    dir[o + 3] = 0; // 保留位
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(image.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += image.png.length;
  });

  return Buffer.concat([header, dir, ...images.map((image) => image.png)]);
}

// ------------------------------ 生成 ------------------------------

fs.mkdirSync(ASSETS, { recursive: true });

const brandRgb = hexToRgb(BRAND_COLOR);
const whiteRgb = hexToRgb(SYMBOL_COLOR);
const written = [];

function write(name, buffer) {
  fs.writeFileSync(path.join(ASSETS, name), buffer);
  written.push({ name, bytes: buffer.length });
}

// 任务栏 / 窗口图标：圆角方底 + 白色符号
function renderAppIcon(size) {
  return encodePng(
    size,
    size,
    compose(size, [
      { mask: coverageMask(size, roundRectShape()), color: brandRgb },
      { mask: coverageMask(size, symbolShape), color: whiteRgb },
    ])
  );
}

write('app-icon.png', renderAppIcon(256));
write(
  'app-icon.ico',
  encodeIco([16, 32, 48, 64, 128, 256].map((size) => ({ size, png: renderAppIcon(size) })))
);

// 标题栏遮罩：纯白符号 + 透明底，由 CSS 用 mask 着色，换肤时只用改颜色
write(
  'logo-mask.png',
  encodePng(256, 256, compose(256, [{ mask: coverageMask(256, symbolShape), color: whiteRgb }]))
);

// 托盘图标：状态色符号 + 透明底，保持「同一个图形、不同状态色」
for (const [state, hex] of Object.entries(STATE_COLORS)) {
  const rgb = hexToRgb(hex);
  write(
    `tray-${state}.png`,
    encodePng(32, 32, compose(32, [{ mask: coverageMask(32, symbolShape), color: rgb }]))
  );
}

for (const item of written) {
  process.stdout.write(`已生成 assets/${item.name}（${item.bytes} 字节）\n`);
}
process.stdout.write(`\n共生成 ${written.length} 个图标文件\n`);
