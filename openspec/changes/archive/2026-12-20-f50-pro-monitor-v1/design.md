# Design

## Context

参见 [proposal.md](./proposal.md) 了解背景与动机。本设计需要同时满足三类硬约束：
1. **设备端性能边界**（见仓库根目录 `technical-notes.md`）：F50 Pro (`MU3353`) 运行轻量嵌入式 GoAhead Web 服务，仅支持低频串行 `multi_data=1` 轮询；高并发或秒级刷新会阻止 CPU 休眠、升高机身温度并阻塞后台。
2. **实测免登录接口边界**：已实测可用字段为 `model_name`、`wa_inner_version`、`network_provider`、`network_type`、`signalbar`、`Z5g_rsrp`、`lte_rsrp`、`battery_temp`、`ppp_status`、`simcard_roam`、`wifi_onoff_state`、`battery_charging`、`battery_pers`。实时速率与接入设备数在未登录态返回空，V1 不做依赖。
3. **Orca 插件运行时规范**（参考同级 `orca-sftp` 经验）：采用 Orca Plugin Manifest v2（`execution: "trusted-worker"`、`pluginApi: 1`、`engines.orca >= 1.4.248`），通过 `esbuild` 打包为零 `node_modules` 的 `./plugin` 目录并通过 `orca plugin validate ./plugin --json` 校验。

## Goals / Non-Goals

**Goals:**
- **极致低开销**：Worker 空闲/离线退避时接近 0% CPU，不派生外部子进程，不写高频磁盘日志，状态栏 IPC 去重，面板关闭时零渲染开销。
- **高可用直连**：在宿主开启公司 VPN / 系统 HTTP 代理时依然稳定直连 `192.168.0.1`。
- **原生级 UI 质感**：无缝融入 Orca 深浅色主题，信息层级一目了然，纯 SVG 趋势图直观辅助车间找信号位与控温，面板包体轻量、交互零抖动。
- **可测试与可维护**：采集解析、探活、调度退避、告警状态机与 Orca 宿主 API 解耦，全部可用 Node 原生 `node --experimental-strip-types --test` 独立单测。

**Non-Goals:**
- 不实现管理员登录、密码加密存储、双网切卡或修改路由器设置（留作 V2）。
- 不引入 ECharts / Chart.js / Tailwind 等重型前端依赖，不请求任何外部 CDN 字体或图标。
- 不持久化跨重启的历史时序数据库。

## Decisions

### 1. 插件载体与最小权限边界
- **选择**：采用 `statusBarItems`（常驻底部状态栏）+ 右侧边栏监控面板（`panels`，原生支持 `orca plugin open` 唤起与 `orca plugin shot` 渲染截图验收）+ `commands` + `settings`。权限仅声明 `settings:own` 与 `notifications:show`。类型定义通过 `orca plugin types` 对齐当前宿主版本。
- **理由**：F50 Pro 监控属于“常驻低打扰感知 + 偶发点开看详情/找信号位”，不需要像 `orca-sftp` 那样占满主编辑区双栏，也不需要读写工作区文件或密钥库。
- **备选方案**：使用 `customEditors` + 自定义后缀文件（如 `.orcaf50`），虽可全宽展示但打开路径偏重，作为后续需要扩展大屏诊断时的备选。

### 2. 采集客户端：Node 原生 `node:http` 短连接直连与硬超时中止
- **选择**：使用 `node:http.request` 直接向 `http://192.168.0.1/goform/goform_get_cmd_process` 发起单次 `multi_data=1` GET 请求，设置 `agent: false`、`headers: { Referer: '<gateway>/index.html', Connection: 'close' }`，并通过 `AbortSignal.any([stopSignal, AbortSignal.timeout(4000)])` 绑定硬超时与外部取消信号，同时在 `'timeout'` 事件中显式 `req.destroy(new Error('Request timeout'))`，在 `finally` 中保证释放单飞锁。
- **目标设备与数据清洗**：严格校验 `model_name.trim().toUpperCase() === 'MU3353'`，非目标路由器响应直接判定为非目标设备；`ppp_status` 归一化为精确枚举 `connected | disconnected | connecting | unknown`（精确匹配 `ipv4_connected`/`ipv6_connected`/`ipv4_ipv6_connected`/`ppp_connected`/`connected` 等，严禁 `includes('connected')` 子串匹配）；RSRP（允许区间 `[-150, -30]` dBm）与温度（允许区间 `[-20, 100]` °C）遇到空串、`NaN` 或越界值统一解析为 `null`，不参与阈值告警比较。
- **理由**：`node:http` 天然忽略系统 HTTP 代理环境变量；Node `http.request` 的 `timeout` 选项仅触发事件而不会自动中止请求，必须配合 `AbortSignal.timeout()` 与显式 `req.destroy()` 才能防止慢连接永久卡死单飞锁。
- **备选方案**：仅设 `timeout: 4000`（已复现无法终止挂起请求）；`globalThis.fetch`（代理行为受环境影响）。

### 3. 外网探活：轻量应用层 HTTP 204 严格校验
- **选择**：使用 `node:http` / `node:https` 对可配置的轻量化探活 URL（默认 `http://connect.rom.miui.com/generate_204`，`agent: false`、`Connection: close`、`AbortSignal.any([stopSignal, AbortSignal.timeout(3000)])` + `req.destroy()`）发起 GET 请求，**严格校验 `res.statusCode === 204`** 才判定外网连通并记录往返耗时 `latencyMs`。仅在 F50 Pro 网关本次采集成功且归一化 `pppStatus === 'connected'` 时触发。
- **理由**：实测在本机开启 TUN/代理虚拟网卡时，裸 TCP 握手会被本地虚拟网卡在 `1~2ms` 内回包造成假阳性；而认证门户或代理拦截页常返回 `200` 或 `302`，因此不能放宽为任意 `2xx`，必须严格校验 `204`。同时在多网卡宿主环境下无法保证操作系统一定从 F50 Pro 出口路由，因此告警文案明确表述为“疑似蜂窝假在线/断流”。
- **备选方案**：裸 TCP `net.createConnection`（TUN 下假阳性）；任意 `2xx` 判通（会被门户/拦截页 `200` 误判）。

### 4. 性能保护：单飞锁 + 统一频率下限 + 取消生命周期 + IPC 去重
- **单飞锁与统一 `>= 10s` 下限**：`Scheduler` 维护 `inFlight: Promise<void> | null` 与 `lastRequestAtMs`，定时轮询与手动刷新共享同一把单飞锁及 `10s` 最小请求间隔下限；距离上次请求不足 `10s` 的手动刷新直接返回最新缓存快照与节流提示，不向 GoAhead 发请求。
- **可取消生命周期**：`Scheduler` 维护递增 `generation` 编号与当前请求的 `AbortController`。调用 `pause()` 或 `deactivate()` 时立即 `abort()` 在途请求并递增 `generation`，确保任何延迟返回的异步回调既不写入过期状态，也不重新调度 `setTimeout`。
- **自适应周期（上下限双钳位）**：
  - `ONLINE`：按 `Math.max(10, settings.pollIntervalSec)`（默认 `20s`）链式调度下一次 `setTimeout`。
  - `OFFLINE`：连续失败 `2` 次切换为离线状态，按 `clamp(settings.offlineBackoffSec, 60, 120)`（默认 `90s`）静默探测。
  - `PAUSED`：中止在途请求并清除定时器，零网络与零 CPU 消耗。
- **状态栏 IPC 去重**：状态栏 `text` 与 `tooltip` 仅由稳定的设备/健康/信号/温度/告警摘要构成，**不包含每次轮询必变的精确时间戳**（精确 `上次更新 HH:mm:ss` 放在面板底部栏展示）；缓存上一次发送的 `{ text, tooltip, tone, icon }` 序列化键，无实质变化时跳过 `statusBar.update` IPC。
- **时间窗 + 容量双上限内存缓存**：按 `30` 分钟滑动窗口淘汰过期点，并设置 `180` 点容量上限（`30 min / 10s = 180`），内存占用 `< 40KB`，零磁盘写入。

### 5. UI 设计与零空转渲染架构
- **视觉层次（一屏可读、低视觉噪音）**：
  1. **顶部 Header**：设备名称与固件角标 + 实时状态胶囊（`在线` / `告警` / `离线` / `已暂停`）+ 紧凑图标按钮（`刷新`、`暂停/恢复`、`复制诊断`）。
  2. **条件诊断横幅**：仅在存在活跃告警时展开，使用柔和语义底色（Warning 琥珀 / Danger 绯红）展示问题原因 + 针对性现场建议（如“建议移至高处/靠走道，避免充电宝掉电翻倍”）。
  3. **四宫格核心 KPI 卡片**（窄屏 `< 520px` 自动折为 2 列或单列，无横向溢出）：
     - **蜂窝信号**：大号 `tabular-nums` 等宽显示 `-91 dBm` + 5 格精致阶梯信号柱（纯 CSS/SVG）+ 强/良/中/弱语义徽标；
     - **机身温度**：大号 `30°C` + 温控区间进度条（`< 40°C` 绿、`40~44°C` 琥珀、`>= 45°C` 红）；
     - **网络与运营商**：`中国联通`（`UNICOM` 映射中文名，兼容电信 `TELECOM`）+ 制式标签（`5G SA` / `5G NSA` / `4G LTE`）+ 漫游状态；
     - **外网连通性**：`连通正常 · 24ms` / `疑似假在线` / `未拨号` + `ppp_status` 简要状态。
  4. **近期趋势微图（纯 SVG，零图表库）**：
     - 两张轻量 SVG 折线/渐变面积图（**信号 RSRP dBm** 与 **温度 °C**），阈值虚线**动态读取当前用户配置**（`settings.minRsrpDbm` / `settings.maxTempC`，不写死默认值），带最新值圆点高亮及 `最低 / 当前 / 最高` 数值摘要；
     - 仅在采样数 `>= 2` 时渲染曲线，不足时展示简洁等待骨架提示。
  5. **底部信息条**：型号 `MU3353`、固件版本、精确上次更新时间（`HH:mm:ss`）与下一次轮询周期提示。
- **复制诊断摘要实现路径**：由于 Orca Worker 官方 API 无剪贴板写入能力，复制操作收敛在面板侧触发——优先调用 `navigator.clipboard.writeText(summary)`，失败时降级使用隐藏 `<textarea>` + `document.execCommand('copy')`，若 WebView 权限仍拒绝则内联展开一个已自动全选的只读诊断文本框供用户 `Ctrl+C` 复制；命令面板暴露 `f50.showStatus`（点击状态栏展示实时摘要并提示在右侧边栏打开监控面板，因当前 Orca 1.4.x 宿主未提供 Worker 编程打开侧边栏面板的 API）、`f50.refresh`、`f50.togglePause`。
- **状态栏极简文案与枚举归一化**：
  - 正常态：`联通 5G · -91dBm · 30°C`（短小防截断）；告警态聚焦主因：`⚠ F50 假在线`、`🔥 F50 46°C`、`⚠ F50 弱信号`，完整字段放入 `tooltip`。
  - 枚举归一化：`SA`→`5G SA`、`ENDC`/`NSA`→`5G NSA`、`LTE`/`LTE_A`→`4G`、`NO_SERVICE`/空→`无服务`；`UNICOM`/`CHN-UNICOM`→`联通`、`TELECOM`/`CHN-CT`→`电信`。
- **主题与样式系统**：复用 `orca-sftp` 的 `--orca-*` CSS 变量体系（`--orca-bg`、`--orca-bg-elevated`、`--orca-border`、`--orca-text`、`--orca-text-muted`、`--orca-accent`、`--orca-font-sans`、`--orca-font-mono`），完整支持 `@media (prefers-color-scheme: light)` 浅色模式回退；数字指标统一启用 `font-variant-numeric: tabular-nums` 防止刷新抖动。
- **低开销状态同步与零空转**：面板挂载后通过 `panel.getState` 拉取完整快照与历史点；Worker 每次有效采样最多推送一次 `orca.panels.post('state.updated', ...)`，并在暂停、恢复、配置变更时立即推送（无打开面板时宿主自动 no-op）；面板侧监听 `document.visibilityState`，不可见时跳过重绘，重新可见时主动调用 `panel.getState` 同步最新快照，无需维护易漂移的 `panelActive` 心跳；无 CSS 无限循环高耗能动画（禁止重绘模糊阴影/高频呼吸动画），保持极低 GPU 合成开销。

### 6. 告警引擎状态机（纯函数可测）
- 将 `AlertEngine` 设计为无副作用状态类，输入 `(snapshot, settings, nowMs)` 输出 `{ activeAlerts, primaryAlert, newlyTriggeredToNotify, healthTone }`。
- 内置 5 条规则并按确定性优先级排序：`cellular-disconnected` > `false-online` > `high-temp` > `weak-signal` > `fallback-4g`（其中 `fallback-4g` 仅在 `settings.notifyFallbackTo4G === true` 时参与活跃告警评估，默认关闭时不进入 `activeAlerts`，避免正常回落 4G 导致状态栏变黄）。
- **无效采样处理规则**：无效数值（`null`、`NaN`）与 `pppStatus` 为 `connecting`/`unknown` 时跳过阈值比较；若对应告警尚未激活，则打断并重置 `consecutiveCount = 0`；若对应告警已激活，则保持活跃直至收到有效恢复读数。
- **部分恢复重算**：某项告警收到有效恢复读数后立即清除并清零计数；`primaryAlert` 与 `healthTone` 始终按剩余 `activeAlerts` 最高优先级重新计算，仅当 `activeAlerts` 为空时恢复正常色调。
- 每条规则独立维护 `consecutiveCount` 与 `lastNotifiedAt`，满足防抖次数后进入活跃态，且仅在距离上次通知 `>= cooldownMin` 且 `notifyOnAlert === true` 时触发桌面通知。

## Risks / Trade-offs

- **[Risk] 4G 回落或电信切卡时，部分字段值格式可能与当前联通 5G SA 实测值略有差异（如 `lte_rsrp`、`network_provider` 字符串形式）** → 解析层做宽容映射与安全数值解析（兼容 `Z5g_rsrp` / `lte_rsrp` 回退、识别 `UNICOM`/`TELECOM`/`CHN-UNICOM`/`CHN-CT` 等常见值，异常空值安全降级为 `null` 而非 `NaN`）。
- **[Risk] 部分内网/代理策略可能拦截默认 HTTP 204 探活地址** → `probeUrl` 设为可配置项（默认 `http://connect.rom.miui.com/generate_204`，也可切换为其他可控 204/HTTP 接口），并在设置描述中说明。
- **[Risk] Orca Manifest v2 对侧边面板 `panels` 与 `customEditors` 的字段校验可能有版本差异** → 在实现阶段第一步即运行 `orca plugin validate ./plugin --json` 验证清单格式，确保完全通过官方校验器。
- **[Risk] 内存环形缓存重启即清空** → V1 明确以零磁盘写入与轻量化优先，30 分钟内存窗口已覆盖车间找摆放位与即时排障核心场景。
