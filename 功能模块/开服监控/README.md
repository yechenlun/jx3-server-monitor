# 剑网三开服监控 · Demo 源码

> **状态：M2 Demo（可运行源码，未打包、未生成正式程序）。**
> 包内版本保持 `0.0.0`，正式版本号只在生成正式程序时才递增（全局规则 §8.7）。

---

## 一、这是什么

按《剑网三开服监控_需求设计总文档 v2.1》实现的 Demo：
周期探测区服**登录/网关端口 `IP:3724`**，判定「已开服 / 维护中」，
并在开服瞬间按**用户勾选的提醒方式**（提示音 / 中文语音 / 右下角弹窗 / 置顶弹窗）通知。

判定不只看「能否连上」，还要求**收到合法报文**：
首 2 字节小端解析出的长度字段须落在 `[8, 4096]` 且报文已收全。
实测剑网三网关会立即下发 **44 字节**报文（首 4 字节 `2C002000`），
这样能挡住「维护期网关只握手不放行」造成的误报。

---

## 二、目录结构

```
功能模块\开服监控\
├── package.json
├── src\
│   ├── main\
│   │   ├── index.js          入口：窗口、托盘、单实例、IPC、监控编排、电源事件
│   │   ├── probe.js          探测引擎（纯逻辑，无 Electron 依赖，可单测）
│   │   ├── state.js          状态机与防抖（纯逻辑，无 Electron 依赖，可单测）
│   │   ├── scheduler.js      调度器 + 维护时段判断（纯函数可单测）
│   │   ├── notify.js         提醒分发：按勾选项分发到各通道
│   │   ├── voice.js          中文语音合成（SAPI）
│   │   ├── popup.js          右下角弹窗窗口管理（不抢焦点、自动堆叠）
│   │   ├── serverlist.js     区服名单读写、批量校验、导入导出
│   │   ├── config.js         配置读写、默认值深合并、内置区服库
│   │   └── logger.js         日志（JSON Lines，按天轮转，保留 30 天）
│   ├── preload\
│   │   └── preload.js        contextBridge 白名单 API
│   ├── renderer\             主窗口界面
│   │   ├── index.html
│   │   ├── style.css
│   │   └── app.js
│   └── popup\                右下角弹窗页面
│       ├── popup.html
│       ├── popup.css
│       └── popup.js
├── assets\                   托盘图标五态 + 提示音（由脚本生成）
├── scripts\
│   ├── check.js              语法检查
│   ├── smoke.js              Electron 冒烟测试
│   ├── verify-real.js        对真实区服做端到端判定验证
│   └── gen-assets.ps1        生成图标与提示音素材
├── tests\                    单元测试（node:test）
└── config\ 日志\             运行时生成（已在 .gitignore 中忽略）
```

---

## 三、如何运行

前置：Node.js ≥ 22（本机 `v24.18.0`）。

```powershell
Set-Location 'D:\DeepSeek Harness\Proj_001_剑网三开服监控\功能模块\开服监控'
npm install
npm start
```

首次运行会自动生成 `config\monitor.json`（用户设置）与 `config\servers.json`（内置 15 条区服库），
默认监控目标为 `电信区-蝶恋花`。

---

## 四、如何验证

| 命令 | 作用 | 本次结果 |
|---|---|---|
| `npm run check` | 对所有 JS 文件做语法解析检查 | 20 个文件，失败 0 |
| `npm test` | 单元测试（探测四态、状态机防抖、维护时段、配置兼容） | 36 项，失败 0 |
| `npm run smoke` | 真实启动 Electron，用调试协议检查界面 | 13 项，失败 0 |
| `node scripts/verify-real.js` | 对真实区服做端到端判定验证（需联网） | 4 项，失败 0 |
| `npm run assets` | 重新生成托盘图标与提示音 | — |

---

## 五、Demo 已实现

- 探测引擎四态判定（在线 / 离线 / 无响应 / 未知），报文合法性校验，严格模式开关
- 本机网络基准检查（基准不通时**不改变**区服状态），带结果缓存
- 状态机与防抖（连续 2 次在线 / 3 次离线翻转），状态沿事件
- 调度器：维护时段内 3 秒、时段外 10 秒、已开服 30 秒保活、网络异常 15 秒
- 维护时段判断（支持跨零点、星期多选）
- **提醒方式勾选模型**：提示音 / 中文语音 / 右下角弹窗 / 置顶弹窗，勾选才执行；
  全部未勾选时只记日志并在界面提示
- **右下角弹窗**：不抢焦点（`focusable:false` + `showInactive`）、
  悬停暂停倒计时、点击唤起主窗口、多区服纵向堆叠（上限可配）
- **中文语音**：SAPI 中文发音人、文本模板、语速、音量、试听；
  系统无中文语音包时复选框置灰并说明原因
- 提醒通道失败隔离：任一通道抛错只记日志，不影响其它通道与主流程
- 协议漂移告警（报文长度连续偏离基线时提示复核）
- 异常离线告警（维护时段外持续离线超过阈值时告警）
- 可选重复提醒、可选开机自启（`app.setLoginItemSettings`，写 HKCU 无需管理员）、
  可选开服后启动游戏启动器
- 区服管理：一键名单校验、导入 / 导出 JSON、多选监控
- 托盘五态图标随状态变色，托盘菜单可快速切换区服
- 单实例保护、关闭最小化到托盘、休眠唤醒后重置防抖并补探测

---

## 六、Demo 未实现 / 未验证（如实标注）

| 项 | 说明 |
|---|---|
| **WinRT 语音引擎** | 设计文档写「WinRT 优先、SAPI 回退」，Demo 只落地了 **SAPI**（`System.Speech`）。WinRT 的 `SpeechSynthesizer` 从 Node 调用需要额外绑定层，留待正式版 |
| **真实维护日验证** | 「维护中 → 已开服」的翻转时刻需在剑网三实际维护时段才能验证，属设计文档 §9.3 需用户配合的项 |
| **断网场景实测** | T5 本机断网用例已由单元测试覆盖逻辑，但未做「监控中真实拔网线」的实测 |
| **长时间稳定性** | T8 长稳（4 小时）未执行 |
| **打包** | `scripts/build.js` 尚未实现，`npm run pack` 暂不可用（正式阶段再做） |
| **界面交互自动化** | 冒烟测试覆盖了渲染结果，但未做按钮点击级的 UI 自动化 |

---

## 七、已知环境问题（本机）

**Electron 安装后 `node_modules\electron\dist` 缺失。**
本机 `npm install` 没有执行 electron 的 postinstall（`dist` 与 `path.txt` 均未生成），
导致 `require('electron')` 触发 150 MB 二进制重新下载并挂起。

处理方式（已执行，约 3.5 秒完成）：

```powershell
$el = '...\node_modules\electron'
Expand-Archive -LiteralPath 'D:\DSH\.electron-cache\<sha256目录>\electron-v44.2.0-win32-x64.zip' -DestinationPath "$el\dist" -Force
Set-Content -LiteralPath "$el\path.txt" -Value 'electron.exe' -Encoding ASCII -NoNewline
```

Electron 下载缓存已按规则 §2.11 从 C 盘迁到 `D:\DSH\.electron-cache`。

---

## 八、安全红线（本 Demo 遵守）

1. **不加载任何内核驱动**（整个项目零驱动、零注入、零内存读写）
2. 不自动登录、不读取账号信息
3. 探测只做 TCP 连接与接收，**不发送任何游戏协议数据**
4. 最小探测间隔 1 秒，不做网段扫描
5. 所有文件写入本目录，不写 C 盘
6. 不发任何遥测数据，完全离线可用
