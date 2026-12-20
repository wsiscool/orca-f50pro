# Tasks

## 1. Shared Types, Device Naming & Signal Presentation

- [x] 1.1 在 `src/shared/types.ts` 中将 `NetworkGeneration` 扩展为包含 `'5G'`，并运行 `tsc -p . --noEmit` 验证类型兼容
- [x] 1.2 在 `src/shared/i18n.ts` 中新增 `formatDeviceName`、`formatDeviceShortTag`、`evaluateSignalPresentation`（统一 RSRP 质量等级、颜色与估算格数阈值，并保证 `signalBar === 0` 保留真实 0 格、`signalBar` 与 `rsrpDbm` 同为 `null` 时返回未知与 0 格），更新 `formatShortNetworkGen` 支持 `'5G'`，参数化 `UiStrings` 中硬编码 `MU3353`/`F50 Pro` 的页脚、离线/连接中文案与诊断标题，且空 `roamStatus` 不误标为“本地”
- [x] 1.3 在 `tests/i18n.test.ts` 中补充设备名映射、`'5G'` 短制式、RSRP 各临界值（`-85`/`-95`/`-104`/`-112`）、`signalBar: 0` 保留真实 0 格、双缺失未知态及空 `roamStatus` 的单元测试，运行 `node --experimental-strip-types --test tests/i18n.test.ts` 验证通过

## 2. Telemetry Client & Scheduler Multi-Model Support

- [x] 2.1 在 `src/worker/f50-client.ts` 中将型号校验扩展为白名单（`MU3353`、`V50`）并做去空白与大小写归一化（`v50` / ` V50 ` → `V50`），更新非目标设备错误信息列出受支持型号，将 `'5G'` / `'NR5G'` / `'5G_ONLY'` 归一化为 `'5G'`，确保 V50 缺省的 `signalbar` / `simcard_roam` / `wifi_onoff_state` 保持为 `null`/空值
- [x] 2.2 在 `src/worker/scheduler.ts` 中检测有效快照的 `modelName` 变化（如 `MU3353 ↔ V50`），切换设备时先清空 `history` 再写入新设备采样点，避免跨设备 RSRP 历史曲线混合
- [x] 2.3 在 `tests/f50-client.test.ts` 与 `tests/scheduler.test.ts` 中补充 V50 真机响应（`V50_V1.0.0B27`、`v50`/`V50` 归一化、`network_type: "5G"`、`Z5g_rsrp: -76`、缺失 `signalbar`）、非目标型号拒收以及跨设备切换清空历史缓存的单元测试，运行对应测试文件验证通过

## 3. Alert Engine & Worker Runtime Integration

- [x] 3.1 更新 `src/worker/alert-engine.ts`：在 `AlertEngine` 内部跟踪 `lastModelName`，跨设备切换时自动调用 `this.reset()` 清空 5G 历史状态、连续计数、活跃告警与冷却记录；将 `'5G'` 纳入 `is5G`；新增 `fallbackNotifiedForCurrent5G` 标志（仅观测到 5G 或 `reset()` 时清零），确保单次 5G → 4G 回落仅通知一次（持续 4G 超冷却期及中途切换回落开关均不重复弹窗，恢复 5G 后再回落才允许下一次通知）；按当前设备名/短标签动态生成告警详情与 `shortLabel`，且 `signalBar === null` 时省略冗余 `/ --`
- [x] 3.2 在 `tests/alert-engine.test.ts` 中补充以下单元测试并验证通过：`F50 Pro → V50` 切换重置告警与 5G 历史状态、`V50 → F50 Pro` 切换重置告警状态、V50 缺省 `signalBar` 时基于 `rsrpDbm` 触发与恢复弱信号告警、V50 外网探活失败（`false-online`）与蜂窝断网（`cellular-disconnected`）告警、`5G -> 4G` 回落单次通知（持续 4G 超冷却期不重复、期间关闭再开启 `notifyFallbackTo4G` 不重复、恢复 5G 再回落后可再次通知）
- [x] 3.3 更新 `src/worker/index.ts` 中的状态栏文本、悬停提示、桌面通知标题以及命令反馈（`f50.showStatus` 打开面板/摘要通知、`f50.togglePause` 暂停/恢复反馈）统一使用动态设备名称（确保 V50 暂停、离线、恢复后设备名称保持一致），且在 `signalBar === null` 时省略 `/ --`、`roamStatus === ""` 时省略漫游标注，运行 `tsc -p . --noEmit` 验证通过

## 4. Monitor Panel UI, Manifest & Documentation

- [x] 4.1 更新 `src/panel/main.tsx`：接入共享的 `evaluateSignalPresentation` 与动态设备文案（面板标题、页脚、离线/暂停/连接中状态、诊断摘要），`signalBar === null` 时将指标格切为“信号质量 + 基于 RSRP”（双缺失展示未知态），`signalBar === 0` 保留真实 0 格，且 `roamStatus === ""` 时省略副标题漫游前缀，运行 `tsc -p . --noEmit` 验证通过
- [x] 4.2 同步更新 `orca-plugin.json`、`package.json`、`README.md` 与 `README.zh-CN.md` 的描述与支持型号说明（补充已实测中兴 V50 `V50_V1.0.0B27` 免登录兼容信息），并执行一次全局 `F50` / `MU3353` 硬编码排查，确认静态插件元信息与运行时设备文案边界清晰无遗漏

## 5. End-to-End Verification

- [x] 5.1 运行完整类型检查（`tsc -p . --noEmit`）、全部单元测试（`node --experimental-strip-types --test tests/*.test.ts`）、构建脚本（`node scripts/build.mjs`）及 `orca plugin validate ./plugin --json`，确认全部通过
- [x] 5.2 运行 `openspec validate add-zte-v50-support --strict` 确认规范校验无误，并在归档前复核所有需求场景已满足
