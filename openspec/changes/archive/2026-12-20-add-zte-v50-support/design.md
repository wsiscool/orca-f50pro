# Design

## Context

详见 `proposal.md - Why`。当前插件通过单次 `GET /goform/goform_get_cmd_process?isTest=false&cmd=...&multi_data=1` 直连 `192.168.0.1` 采集遥测数据。实测中兴 V50（`V50_V1.0.0B27`）使用相同的 GoAhead 接口与 `Referer` 校验，但免登录响应存在三项差异：
1. `model_name` 为 `"V50"`（F50 Pro 为 `"MU3353"`）；
2. `network_type` 为 `"5G"`（不区分 SA/NSA）；
3. 免登录不返回 `signalbar`、`simcard_roam`、`wifi_onoff_state`、`lte_rsrp`、`battery_pers`，但直接返回真实数字类型的 `Z5g_rsrp`（如 `-76`）。

## Goals / Non-Goals

**Goals:**
- 在不改变插件协议、权限与现有配置项的前提下，原生兼容中兴 F50 Pro (`MU3353`) 与中兴 V50 (`V50`)。
- 在同一宿主切换设备（`MU3353 ↔ V50`）时隔离告警状态与历史曲线，防止跨设备串扰。
- 保持原始遥测数据的真实性：缺失的 `signalbar` 在快照中严格保持 `null`，展示层使用统一纯函数同时计算信号质量等级、颜色与视觉信号柱。
- 明确区分“插件静态名称”与“运行时设备名称”，集中管理设备文案并消除运行时硬编码残留。

**Non-Goals:**
- 不在本次变更中实现管理员登录采集（仍坚持免登录只读低功耗模式）。
- 不尝试展示未经 V50 真机验证的电池百分比或芯片温度字段（V50 免登录未返回 `battery_pers`）。
- 不修改插件 ID（`f50-pro-monitor`）、命令 ID（`f50.*`）与设置项 key，以保证已有用户无缝升级与配置保留。

## Decisions

### Decision 1: 使用受支持型号白名单而非放开任意 `model_name`
- **选择**：在 `src/worker/f50-client.ts` 中维护 `SUPPORTED_MODEL_NAMES = new Set(['MU3353', 'V50'])`，对 `model_name` 执行 `trim().toUpperCase()` 后校验，并将归一化后的标准型号写入 `snapshot.modelName`；非目标设备错误提示同步更新为列出受支持型号集合。
- **备选方案**：只要网关返回包含 `ppp_status` 或 `network_type` 的 JSON 就放行。
- **理由**：`192.168.0.1` 是家用/企业路由器高频网段，精确白名单可以防止误识别其他品牌或未经验证的中兴机型，且扩展新型号只需新增一个常量并配齐单测。

### Decision 2: 在 `NetworkGeneration` 中新增 `'5G'` 类型
- **选择**：将 `NetworkGeneration` 扩展为 `'5G' | '5G SA' | '5G NSA' | '4G' | 'NO_SERVICE' | 'UNKNOWN'`；`normalizeNetworkGeneration` 将 `'5G'`、`'NR5G'`、`'5G_ONLY'` 归一化为 `'5G'`；`AlertEngine.is5G` 与 `formatShortNetworkGen` 同步识别 `'5G'`。
- **备选方案**：把 `"5G"` 强行映射到 `'5G SA'`。
- **理由**：V50 接口未区分 SA/NSA，强行标为 `'5G SA'` 会传递不准确信息；独立的 `'5G'` 既真实反映设备上报，又完整保留 5G 状态判断与 5G→4G 回落检测能力。

### Decision 3: 跨设备切换自动重置告警与历史曲线，且 5G 回落通知按单次回落去重
- **选择**：
  - 在 `AlertEngine` 内部记录 `lastModelName: string | null`；每次 `evaluate(snapshot, ...)` 时若 `lastModelName !== null && lastModelName !== normalizedModelName`，先调用既有 `this.reset()` 清空 `hasSeen5G`、所有规则的 `consecutiveCount`、`active` 告警与 `lastNotifiedAt` 冷却时间，再更新 `lastModelName` 并评估新样本。
  - 在 `MonitorScheduler` 记录新有效快照时，若 `this.latestSnapshot !== null && this.latestSnapshot.modelName !== nextSnapshot.modelName`，先清空 `this.history = []` 再追加新设备的采样点。
  - 在 `AlertEngine` 中维护独立标志 `fallbackNotifiedForCurrent5G`（仅在观测到 5G 或 `reset()` 时清零，首次为当前 5G 回落推送通知后置为 `true`）：即使设备持续停留在 4G 超过冷却期，或期间用户关闭再开启 `notifyFallbackTo4G` 开关，也不会对同一次回落重复弹窗；只有重新观测到 5G 后再次稳定回落至 4G（且满足 `notifyOnAlert` 与 `cooldownMs`）才允许下一次通知。
- **备选方案**：仅在 `worker/index.ts` 外层监听切换并手动调用 `alertEngine.reset()`；或沿用 `fallback-4g` 冷却后重复弹窗。
- **理由**：把重置逻辑内聚到 `AlertEngine` 和 `MonitorScheduler` 自身可彻底消除跨设备串扰；`fallback-4g` 单次回落仅通知一次符合“温和提示”语义，避免常驻 4G 车间时反复弹窗打扰。

### Decision 4: 用单一纯函数统一信号质量等级、颜色与视觉信号柱
- **选择**：
  - `DeviceSnapshot.signalBar` 严格保持 `null`、`roamStatus` 保持 `""`，`AlertEngine` 维持既有规则（仅使用有效指标评估 `weak-signal`）。
  - 在 `src/shared/i18n.ts`（或独立共享模块 `src/shared/signal.ts`）中实现单一纯函数 `evaluateSignalPresentation(snap, ui)`，返回 `{ label, level, displayBars, isEstimatedBars }`：
    - 存在有效 `rsrpDbm` 时按同一套阈值分段：
      - `>= -85` → `极佳` / `ok` / 估算 `5` 格
      - `>= -95` → `良好` / `ok` / 估算 `4` 格
      - `>= -104` → `一般` / `warn` / 估算 `3` 格
      - `>= -112` → `极弱` / `err` / 估算 `2` 格
      - `< -112` → `极弱` / `err` / 估算 `1` 格
    - 当 `rsrpDbm === null && snap.signalBar !== null` 时保留既有基于原始格数的质量分级：
      - `4~5` → `良好` / `ok`
      - `2~3` → `一般` / `warn`
      - `0~1` → `极弱` / `err`
    - 展示格数规则：当 `snap.signalBar !== null`（包括 `signalBar === 0`）时，严格使用原始 `snap.signalBar`（`isEstimatedBars: false`）；仅当 `snap.signalBar === null && snap.rsrpDbm !== null` 时使用估算格数（`isEstimatedBars: true`）；当两者均为 `null` 时返回 `未知` / `warn` / `0` 格。
  - 面板指标格在 `snap.signalBar === null` 时将标签切为“信号质量 / Signal Quality”，主数值展示 `label`，副文案标注 `基于 RSRP` / `From RSRP`（当 `rsrpDbm` 也为 `null` 时显示 `--`）。
  - Tooltip、告警详情与诊断摘要在 `signalBar === null` 时直接展示 `rsrpDbm`（省略 `/ --`）；在 `roamStatus === ""` 时省略漫游标注，避免误标为“本地 / Home”。
- **备选方案**：在 `main.tsx` 中分别维护质量等级函数和信号柱估算函数。
- **理由**：单一纯函数消除阈值交叉与漂移风险，方便直接对临界值（`-85`、`-95`、`-104`、`-112`、`signalBar: 0`、全缺失）编写单元测试。

### Decision 5: 明确静态插件名与运行时设备名边界，集中参数化文案
- **选择**：
  - **静态插件元信息**（`orca-plugin.json` 的 `id`、命令 ID `f50.*`、插件标题）：保持现有 ID 与主名称不变以维持兼容，仅更新 `orca-plugin.json` 与 `package.json` 的描述文案补充说明支持中兴 V50。
  - **运行时设备文案**：在 `src/shared/i18n.ts` 提供 `formatDeviceName(modelName)`（`MU3353` → `F50 Pro`，`V50` → `V50`，未知/未连入回退 `F50 Pro / V50` 或中性默认名）与 `formatDeviceShortTag(modelName)`（`MU3353` → `F50`，`V50` → `V50`，未连入回退 `F50`）。
  - 所有运行时文本——包括 `worker/index.ts` 的状态栏、悬停提示、桌面通知、打开面板/暂停/恢复命令反馈，`alert-engine.ts` 的告警标题/详情/短标签，以及 `i18n.ts` 的 `footerPaused`、`footerOffline`、`footerConnecting`、`diagHeader`、`offlineTitle`、`offlineDesc`、`connectingTitle`——统一消费上述辅助函数，并在实现阶段做一次全局 `F50` / `MU3353` 硬编码排查。
- **备选方案**：在各模块里分别做 `if (modelName === 'V50')` 判断，或仅改面板主标题。
- **理由**：避免 V50 用户在暂停、离线、恢复、命令反馈或复制诊断摘要时看到残留的 `MU3353` / `F50 Pro` 违和文案。

## Risks / Trade-offs

- **[Risk] V50 切到 4G 时可能返回不同的信号字段（如 `lte_rsrp` 或 `rssi`）** → 当前采集已请求 `lte_rsrp` 且在 `4G` 制式下优先取 `lte_rsrp`、回退 `Z5g_rsrp`；若未来实测 V50 4G 态字段不同，可在 `parseF50Response` 中低成本补充回退字段。
- **[Risk] 仅连接过一次 V50 后断网/暂停，此时 `latestSnapshot` 仍保留 V50 档案** → 离线/暂停态正应该沿用最近识别到的设备名（`V50`），直到连入另一台受支持设备时才切换并重置状态；未连入过任何设备时使用中性默认文案。
- **[Trade-off] 保持插件静态名称与命令 ID 不变** → 避免破坏 Orca 插件市场标识、已有用户配置与快捷键，同时在运行期全链路准确展示当前连接的实际设备型号。
