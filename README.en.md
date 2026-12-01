# Antigravity Quota Auditor & Floating HUD

**English** · [简体中文](README.md)

A **zero-modification, zero-injection, no-OAuth** local quota, context window, and token speed monitor for Google Antigravity.

![Antigravity Floating HUD Preview](assets/hud-preview.png)

## Why This Project Exists (Low-Risk Redesign)

With stricter enforcement of Google Antigravity's Terms of Service (ToS), patching `app.asar`, extracting or reusing Google OAuth tokens, multi-account rotation, and automated keep-alive pinging carry significant account suspension risks. This project is designed strictly for **low-risk, compliant personal monitoring**:

- **No `app.asar` modification**, no `--remote-debugging-port`, and no code/DOM injection into Antigravity processes.
- **No Google OAuth token extraction or forwarding**, no remote CloudCode API calls, no multi-account switching, and no automated keep-alive requests.
- Reads only local `~/.gemini/antigravity/conversations/*.db` files (`readOnly: true`) and the local `127.0.0.1` daemon status (official quota syncs every 30 minutes automatically, plus on-demand manual refresh from the dashboard or HUD menu).

---

## Features

### 1. Windows Anchored Floating HUD (`start_hud.bat`)
- Attaches a lightweight, always-on-top pill overlay to the top-right corner of the Antigravity window, showing:
  - **Remaining Quota %** (5-hour / 7-day window)
  - **Active Session Context %** (actual context usage & model limit from local conversation DBs)
  - **Output Speed (`tok/s`)** & Time to First Token (TTFT)
  - **Cumulative Local Token Usage**
- Driven purely by external Win32 window APIs (`GetForegroundWindow` / `DwmGetWindowAttribute`):
  - Follows Antigravity automatically when focused, moved, or resized;
  - Automatically hides when minimized or when switching to other apps, without stealing keyboard focus;
  - Left-click to open the full web dashboard, drag to reposition (saved relative to Antigravity's top-right corner), or right-click for options.

### 2. Local Web Dashboard (`http://127.0.0.1:4173`)
- **Live Session Card (Read-Only)**: Displays the active model name, context usage, generation speed (`tok/s`), TTFT, and session token total.
- **Three Independent Quota Pools**: Tracks **Gemini General** (Hydrogen, Flash, etc.), **Gemini 4 Argon**, and **Claude / GPT** weekly remaining %, 5-hour remaining %, and reset times (auto-syncs every 30 minutes with manual refresh support, preserving the last snapshot when offline).
- **Token Calibration & Weekly History**: Estimates available tokens from local exact-timestamp calls and provides per-week history, quota change logs, and paired calibration samples.

---

## Requirements

- **Node.js >= 24** (uses built-in `node:sqlite`, zero external npm dependencies)
- **Windows 10 / 11** for the floating HUD (native PowerShell + WPF). macOS / Linux users can run `node src/server.mjs` for the web dashboard at `http://127.0.0.1:4173`.

---

## 🤖 One-Sentence AI Agent Install

If you use Antigravity, Claude Code, Codex, or another AI coding agent, paste this prompt to let it set everything up for you:

> **Copy to your AI Agent:**  
> `Please clone https://github.com/sqfy1232/antigravity-quota-auditor.git, verify Node.js >= 24 and run npm test, start the floating HUD (scripts/start_hud.ps1), and ask me if I want to enable Windows autostart (scripts/install_autostart.ps1).`

Core commands for the agent:

```powershell
git clone https://github.com/sqfy1232/antigravity-quota-auditor.git
cd antigravity-quota-auditor
npm test
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start_hud.ps1
```

---

## Quick Start

### Start Web Dashboard & Background Collector
Double-click `start.bat` or run:

```powershell
npm start
```

Then visit `http://127.0.0.1:4173` (or run `npm run app` to open in Edge App mode).

### Start Floating HUD + Background Server
Double-click `start_hud.bat` or run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start_hud.ps1
```

### Windows Autostart (Task Scheduler)

```powershell
# Register autostart (background server + floating HUD)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install_autostart.ps1

# Remove autostart
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/uninstall_autostart.ps1
```

---

## Running Tests

```powershell
npm test
```

---

## Acknowledgements & License

- Licensed under the [MIT License](LICENSE).
- **Conversation DB Parser**: Reuses MIT-licensed parser code from [AIUsage](src/vendor/AIUSAGE-LICENSE.txt) (`Copyright (c) 2026 juliantanx`).
- **HUD & Telemetry Inspiration**: The compact top-bar pill layout, context window tracking, and `tok/s` calculation using `timeToFirstToken` / `streamingDuration` are inspired by [antigravity-context-viewer](https://github.com/elviscjn-cjn/antigravity-context-viewer) (MIT License), re-implemented here as an external read-only architecture with `app.asar` patching, OAuth scanning, and multi-account switching removed.

---

## Disclaimer

- **Unofficial Project**: This is an independent open-source tool and is not affiliated with, endorsed by, or sponsored by Google or Google Antigravity.
- **Compliance & Risk**: While this project is intentionally built as a zero-modification, zero-injection, local read-only tool with no OAuth handling to minimize risk, platform Terms of Service (ToS) and enforcement policies may change at any time. Use of any third-party companion tool is at your own risk.
- **Informational Only**: Displayed metrics such as `tok/s`, context usage, estimated available tokens, and quota drift detection are derived from local records and local read-only endpoints for reference only, and do not represent official quota or billing guarantees.
- **Provided "As Is"**: Distributed under the MIT License without warranty of any kind; the authors are not liable for upstream client updates or any direct or indirect damages.
