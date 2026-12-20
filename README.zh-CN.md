# Orca F50 Pro 随身 Wi-Fi 监控

[English](./README.md) | **简体中文**

中英双语 **Orca IDE** 插件（`wsiscool.f50-pro-monitor`），用于对 **中兴 F50 Pro (`MU3353`)** 与 **中兴 V50 (`V50`)** 5G 随身 Wi-Fi 进行免登录、低功耗的状态监控与弱网/断流告警，替代常驻浏览器打开 `http://192.168.0.1`（避免网页秒级轮询阻止设备 CPU 休眠与消耗充电宝电量）。

## 核心特性

- **免登录低功耗直连采集**：单次 `multi_data=1` 请求直连 `192.168.0.1`（基于 Node 原生 `node:http`，天然绕过系统与公司 VPN 代理），单飞锁防并发，定时与手动刷新共享 `>= 10s` 下限保护，未连接热点时自动退避至 `60~120s` 静默探测。
- **防误判外网探活**：采用应用层严格 **HTTP `204`** 真实往返探活（默认 `http://connect.rom.miui.com/generate_204`），规避本机 TUN 代理截获裸 TCP 握手造成的假阳性与认证门户 `200` 误判。
- **车间与出差场景告警**：支持蜂窝断网、疑似假在线断流、弱信号（RSRP / 信号格）与可选 5G 回落 4G 提醒；内置确定性优先级、连续触发防抖与同类冷却去重。
- **极简原生 UI 与纯 SVG 趋势**：
  - 底部状态栏常驻紧凑摘要（如 `联通 5G · -91dBm`），点击一键打开右侧「F50 Pro 监控」面板；
  - 面板自动适配 Orca 深浅色主题，采用 `tabular-nums` 等宽数字与零图表库纯 SVG 30 分钟 RSRP 信号趋势图；
  - 离线态以清晰红色标识呈现，隐藏过期指标，面板不可见时跳过重绘。
- **最小权限与隐私保护**：仅声明 `settings:own` 与 `notifications:show`，不读取工作区文件、不保存任何管理员密码；复制诊断摘要采用白名单脱敏字段。

## 适用范围说明

- **已实测型号与固件**：
  - **中兴 F50 Pro (`MU3353`)** / `BD_CNMU3353V1.0.0B12`
  - **中兴 V50 (`V50`)** / `V50_V1.0.0B27`（免登录返回 `model_name`、`wa_inner_version`、`network_provider`、`network_type: "5G"`、`ppp_status` 与真实 `Z5g_rsrp`；不返回 `signalbar` 与 `simcard_roam`，面板按 RSRP 自动适配信号质量与视觉信号柱）
- **关于温度与速率**：V1 定位为**免登录只读监控**；真实温控字段与实时速率均需管理员登录后才返回，因此 V1 仅展示 100% 真实动态遥测数据。

## 安装与使用

### 从 Orca 安装

```bash
orca plugin install https://github.com/wsiscool/orca-f50pro
```

### 本地开发加载

```bash
npm install
npm run typecheck
npm run test
npm run build
orca plugin validate ./plugin --json
orca plugin dev load ./plugin
```

### 常用命令

- **F50 Pro: 查看当前状态摘要**（点击底部状态栏自动打开右侧监控面板）
- **F50 Pro: 立即刷新状态**（受 10 秒最小间隔保护）
- **F50 Pro: 暂停或恢复监控**

### 可配置项（Orca 设置 → 插件）

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `gateway` | `http://192.168.0.1` | 设备管理后台地址（自动绕过代理直连） |
| `pollIntervalSec` | `20` | 在线轮询周期（秒，下限 `10`） |
| `offlineBackoffSec` | `90` | 离线静默探测周期（`60~120` 秒） |
| `probeUrl` | `http://connect.rom.miui.com/generate_204` | 外网 HTTP 204 探活地址 |
| `minRsrpDbm` | `-105` | 弱信号 RSRP 阈值（dBm），同步为趋势图参考线 |
| `minSignalBar` | `1` | 弱信号格数阈值（0~4） |
| `debounceCount` | `3` | 异常连续命中防抖次数 |
| `cooldownMin` | `10` | 同类桌面通知冷却时间（分钟） |
| `notifyOnAlert` | `true` | 是否弹出 Orca 桌面告警通知 |
| `notifyFallbackTo4G` | `false` | 5G 回落 4G 提醒（默认静默更新徽章） |

## 延伸资料

- [中兴 F50 Pro 配置与出差实战指南](docs/f50-pro-guide.md)
- [技术备忘：频段、安全边界、轮询性能与开源合规](technical-notes.md)

## License

[MIT](LICENSE)
