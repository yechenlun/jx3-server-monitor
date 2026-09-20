# 图标候选素材（备查）

2026-09-21 为程序图标做过一轮选型（两批共 32 个候选），
**最终决定保持现有的「电源符号」自绘图标**（`scripts/gen-icon.js`）。

本目录归档当时的候选素材与授权信息，将来若想更换可直接取用，不必重新下载。

## 各来源与授权（均可商用）

| 目录 | 图标库 | 授权 | 署名要求 |
|---|---|---|---|
| `lucide` | Lucide | ISC | 无 |
| `phosphor` | Phosphor Icons | MIT | 无 |
| `material` | Material Symbols | Apache-2.0 | 无 |
| `tabler` | Tabler Icons | MIT | 无 |
| `fontawesome` | Font Awesome Free | CC BY 4.0 | **需署名** |

> 选用 `fontawesome` 的图标时，必须在产物内附署名说明（CC BY 4.0 的要求）。

## 对比图

- `资料\预览截图\图标候选-对比.png` —— 第一批 14 个（通用工具类）
- `资料\预览截图\图标候选-对比2.png` —— 第二批 18 个（中国风 / 开服意象 / 更精致的图标集）

两张图都含 **16px 实际大小预览**，这是选图标时最关键的一栏。

## 选用时要注意的三件事

1. **16px 清晰度是硬指标**
   托盘图标与任务栏图标实际就是 16px。实测：
   - 清楚：Material Symbols 的 `swords` / `rocket_launch`、Font Awesome 的 `door-open`、Tabler 的 `sword` / `flame`
   - 会糊：Font Awesome 的 `khanda`、`crosshairs`、`satellite-dish`（细节太多，小尺寸下糊成一团）

2. **线条型与填充型的着色方式不同**
   - 线条型（Lucide、Tabler outline）：`stroke: currentColor; fill: none`
   - 填充型（Phosphor fill、Font Awesome solid、Material Symbols）：`fill: currentColor`

   两者若用同一套着色规则，会出现"线条图被填成一坨"或"填充图看不见"。

3. **改用 SVG 需要换渲染方式**
   当前 `scripts/gen-icon.js` 是**纯 Node 手绘像素**（距离场画圆环/线段），只能画简单几何图形；
   要用这里的 SVG 素材，需要改成 **Electron 渲染**（把 SVG 内联进 HTML 再 `capturePage()` 出 PNG），
   也就是这两张对比图所用的方式。改动只涉及 `gen-icon.js` 与 `package.json` 的 `icon` 脚本，
   不影响运行时代码。
