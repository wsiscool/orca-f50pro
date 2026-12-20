# health-alerts Specification

## Purpose

基于 F50 Pro 遥测快照与外网探活结果识别无尘车间与出差场景中的典型网络与温控异常（弱信号、高温、蜂窝断网/假在线、5G 回落），通过防抖与冷却机制向用户提供低打扰、可操作的健康告警。

## Requirements

### Requirement: 弱信号与高温异常判定
系统 SHALL 仅使用有效解析的信号强度（RSRP 或信号格数）与板载温度参与阈值比较，在连续多次采样超标后触发对应告警；对 `null`、空字符串或越界无效读数 MUST 跳过阈值比较：未激活告警时打断并重置连续计数，已激活告警则保持现状直至收到有效恢复读数。

#### Scenario: 持续弱信号触发告警
- **WHEN** 连续 `debounceCount` 次（默认 `3` 次）有效采样满足 RSRP `<= minRsrpDbm`（默认 `-105` dBm）或 `signalbar <= minSignalBar`（默认 `1`）
- **THEN** 系统激活 `weak-signal` 告警，提示当前信号极弱并建议将设备移至高处或靠走道位置以降低发射功耗

#### Scenario: 瞬时信号波动或无效读数打断未触发计数
- **WHEN** 弱信号连续 `2` 次后出现一次空字符串/越界无效读数，再出现 `1` 次弱信号
- **THEN** 无效读数打断并重置尚未触发的连续计数，不触发弱信号告警；若告警此前已激活，无效读数不提前解除告警，须等待有效恢复读数后解除

#### Scenario: 机身持续高温触发告警
- **WHEN** 连续 `2` 次有效采样满足 `battery_temp >= maxTempC`（默认 `45°C`）
- **THEN** 系统激活 `high-temp` 告警，提示机身温度偏高并注意散热或调整摆放位置

### Requirement: 蜂窝断网与疑似假在线断流判定
系统 SHALL 先将 `ppp_status` 归一化为精确枚举（`connected` / `disconnected` / `connecting` / `unknown`），避免字符串子串匹配将 `disconnected` 误判为已连接，并结合外网探活结果触发高优先级告警。

#### Scenario: 疑似蜂窝假在线断流告警
- **WHEN** F50 Pro 网关可达、归一化蜂窝状态精确为 `connected`，但外网探活连续 `debounceCount` 次（默认 `3` 次）失败
- **THEN** 系统激活 `false-online`（danger 级别）告警，明确提示“疑似蜂窝假在线/断流”，可等待设备看门狗自愈或手动干预

#### Scenario: 蜂窝明确未拨号断网告警
- **WHEN** F50 Pro 网关可达，且归一化蜂窝状态连续 `debounceCount` 次为 `disconnected`
- **THEN** 系统激活 `cellular-disconnected`（danger 级别）告警，提示蜂窝网络未连接

#### Scenario: 未知或正在拨号状态不误报断网
- **WHEN** 归一化蜂窝状态为 `connecting` 或 `unknown`
- **THEN** 系统不触发 `cellular-disconnected` 或 `false-online` 告警

### Requirement: 多告警优先级排序
系统 SHALL 在多个异常同时存在时按确定性优先级排序展示主因：`cellular-disconnected` > `false-online` > `high-temp` > `weak-signal` > `fallback-4g`。

#### Scenario: 高温与假在线并存时突出最高优先级主因
- **WHEN** 设备同时处于 `false-online` 与 `high-temp` 活跃告警状态
- **THEN** 状态栏以 `false-online` 作为主告警文案与 `danger` 色调展示，面板告警横幅按优先级依次列出全部活跃告警

### Requirement: 5G 回落 4G 温和感知
系统 SHALL 在网络制式由 5G（如 `SA`/`NSA`/`ENDC`）回落至 4G/LTE 且持续稳定时记录状态变化，并按用户配置决定是否发送桌面通知。

#### Scenario: 启用回落通知时稳定回落 4G
- **WHEN** 网络制式从 5G 切换为 4G 并连续保持 `2` 次采样，且 `notifyFallbackTo4G` 为 `true`
- **THEN** 系统触发一次温和提示通知，告知设备已平滑回落至 4G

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
- **WHEN** 设备同时存在 `cellular-disconnected` 与 `high-temp` 告警，随后蜂窝恢复连接但机身仍处于高温状态
- **THEN** 系统仅清除 `cellular-disconnected` 告警，并重新计算剩余活跃告警优先级，将状态栏更新为 `high-temp` 主因与 `warning` 色调

#### Scenario: 用户关闭桌面通知开关
- **WHEN** 用户在插件设置中将 `notifyOnAlert` 设为 `false`
- **THEN** 系统仍更新状态栏色调与面板告警横幅，但不调用 Orca 桌面通知接口
