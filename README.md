# Antigravity Quota Auditor & Floating HUD (反重力额度监控)

**简体中文** · [English](README.en.md)

一个**零改盘、零注入、零 OAuth 抓取**的 Google Antigravity 本机额度、会话上下文与输出速度监控工具。

![Antigravity 悬浮条实拍效果](assets/hud-preview.png)

## 为什么做这个项目（低风险改造初衷）

针对近期 Antigravity 服务条款（ToS）风控收紧，直接修改客户端 `app.asar`、提取或复用 Google OAuth Token、多账号自动切换与高频保活均存在较高封号风险。本项目面向**低风险合规自用**场景重新设计：

- **不修改官方 `app.asar`**，不开启 `--remote-debugging-port`，不向 Antigravity 进程注入任何代码；
- **不读取或转发 Google OAuth Token**，不调用远端 CloudCode 接口，无多号切换或自动保活；
- 仅以只读方式读取本机 `~/.gemini/antigravity/conversations/*.db` 与本地 `127.0.0.1` 守护进程状态（官方额度默认 30 分钟低频同步一次，也支持网页与悬浮条右键随时手动刷新）。

---

## 核心功能

### 1. Windows 贴附悬浮条 (`start_hud.bat`)
- 在 Antigravity 窗口右上角贴附一个轻量置顶小胶囊，实时显示：
  - **官方剩余额度 %**（5 小时 / 7 天窗口自动择优提示）
  - **当前会话上下文占用 %**（从本地对话库读取真实上下文与模型上限）
  - **输出速度 `tok/s`** 与首字延迟（TTFT）
  - **本机累计 Token 用量**
- 基于外部 Win32 窗口 API（`GetForegroundWindow` / `DwmGetWindowAttribute`）自动跟随：
  - Antigravity 切到前台、移动或缩放时自动吸附；
  - 最小化或切换到其他软件时自动隐藏，且不抢占输入焦点；
  - 支持左键点击打开完整看板、按住拖动保存相对位置、右键菜单重置或退出。

### 2. 本地网页看板 (`http://127.0.0.1:4173`)
- **当前活跃会话（本机只读）**：展示当前模型名称、上下文占用、生成速度 `tok/s`、首字耗时与本会话累计 Token。
- **三个独立额度池**：分别展示 **Gemini 通用池**（Hydrogen、Flash 等）、**Gemini 4 Argon** 与 **Claude / GPT** 的每周剩余、5 小时剩余与重置时间（后台每 30 分钟同步一次，支持手动点击「刷新额度」，离线时保留上次快照）。
- **Token 校准与每周历史**：结合本地精确时间调用记录估算可用 Token 余量，并支持按日历周查看历史快照、额度变动与配对样本。

---

## 环境要求

- **Node.js >= 24**（使用内置 `node:sqlite`，零第三方 npm 依赖）
- **Windows 10 / 11**（悬浮条基于原生 PowerShell + WPF；macOS / Linux 可直接运行 `node src/server.mjs` 使用网页看板）

---

## 🤖 让 AI 助手一键帮你安装 (For AI Agents)

如果你正在使用 Antigravity、Claude Code、Codex 等 AI 编程助手，可以直接把下面这句话发给它，让它自动完成下载、验证和启动：

> **复制给 AI 助手：**  
> `请帮我克隆 https://github.com/sqfy1232/antigravity-quota-auditor.git 到本地，检查 Node.js >= 24 环境并运行 npm test 确认通过，然后帮我启动悬浮条（scripts/start_hud.ps1），并询问我是否需要注册 Windows 开机自启（scripts/install_autostart.ps1）。`

AI 助手执行的核心步骤：

```powershell
git clone https://github.com/sqfy1232/antigravity-quota-auditor.git
cd antigravity-quota-auditor
npm test
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start_hud.ps1
```

---

## 快速开始

### 启动网页看板（与后台采集）
双击 `start.bat` 或运行：

```powershell
npm start
```

打开浏览器访问 `http://127.0.0.1:4173`（或运行 `npm run app` 以 Edge App 模式打开）。

### 启动桌面悬浮条 + 后台服务
双击 `start_hud.bat`，或运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start_hud.ps1
```

### 开机自启（Windows 计划任务）

```powershell
# 注册开机自启（后台服务 + 悬浮条）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install_autostart.ps1

# 取消开机自启
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/uninstall_autostart.ps1
```

---

## 运行测试

```powershell
npm test
```

---

## 借鉴、致谢与许可

- 本项目采用 [MIT License](LICENSE) 开源。
- **会话数据库解析**：复用了 [AIUsage](src/vendor/AIUSAGE-LICENSE.txt) 的 MIT 协议解析器代码（`Copyright (c) 2026 juliantanx`）。
- **UI 指标与遥测思路借鉴**：顶栏紧凑胶囊展示、上下文窗口占用及基于 `timeToFirstToken` / `streamingDuration` 的 `tok/s` 测速思路参考自社区开源项目 [antigravity-context-viewer](https://github.com/elviscjn-cjn/antigravity-context-viewer)（MIT License）；本项目在此基础上改为纯外部只读数据库解析与 Win32 窗口贴附，去除了 `app.asar` 注入、OAuth 扫描与多号切换模块。

---

## 免责声明 (Disclaimer)

- **非官方项目**：本项目为独立开源工具，与 Google 或 Google Antigravity 官方无任何从属、合作或背书关系。
- **合规与风险提示**：本项目虽以“零改盘、零注入、纯本机只读、无 OAuth 提取”为原则设计以尽可能降低风险，但平台服务条款（ToS）与检测策略可能随时调整，使用任何第三方辅助工具的风险均由使用者自行承担。
- **数据仅供参考**：本工具展示的 `tok/s`、上下文占比、可用 Token 估算及额度变动检测均基于本机历史记录与本地接口测算，仅供参考，不构成官方配额或计费承诺。
- **按“现状”提供**：软件按 MIT 协议以“AS IS”方式提供，作者不对因上游客户端版本更新导致的兼容性问题或任何直接/间接损失承担责任。
