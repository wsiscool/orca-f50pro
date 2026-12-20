# health-alerts Specification

## Purpose

基于 F50 Pro 遥测快照与外网探活结果识别无尘车间与出差场景中的典型网络与温控异常（弱信号、高温、蜂窝断网/假在线、5G 回落），通过防抖与冷却机制向用户提供低打扰、可操作的健康告警。

## Requirements

### Requirement: 弱信号异常判定
系统 SHALL 仅使用有效解析的信号强度（RSRP 或信号格数）参与阈值比较，在连续多次采样超标后触发弱信号告警；对 `null`、空字符串或越界无效读数 MUST 跳过阈值比较：若另一项信号指标有效（例如 V50 仅返回 `Z5g_rsrp` 而 `signalbar` 为 `null`），系统仍依据有效指标完成触发或恢复判定；仅当两项指标均无效时，未激活告警打断并重置连续计数，已激活告警保持现状直至收到有效恢复读数。

#### Scenario: 持续弱信号触发告警
- **WHEN** 连续 `debounceCount` 次（默认 `3` 次）有效采样满足 RSRP `<= minRsrpDbm`（默认 `-105` dBm）或 `signalbar <= minSignalBar`（默认 `1`）
- **THEN** 系统激活 `weak-signal` 告警，提示当前信号极弱并建议将设备移至高处或靠走道位置以降低发射功耗

#### Scenario: V50 缺省 signalbar 时仅凭 RSRP 正常判定触发与恢复
- **WHEN** 设备为 V50 且每次采样 `signalBar` 为 `null`，`rsrpDbm` 连续 `debounceCount` 次 `<= minRsrpDbm`，随后恢复为 `> minRsrpDbm`
- **THEN** 系统按 `rsrpDbm` 正常激活 `weak-signal` 告警，并在 `rsrpDbm` 恢复后自动解除告警，不因 `signalBar` 缺失而误判或卡死

#### Scenario: 瞬时信号波动或无效读数打断未触发计数
- **WHEN** 弱信号连续 `2` 次后出现一次 RSRP 与信号格均为空字符串/越界的无效读数，再出现 `1` 次弱信号
- **THEN** 无效读数打断并重置尚未触发的连续计数，不触发弱信号告警；若告警此前已激活，无效读数不提前解除告警，须等待有效恢复读数后解除

### Requirement: 蜂窝断网与疑似假在线断流判定
系统 SHALL 先将受支持设备（F50 Pro 或 V50）的 `ppp_status` 归一化为精确枚举（`connected` / `disconnected` / `connecting` / `unknown`），避免字符串子串匹配将 `disconnected` 误判为已连接，并结合外网探活结果触发高优先级告警。

#### Scenario: 疑似蜂窝假在线断流告警
- **WHEN** 受支持设备（F50 Pro 或 V50）网关可达、归一化蜂窝状态精确为 `connected`，但外网探活连续 `debounceCount` 次（默认 `3` 次）失败
- **THEN** 系统激活 `false-online`（danger 级别）告警，使用当前设备名称提示“疑似蜂窝假在线/断流”，可等待设备看门狗自愈或手动干预

#### Scenario: 蜂窝明确未拨号断网告警
- **WHEN** 受支持设备（F50 Pro 或 V50）网关可达，且归一化蜂窝状态连续 `debounceCount` 次为 `disconnected`
- **THEN** 系统激活 `cellular-disconnected`（danger 级别）告警，使用当前设备名称提示蜂窝网络未连接

#### Scenario: 未知或正在拨号状态不误报断网
- **WHEN** 归一化蜂窝状态为 `connecting` 或 `unknown`
- **THEN** 系统不触发 `cellular-disconnected` 或 `false-online` 告警

### Requirement: 多告警优先级排序
系统 SHALL 在多个异常同时存在时按确定性优先级排序展示主因：`cellular-disconnected` > `false-online` > `weak-signal` > `fallback-4g`。

#### Scenario: 弱信号与假在线并存时突出最高优先级主因
- **WHEN** 设备同时处于 `false-online` 与 `weak-signal` 活跃告警状态
- **THEN** 状态栏以 `false-online` 作为主告警文案与 `danger` 色调展示，面板告警横幅按优先级依次列出全部活跃告警

### Requirement: 5G 回落 4G 温和感知
系统 SHALL 在网络制式由 5G（包括 `5G SA`、`5G NSA` 以及不区分 SA/NSA 的通用 `5G`）回落至 4G/LTE 且持续稳定时记录状态变化，并按用户配置决定是否发送桌面通知；开启回落通知时，每次真实的 5G → 4G 稳定回落 MUST 仅通知一次，持续停留在 4G 即使超过冷却期也不重复通知，需恢复至 5G 后再次回落才允许下一次通知（同时遵守全局通知开关与冷却限制）。

#### Scenario: 启用回落通知时稳定回落 4G
- **WHEN** 网络制式从 5G（含 `5G SA`、`5G NSA` 或 V50 返回的 `5G`）切换为 4G 并连续保持 `2` 次采样，且 `notifyFallbackTo4G` 为 `true`
- **THEN** 系统触发一次温和提示通知，告知设备已平滑回落至 4G；若设备此后持续停留在 4G 超过 `cooldownMin`，系统不再重复发送回落通知，直至重新恢复 5G 后再次稳定回落至 4G 时（且满足冷却限制）才允许下一次通知

#### Scenario: 默认静默回落模式
- **WHEN** `notifyFallbackTo4G` 保持默认值 `false` 且设备回落至 4G
- **THEN** 系统仅在状态栏与面板中更新制式徽章，不将 `fallback-4g` 纳入活跃告警列表，不改变状态栏告警色调且不弹出桌面通知

### Requirement: 告警冷却去重与自动解除
系统 MUST 对同类告警实施冷却期去重，并在指标恢复正常后自动清除该项活跃告警；若仍有其他活跃告警，则按剩余告警重新计算主因与状态栏色调，全部解除后才恢复正常色调。

#### Scenario: 冷却期内不重复弹窗
- **WHEN** 某类告警在 `cooldownMin`（默认 `10` 分钟）内持续处于异常状态
- **THEN** 系统保持界面告警标识可见，但不再重复发送 Orca 桌面通知

#### Scenario: 单一异常恢复后恢复正常色调
- **WHEN** 仅有一项活跃告警且其指标恢复到安全范围
- **THEN** 系统自动清除该项活跃告警，活跃告警列表为空并将状态栏色调恢复为正常等级

#### Scenario: 多告警部分恢复后按剩余最高优先级重算
- **WHEN** 设备同时存在 `cellular-disconnected` 与 `weak-signal` 告警，随后蜂窝恢复连接但信号仍处于极弱状态
- **THEN** 系统仅清除 `cellular-disconnected` 告警，并重新计算剩余活跃告警优先级，将状态栏更新为 `weak-signal` 主因与 `warning` 色调

#### Scenario: 用户关闭桌面通知开关
- **WHEN** 用户在插件设置中将 `notifyOnAlert` 设为 `false`
- **THEN** 系统仍更新状态栏色调与面板告警横幅，但不调用 Orca 桌面通知接口

### Requirement: 跨设备切换重置告警状态
系统 MUST 跟踪当前活跃的有效设备型号；当收到与上一有效采样不同受支持型号的快照（例如从 `MU3353` 切换至 `V50`，或从 `V50` 切换至 `MU3353`）时，系统 MUST 在评估新样本前重置告警引擎的全部内部状态（包括 5G 历史标志、连续异常计数、活跃告警与通知冷却记录），防止上一台设备的告警状态串扰至新设备。

#### Scenario: F50 Pro 切换至 V50 后重置告警状态
- **WHEN** F50 Pro 在 5G 弱信号下已累计连续异常计数或激活告警，随后宿主切换连接至 V50（4G 弱信号）
- **THEN** 系统重置 5G 历史状态、连续异常计数、活跃告警与冷却时间后再评估 V50 样本，不会继承 F50 Pro 的计数提前触发弱信号告警，也不会因 V50 处于 4G 而误触发 5G 回落告警

#### Scenario: V50 切换至 F50 Pro 后重置告警状态
- **WHEN** V50 在 5G 下已累计连续异常计数或激活告警，随后宿主切换连接至 F50 Pro
- **THEN** 系统重置告警引擎全部状态后再评估 F50 Pro 样本，不继承 V50 的异常状态或冷却记录
