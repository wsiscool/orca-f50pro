# Tasks

## 1. 插件工程骨架与构建管线

- [x] 1.1 初始化 `package.json`、`tsconfig.json`、`.gitignore`、`LICENSE` 及图标资源 `assets/icon.png`，安装 `preact`、`esbuild`、`typescript`、`@types/node`，并验证 `npm install` 成功无报错
- [x] 1.2 创建 `orca-plugin.json`（Manifest v2，`trusted-worker`，最小权限 `settings:own` + `notifications:show`，声明 `statusBarItems`、`panels`、`commands`、`settings`），通过 `orca plugin types` 生成官方 TS 类型并编写 `src/shared/types.ts`、`src/protocol.ts`，验证 `npm run typecheck` 通过
- [x] 1.3 编写 `scripts/build.mjs`（esbuild 打包 `dist/worker.mjs` 与 `panel/app.js`，并组装零 `node_modules` 的 `./plugin` 清洁产物目录），验证 `npm run build` 生成完整 `./plugin` 目录

## 2. 遥测采集、外网探活与低功耗调度（`device-telemetry`）

- [x] 2.1 实现 `src/worker/f50-client.ts`（`node:http` 短连接直连 `multi_data=1`、绕过代理、`Referer`、`AbortSignal.timeout(4000)` + 显式 `req.destroy()` 硬超时、严格校验 `model_name === 'MU3353'`、精确 `ppp_status` 枚举归一化与无效数值清洗为 `null`）并补充 `tests/f50-client.test.ts`，验证 5G SA、4G 回落、非 `MU3353` 拒绝、`disconnected` 精确判定与挂起连接硬超时中止单测全部通过
- [x] 2.2 实现 `src/worker/net-probe.ts`（`node:http`/`node:https` 短连接应用层 HTTP 204 探活，默认 `http://connect.rom.miui.com/generate_204`，`AbortSignal.timeout(3000)` + 显式 `req.destroy()`，严格校验 `statusCode === 204` 规避 TUN 假阳性与门户页 `200` 误判）并补充 `tests/net-probe.test.ts`，验证 204 延迟计算、200/302 判失与硬超时中止单测全部通过
- [x] 2.3 实现 `src/worker/scheduler.ts`（单飞锁 + `finally` 兜底释放、定时与手动刷新共享 `>= 10s` 最小间隔下限、链式 `setTimeout`、`ONLINE`/`OFFLINE`/`PAUSED` 状态机、离线退避双钳位 `60~120s`、`AbortController` + `generation` 取消生命周期、30 分钟时间窗与 180 点双上限缓存）并补充 `tests/scheduler.test.ts`，验证防并发、10s 统一节流、暂停中止在途请求、退避上下限与窗口淘汰单测全部通过

## 3. 健康告警引擎与 Worker 集成（`health-alerts`）

- [x] 3.1 实现 `src/worker/alert-engine.ts`（弱信号 RSRP/格数、高温、蜂窝未拨号、疑似假在线断流、可选 5G 回落 4G 判定，按确定性优先级排序、`null`/无效值与 `unknown` 状态跳过防误报，含连续触发防抖、冷却期去重与自动恢复）并补充 `tests/alert-engine.test.ts`，验证所有规则、多告警优先级、无效值容错、防抖、冷却与恢复单测全部通过
- [x] 3.2 实现 `src/worker/index.ts`（`activate`/`deactivate` 生命周期与在途请求清理、配置读取与 `settings.onDidChange` 热更新、归一化极简状态栏格式化与不含时间戳的稳定 tooltip IPC 去重、桌面通知联动、命令注册及快照变更推送），验证 `npm run typecheck` 与全部单元测试通过

## 4. 原生深浅色监控面板与纯 SVG 趋势 UI（`monitor-ui`）

- [x] 4.1 编写 `src/panel/index.html` 与 `src/panel/styles.css`（继承 `--orca-*` 主题变量并支持深浅色自动回退、`tabular-nums` 等宽数字、响应式单双列网格、无高频重绘动画），确保无任何外部网络资源引用
- [x] 4.2 实现 `src/panel/components/SparklineChart.tsx`（零第三方库纯 SVG 折线/渐变面积微图，阈值虚线动态绑定用户 `minRsrpDbm`/`maxTempC` 配置、最新值点高亮、min/now/max 标签及不足 2 点空态占位）与 `src/panel/main.tsx`（顶部状态头、按优先级排序的条件异常诊断横幅、四宫格核心 KPI 卡片、双趋势图、底部设备档案与精确更新时间条、面板内复制诊断摘要含降级可选文本框及 `visibilityState` 零空转优化），验证 `npm run typecheck` 与 `npm run build` 产物体积精简无报错

## 5. 端到端构建校验与实机验证

- [x] 5.1 运行 `npm run typecheck`、`npm run test`、`npm run build` 并执行 `orca plugin validate ./plugin --json` 与 `orca plugin check ./plugin`，确认全部静态检查与面板试渲染通过
- [x] 5.2 在连接 F50 Pro (`192.168.0.1`) 环境下通过 `orca plugin dev load ./plugin`、`orca plugin open` 与 `orca plugin shot` 验证真实采集、状态栏实时显示、面板视觉排版与脱敏诊断摘要输出正常，并更新 `README.md` 补充插件开发与加载说明
