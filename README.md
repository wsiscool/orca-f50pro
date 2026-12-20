# Orca F50 Pro Monitor

**English** | [简体中文](./README.zh-CN.md)

A lightweight, zero-login **Orca IDE** plugin (`wsiscool.f50-pro-monitor`) for monitoring **ZTE F50 Pro (`MU3353`)** and **ZTE V50 (`V50`)** 5G portable Wi-Fi hotspots. Designed for travel and shielded workshop environments, it replaces keeping `http://192.168.0.1` open in a browser tab (which polls every 1–2s and drains power bank battery by preventing CPU sleep).

## Features

- **Zero-Login, Low-Power Polling**: Fetches all public telemetry in a single `multi_data=1` request via Node's native `node:http` (bypassing system and corporate VPN proxies). Enforces single-flight execution, a shared `>= 10s` minimum request interval across timer and manual refresh, and automatic `60–120s` silent backoff when disconnected.
- **Reliable False-Online Detection**: Performs lightweight application-layer **HTTP `204`** round-trip probes (default `http://connect.rom.miui.com/generate_204`), avoiding TUN proxy TCP-handshake false positives and captive portal `200` misclassifications.
- **Smart Workshop & Travel Alerts**: Detects cellular disconnects, suspected false-online stalls, weak signal (RSRP / signal bars), and optional 5G-to-4G fallbacks—with deterministic priority ordering, consecutive-sample debounce, and per-alert cooldowns.
- **Clean Native UI & Pure-SVG Trend**:
  - Compact status bar indicator (e.g. `联通 5G · -91dBm`) — click to open the right-sidebar **F50 Pro Monitor** panel.
  - Adapts natively to Orca dark/light themes (`--orca-*` variables) with `tabular-nums` alignment and a zero-dependency pure-SVG 30-minute RSRP sparkline.
  - Clean red offline state with stale metrics hidden; skips redraws when the panel is hidden.
- **Minimal Permissions & Privacy**: Requests only `settings:own` and `notifications:show`. No workspace file access, no stored admin credentials, and whitelisted sanitized diagnostic copy output.

## Supported Hardware & Scope

- **Tested Devices & Firmware**:
  - **ZTE F50 Pro (`MU3353`)** / `BD_CNMU3353V1.0.0B12`
  - **ZTE V50 (`V50`)** / `V50_V1.0.0B27` (unauthenticated endpoint returns `model_name`, `wa_inner_version`, `network_provider`, `network_type: "5G"`, `ppp_status`, and real `Z5g_rsrp`; omits `signalbar` and `simcard_roam`, which the UI adapts gracefully from RSRP)
- **Unauthenticated Scope (V1)**: Real thermal sensors and live throughput require admin authentication. V1 intentionally displays only verified real-time unauthenticated telemetry.

## Installation

### Install in Orca

```bash
orca plugin install https://github.com/wsiscool/orca-f50pro
```

### Local Development

```bash
npm install
npm run typecheck
npm run test
npm run build
orca plugin validate ./plugin --json
orca plugin dev load ./plugin
```

## Commands

- **F50 Pro: 查看当前状态摘要** — Opens the right-sidebar monitor panel (also triggered by clicking the status bar item).
- **F50 Pro: 立即刷新状态** — Triggers a manual refresh (respects the 10s minimum interval).
- **F50 Pro: 暂停或恢复监控** — Pauses or resumes background polling.

## Settings

| Key | Default | Description |
| --- | --- | --- |
| `gateway` | `http://192.168.0.1` | F50 Pro admin gateway URL (direct connection, bypasses proxy) |
| `pollIntervalSec` | `20` | Online polling interval in seconds (minimum `10`) |
| `offlineBackoffSec` | `90` | Silent probe interval when offline (`60–120` seconds) |
| `probeUrl` | `http://connect.rom.miui.com/generate_204` | HTTP `204` endpoint for external connectivity probing |
| `minRsrpDbm` | `-105` | Weak signal RSRP threshold in dBm (synced to trend reference line) |
| `minSignalBar` | `1` | Weak signal bar threshold (`0–4`) |
| `debounceCount` | `3` | Consecutive abnormal samples required before alerting |
| `cooldownMin` | `10` | Desktop notification cooldown per alert type (minutes) |
| `notifyOnAlert` | `true` | Enable Orca desktop alert notifications |
| `notifyFallbackTo4G` | `false` | Notify on 5G-to-4G fallback (silent badge update by default) |

## Further Reading (Chinese)

- [ZTE F50 Pro Field Configuration & Travel Guide](docs/f50-pro-guide.md)
- [Technical Notes: RF Bands, Security Boundaries, Polling & GPL Compliance](technical-notes.md)

## License

[MIT](LICENSE)
