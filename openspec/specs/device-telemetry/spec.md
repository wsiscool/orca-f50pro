# device-telemetry Specification

## Purpose

提供对中兴 F50 Pro (`MU3353`) 公开状态接口的免登录只读采集、外网连通性探活及低功耗自适应轮询能力，在保护设备嵌入式 Web 服务性能与充电宝续航的前提下持续获取准确网络与温控遥测数据。

## Requirements

### Requirement: 免登录合并状态采集
系统 SHALL 通过单次 `multi_data=1` 请求访问 F50 Pro 公开状态接口获取实时遥测字段，并在请求时绕过系统或 VPN 代理，携带 `Referer` 请求头及超时保护。

#### Scenario: 成功采集 5G SA 实时状态
- **WHEN** 宿主已连接 F50 Pro 热点且采集器触发一次轮询
- **THEN** 系统在单次 HTTP 请求中获取 `model_name`、`wa_inner_version`、`network_provider`、`network_type`、`signalbar`、`Z5g_rsrp`、`lte_rsrp`、`ppp_status`、`simcard_roam`、`wifi_onoff_state`、`battery_charging`、`battery_pers`，并解析为结构化快照（5G 优先取 `Z5g_rsrp`，4G 回落取 `lte_rsrp`；不依赖无电池机型上的假电池常量 `battery_temp`）

#### Scenario: 宿主开启公司 VPN 或系统 HTTP 代理
- **WHEN** 宿主系统环境变量或操作系统配置了 HTTP/HTTPS 代理，但本机路由可达 `192.168.0.1`
- **THEN** 采集请求 MUST 直连目标网关而不经过代理，正常返回设备状态快照

#### Scenario: 非目标设备响应校验
- **WHEN** 网关返回非 JSON、HTTP 错误，或 `model_name` 经去空格与大小写归一化后不等于 `MU3353`
- **THEN** 系统将本次采样标记为非目标设备/不可用，不覆盖既有设备基础档案且不抛出未捕获异常

### Requirement: 单飞防并发与统一频率下限保护
系统 MUST 保证同一时刻最多只有一个在途设备采集请求，并在超时、暂停或插件卸载时主动中止在途请求并释放单飞锁；所有采集入口（定时轮询与手动刷新）MUST 共享 `>= 10` 秒的最小请求间隔下限，以防止阻塞 F50 Pro 嵌入式 GoAhead Web 服务。

#### Scenario: 在途请求未完成时触发手动刷新
- **WHEN** 上一次采集请求仍在等待响应期间，用户或定时器再次触发刷新
- **THEN** 系统复用或忽略重复触发，不向 `192.168.0.1` 发出并发 HTTP 请求

#### Scenario: 手动刷新受最小间隔保护
- **WHEN** 用户在距离上次设备请求不足 `10` 秒内点击手动刷新
- **THEN** 系统不向 `192.168.0.1` 发出新请求，直接沿用当前最新快照并提示节流状态

#### Scenario: 用户配置过短的轮询间隔
- **WHEN** 用户将 `pollIntervalSec` 设置为小于 `10` 的数值
- **THEN** 系统将其钳位至 `10` 秒生效，默认值为 `20` 秒

#### Scenario: 暂停或卸载中止在途请求
- **WHEN** 存在在途采集请求期间用户暂停监控或宿主卸载插件
- **THEN** 系统立即中止在途 HTTP 请求并释放单飞锁，且已取消请求的异步回调 MUST NOT 重新启动后续轮询定时器

### Requirement: 离线自动退避与恢复
系统 SHALL 根据连续采集结果在在线轮询与离线退避模式间自动切换，并将离线退避周期钳位在 `60~120` 秒区间，避免未连接 F50 Pro 热点时持续空耗宿主资源。

#### Scenario: 切换至非 F50 Pro 网络自动退避
- **WHEN** 设备网关连续 `2` 次超时、不可达或非 `MU3353` 设备
- **THEN** 系统将设备状态切换为 `offline`，并将轮询周期钳位在 `60~120` 秒区间（默认 `90` 秒）静默探测

#### Scenario: 重新连回 F50 Pro 自动恢复
- **WHEN** 处于离线退避状态时探测到目标网关成功返回有效的 `MU3353` 快照
- **THEN** 系统立即恢复为 `online` 状态并切回正常 `pollIntervalSec` 轮询周期

### Requirement: 外网连通性轻量化探活
系统 SHALL 在 F50 Pro 网关可达且蜂窝状态为精确已连接时，对可配置的轻量化 HTTP 204 探活 URL（默认 `http://connect.rom.miui.com/generate_204`）执行应用层真实往返探活，并严格校验 `204` 状态码以规避 TUN 代理裸 TCP 假阳性与认证门户/代理拦截页 `200` 误判。

#### Scenario: 网关可达且外网返回精确 204
- **WHEN** 设备采集成功、蜂窝状态为 `connected`，且外网 HTTP 探活在超时时间内返回精确 `204` 状态码
- **THEN** 快照记录 `internetReachable: true` 及应用层往返延迟毫秒数

#### Scenario: 网关可达但外网超时或返回非 204 状态码
- **WHEN** 设备采集成功且蜂窝状态为 `connected`，但外网 HTTP 探活超时、连接失败或返回非 `204` 状态码（如认证门户 `200` 或 `302`）
- **THEN** 快照记录 `internetReachable: false`，供告警引擎进行“疑似蜂窝假在线/断流”防抖判定

### Requirement: 有界内存趋势缓存
系统 SHALL 仅在内存中按 `30` 分钟时间窗口与最大 `180` 条容量上限保留近期采样点，不向磁盘持续写入高频遥测日志。

#### Scenario: 长时间运行与高频轮询下内存占用受控
- **WHEN** 插件在 `10` 秒最小轮询间隔下连续运行超过 `30` 分钟
- **THEN** 超过 `30` 分钟的旧采样点自动淘汰，且缓存条数始终不超过 `180` 条上限
