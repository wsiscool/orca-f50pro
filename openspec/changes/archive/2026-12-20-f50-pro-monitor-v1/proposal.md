# Proposal

## Why

在高频出差与强铝合金屏蔽无尘车间场景下，使用中兴 F50 Pro (`MU3353`) 搭配充电宝供电时，常驻浏览器打开 `http://192.168.0.1` 会每 1~2 秒轮询后台、阻止设备 CPU 休眠并加剧耗电与发热；而完全关闭后台又无法及时发现信号骤降、机身升温或蜂窝“假在线断流”。我们需要一个轻量、低功耗、UI 清晰直观的原生 Orca 插件（V1 免登录只读版），在 Orca 状态栏与监控面板中静默接管设备健康感知与异常提醒。

## What Changes

- 新增基于 Orca Plugin Manifest v2（`trusted-worker` + Preact 面板）的 `orca-f50pro` 插件项目骨架、TypeScript 类型定义与 `./plugin` 清洁打包脚本。
- 实现免登录只读采集与外网探活：单次 `multi_data=1` 直连 `http://192.168.0.1/goform/goform_get_cmd_process`（强制绕过系统/VPN 代理、携带 `Referer`、单飞防并发），配合轻量化应用层 HTTP 204 外网探活（默认 `http://connect.rom.miui.com/generate_204`，避免本机 TUN 代理截获裸 TCP 握手造成误判）实现自适应轮询与离线退避。
- 实现无尘车间/出差场景异常诊断与告警引擎：支持弱信号（RSRP / 信号格）、高温、蜂窝断开/假在线断流、5G 回落 4G 判定，内置连续触发防抖与告警冷却，通过 Orca 状态栏变色与桌面通知提醒。
- 实现高质感、低开销的原生简体中文监控 UI：底部状态栏常驻紧凑摘要（悬停查看详情、点击弹出状态通知摘要），右侧边栏监控面板展示健康概览、实时信号/温度核心指标、轻量纯 SVG 趋势折线图（内存环形缓冲）与快捷操作；面板未打开时零渲染开销，完整适配 Orca 深浅色主题变量。
- 仅请求最小权限（`settings:own`、`notifications:show`），不涉及管理员登录态、密码存储或配置写入（留作 V2 扩展）。

## Capabilities

### New Capabilities

- `device-telemetry`: 免登录只读采集 F50 Pro (`MU3353`) 公开状态接口、外网连通性探活、强制直连防代理、单飞防并发与自适应低功耗轮询/离线退避。
- `health-alerts`: 基于实测字段的弱信号、高温、蜂窝断开/假在线及 5G 回落判定，含连续触发防抖、告警冷却去重与 Orca 桌面通知联动。
- `monitor-ui`: Orca 底部状态栏实时状态呈现、原生深浅色主题适配的 Preact 监控面板、轻量纯 SVG 信号/温度趋势图、面板按需推送与快捷交互（刷新、暂停/恢复、复制诊断摘要）。

### Modified Capabilities

<!-- 无既有 spec 修改 -->

## Impact

- **新增插件产物**：`orca-plugin.json`、`package.json`、`tsconfig.json`、`scripts/build.mjs`、`src/worker/*`、`src/panel/*`、`src/shared/*`、`tests/*` 及清洁打包目录 `./plugin`。
- **外部依赖**：运行期仅依赖 `preact`（面板 UI），Worker 全部使用 Node 22 内置模块（`node:http`、`node:net`），构建期使用 `esbuild` + `typescript`，零外部 CDN/网络资源。
- **兼容性与权限**：目标 `engines.orca >= 1.4.248`，Manifest v2 `pluginApi: 1`，权限限定在 `settings:own` 与 `notifications:show`。
- **性能红线**：轮询间隔强制下限 `>= 10s`、单飞串行请求、离线自动退避、内存环形队列有界缓存，确保不阻塞 F50 Pro 嵌入式 GoAhead Web 服务、不干扰宿主 Orca 流畅度。
