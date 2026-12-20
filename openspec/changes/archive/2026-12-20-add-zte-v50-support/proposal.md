# Proposal

## Why

当前插件仅接受 `model_name === "MU3353"`（中兴 F50 Pro）并只将 `5G SA`/`5G NSA` 识别为 5G，导致同平台、同 GoAhead 免登录接口的中兴 **V50** 随身 Wi-Fi（实测 `model_name: "V50"`、`wa_inner_version: "V50_V1.0.0B27"`、`network_type: "5G"`、`Z5g_rsrp: -76`、`ppp_status: "ipv4_ipv6_connected"`、`network_provider: "CMCC"`）被直接拒收为“非目标设备”。扩展兼容中兴 V50 后，同一插件即可同时覆盖 F50 Pro 与 V50 两款设备，复用既有的低功耗采集、外网 204 探活、健康告警与纯 SVG 趋势能力。

## What Changes

- **多机型白名单与设备档案识别**：将采集器目标型号校验从单一 `MU3353` 扩展为受支持的中兴 5G 随身 Wi-Fi 型号集合（`MU3353`、`V50`），并提供统一的设备显示名与短标签映射（`MU3353` → `F50 Pro` / `F50`，`V50` → `V50` / `V50`）。
- **通用 `5G` 网络制式归一化**：在 `NetworkGeneration` 中新增 `'5G'`，将 V50 返回的 `network_type: "5G"`（及 `NR5G` 等不区分 SA/NSA 的 5G 标识）正确归一化为 `'5G'`，避免落入 `UNKNOWN`，并确保 5G 回落 4G 判定与状态栏短制式展示一致。
- **跨设备状态隔离**：在 `AlertEngine` 与 `MonitorScheduler` 中跟踪当前有效设备型号，切换受支持设备（`MU3353 ↔ V50`）时自动重置告警状态（5G 历史、连续计数、活跃告警与冷却记录）并清空旧设备历史 RSRP 曲线。
- **V50 缺省免登录字段的兼容展示**：V50 免登录接口不返回 `signalbar`、`simcard_roam`、`wifi_onoff_state`、`lte_rsrp`、`battery_pers`。保持遥测快照中缺失字段为 `null`/空值（不伪造原始遥测数据、不改变弱信号告警对 `null` 读数的跳过语义），在面板通过统一纯函数处理信号质量与视觉信号柱，并在 `roamStatus` 为空时省略漫游标注。
- **动态设备品牌文案**：状态栏摘要/告警短标签/悬停提示、桌面通知标题、监控面板标题及诊断摘要按当前识别到的设备型号动态展示（`F50 Pro` 或 `V50`），未连入具体设备前沿用插件默认文案。
- **单元测试与文档更新**：补齐 V50 真机样本解析、`5G` 制式归一化、V50 缺省 `signalbar` 弱信号判定及 `5G -> 4G` 回落测试，并更新 README 说明支持型号列表。

## Capabilities

### New Capabilities

<!-- 无新增独立能力，均在现有 3 个核心能力上进行兼容扩展 -->

### Modified Capabilities

- `device-telemetry`: 将目标设备校验从仅 `MU3353` 扩展为受支持型号列表（`MU3353`、`V50`），并支持将纯 `5G` 网络制式与 V50 免登录响应中的部分缺省字段解析为有效快照。
- `health-alerts`: 将通用 `5G` 制式纳入 5G 集合以支持 5G 回落 4G 检测，明确缺省 `signalbar`（`null`）时仅凭有效 `rsrpDbm` 仍可正常评估弱信号告警，并按实际设备型号动态生成告警文案与短标签。
- `monitor-ui`: 面板标题、状态栏提示、告警标签与诊断摘要按实际设备型号动态展示；当设备不返回 `signalbar` 但存在有效 `rsrpDbm` 时，提供与 RSRP 一致的视觉信号指示而不误导显示 0 格。

## Impact

- **受影响代码**：
  - `src/shared/types.ts`（`NetworkGeneration` 扩展 `'5G'`）
  - `src/shared/i18n.ts`（`formatShortNetworkGen`、设备显示名/短标签、统一信号展示评估函数与参数化文案）
  - `src/worker/f50-client.ts`（受支持型号白名单、`5G` 制式归一化、非目标错误提示）
  - `src/worker/scheduler.ts`（跨设备切换时清空历史 RSRP 曲线缓存）
  - `src/worker/alert-engine.ts`（跨设备切换自动 `reset()`、`is5G` 纳入 `'5G'`、告警文案与短标签按设备型号动态化）
  - `src/worker/index.ts`（状态栏/悬停提示/通知标题/命令反馈按设备型号动态化）
  - `src/panel/main.tsx`（接入统一信号展示与动态设备文案）
  - `orca-plugin.json`、`package.json`（描述同步补充支持中兴 V50）
- **测试与文档**：`tests/f50-client.test.ts`、`tests/scheduler.test.ts`、`tests/alert-engine.test.ts`、`tests/i18n.test.ts`、`README.md`、`README.zh-CN.md`。
- **兼容性与权限**：不新增任何 Orca 插件权限（保持 `settings:own` + `notifications:show`），不改动现有配置项默认值与协议结构，对现有 F50 Pro (`MU3353`) 用户完全向后兼容。
