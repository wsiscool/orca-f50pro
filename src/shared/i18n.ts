import type { DeviceSnapshot, LanguageSetting, ResolvedLocale } from './types.ts'

export function resolveLocale(setting: LanguageSetting, hintLocale?: string): ResolvedLocale {
  if (setting === 'zh-CN' || setting === 'en') {
    return setting
  }
  const detected =
    (hintLocale && hintLocale.trim()) ||
    (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().locale : '') ||
    'en'
  return detected.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

export function formatProviderName(raw: string, locale: ResolvedLocale): string {
  const trimmed = raw.trim()
  if (!trimmed) return locale === 'zh-CN' ? '未知运营商' : 'Unknown'
  const upper = trimmed.toUpperCase()
  if (
    upper === 'UNICOM' ||
    upper === 'CHN-UNICOM' ||
    upper === 'CHINA UNICOM' ||
    upper === 'CUCC' ||
    trimmed.includes('联通')
  ) {
    return locale === 'zh-CN' ? '联通' : 'Unicom'
  }
  if (
    upper === 'TELECOM' ||
    upper === 'CHN-CT' ||
    upper === 'CHINA TELECOM' ||
    upper === 'CTCC' ||
    trimmed.includes('电信')
  ) {
    return locale === 'zh-CN' ? '电信' : 'Telecom'
  }
  if (
    upper === 'CMCC' ||
    upper === 'CHN-CMCC' ||
    upper === 'CHINA MOBILE' ||
    trimmed.includes('移动')
  ) {
    return locale === 'zh-CN' ? '移动' : 'CMCC'
  }
  return trimmed
}

export function formatDeviceName(modelName?: string | null): string {
  const norm = typeof modelName === 'string' ? modelName.trim().toUpperCase() : ''
  if (!norm) return 'F50 Pro / V50'
  if (norm === 'MU3353') return 'F50 Pro'
  if (norm === 'V50') return 'V50'
  return modelName!.trim()
}

export function formatDeviceShortTag(modelName?: string | null): string {
  const norm = typeof modelName === 'string' ? modelName.trim().toUpperCase() : ''
  if (!norm || norm === 'MU3353') return 'F50'
  if (norm === 'V50') return 'V50'
  return modelName!.trim()
}

export function formatDeviceFullLabel(
  modelName: string | null | undefined,
  firmwareVersion: string | null | undefined,
  locale: ResolvedLocale
): string {
  const brand = locale === 'zh-CN' ? '中兴' : 'ZTE'
  const norm = typeof modelName === 'string' ? modelName.trim().toUpperCase() : ''
  const fw = typeof firmwareVersion === 'string' ? firmwareVersion.trim() : ''
  const base =
    norm === 'MU3353'
      ? `${brand} F50 Pro (MU3353)`
      : norm === 'V50'
        ? `${brand} V50`
        : norm
          ? `${brand} ${modelName!.trim()}`
          : `${brand} F50 Pro / V50`
  return fw ? `${base} ${fw}` : base
}

export function formatRoamName(raw: string, locale: ResolvedLocale): string {
  const norm = raw.trim().toLowerCase()
  if (!norm) return ''
  if (norm === 'home') return locale === 'zh-CN' ? '本地' : 'Home'
  if (norm === 'roam' || norm === 'roaming') return locale === 'zh-CN' ? '漫游' : 'Roaming'
  return raw.trim()
}

export function formatShortNetworkGen(snapshot: DeviceSnapshot, locale: ResolvedLocale): string {
  switch (snapshot.networkGen) {
    case '5G':
    case '5G SA':
    case '5G NSA':
      return '5G'
    case '4G':
      return '4G'
    case 'NO_SERVICE':
      return locale === 'zh-CN' ? '无服务' : 'No Svc'
    default:
      return snapshot.networkTypeRaw || '--'
  }
}

export interface SignalPresentation {
  label: string
  level: 'ok' | 'warn' | 'err'
  displayBars: number
  isEstimatedBars: boolean
}

export function evaluateSignalPresentation(
  snap: Pick<DeviceSnapshot, 'rsrpDbm' | 'signalBar'>,
  ui: Pick<UiStrings, 'signalExcellent' | 'signalGood' | 'signalFair' | 'signalPoor' | 'unknown'>
): SignalPresentation {
  if (snap.rsrpDbm !== null && Number.isFinite(snap.rsrpDbm)) {
    let label: string
    let level: 'ok' | 'warn' | 'err'
    let estimatedBars: number
    if (snap.rsrpDbm >= -85) {
      label = ui.signalExcellent
      level = 'ok'
      estimatedBars = 5
    } else if (snap.rsrpDbm >= -95) {
      label = ui.signalGood
      level = 'ok'
      estimatedBars = 4
    } else if (snap.rsrpDbm >= -104) {
      label = ui.signalFair
      level = 'warn'
      estimatedBars = 3
    } else if (snap.rsrpDbm >= -112) {
      label = ui.signalPoor
      level = 'err'
      estimatedBars = 2
    } else {
      label = ui.signalPoor
      level = 'err'
      estimatedBars = 1
    }

    if (snap.signalBar !== null && Number.isFinite(snap.signalBar)) {
      return { label, level, displayBars: snap.signalBar, isEstimatedBars: false }
    }
    return { label, level, displayBars: estimatedBars, isEstimatedBars: true }
  }

  if (snap.signalBar !== null && Number.isFinite(snap.signalBar)) {
    const level: 'ok' | 'warn' | 'err' =
      snap.signalBar >= 4 ? 'ok' : snap.signalBar >= 2 ? 'warn' : 'err'
    const label =
      snap.signalBar >= 4 ? ui.signalGood : snap.signalBar >= 2 ? ui.signalFair : ui.signalPoor
    return { label, level, displayBars: snap.signalBar, isEstimatedBars: false }
  }

  return { label: ui.unknown, level: 'warn', displayBars: 0, isEstimatedBars: false }
}

export function formatSafeErrorCategory(code: string | null, locale: ResolvedLocale): string {
  const zh = locale === 'zh-CN'
  if (!code) return zh ? '未知异常' : 'Unknown error'
  if (code === 'timeout') return zh ? '请求超时' : 'Timeout'
  if (code === 'network' || code === 'network_error') return zh ? '网络连接失败' : 'Network error'
  if (code === 'http') return zh ? '网关 HTTP 异常' : 'Gateway HTTP error'
  if (code === 'parse') return zh ? '响应解析异常' : 'Parse error'
  if (code === 'non-target') return zh ? '非目标设备' : 'Non-target device'
  if (code === 'invalid_url' || code === 'unsupported_protocol') {
    return zh ? '探活地址配置无效' : 'Invalid probe URL'
  }
  if (code.startsWith('http_')) {
    return zh ? `返回非 204（${code.toUpperCase()}）` : `Non-204 (${code.toUpperCase()})`
  }
  if (code === 'aborted') return zh ? '已取消' : 'Aborted'
  return zh ? '连接异常' : 'Connection error'
}

export interface UiStrings {
  statusOnline: string
  statusOffline: string
  statusPaused: string
  statusConnecting: string
  btnRefresh: string
  btnPause: string
  btnResume: string
  btnRetry: string
  btnClose: string
  btnCopyDiag: string
  btnSwitchLang: string
  syncingState: string
  pausedTitle: string
  pausedDesc: string
  offlineTitle: (device: string) => string
  offlineDesc: (device: string) => string
  connectingTitle: (device: string) => string
  connectingDesc: string
  metricSignalBars: string
  metricSignalQuality: string
  signalFromRsrpHint: string
  metricInternet: string
  trendTitle: string
  trendMin: string
  trendNow: string
  trendMax: string
  trendThresholdPrefix: string
  trendEmpty: string
  signalExcellent: string
  signalGood: string
  signalFair: string
  signalPoor: string
  unknown: string
  internetDisconnectedVal: string
  internetDisconnectedHint: string
  internetConnectingVal: string
  internetConnectingHint: string
  internetUnknownVal: string
  internetUnknownHint: string
  internetOkVal: string
  internetOkHint: string
  internetStallVal: string
  internetStallHint: string
  internetPendingHint: string
  noticeCopied: string
  noticeCopyFallback: string
  copyFallbackHead: string
  noticeThrottled: (sec: number) => string
  noticePausedRefresh: string
  noticeReadFailed: (msg: string) => string
  noticeRefreshFailed: (msg: string) => string
  noticeActionFailed: (msg: string) => string
  footerUpdated: (time: string, sec: number) => string
  footerPaused: (device: string) => string
  footerOffline: (device: string, sec: number) => string
  footerConnecting: (device: string) => string
  diagHeader: (device: string, time: string) => string
  diagMode: (mode: string) => string
  diagModel: (model: string, fw: string) => string
  diagNetwork: (provider: string, gen: string, roam: string) => string
  diagSignal: (rsrp: string, bar: string | null) => string
  diagPpp: (ppp: string) => string
  diagProbe: (text: string) => string
  diagDeviceState: (text: string) => string
  diagAlerts: (text: string) => string
  diagConfig: (poll: number, backoff: number, rsrp: number) => string
  modeOnline: string
  modePaused: string
  modeOffline: string
  probeOk: (ms: string) => string
  probeFail: (reason: string) => string
  probeNotRun: string
}

const ZH_STRINGS: UiStrings = {
  statusOnline: '在线',
  statusOffline: '已离线',
  statusPaused: '已暂停',
  statusConnecting: '连接中',
  btnRefresh: '刷新',
  btnPause: '暂停',
  btnResume: '恢复',
  btnRetry: '立即重试',
  btnClose: '关闭',
  btnCopyDiag: '复制诊断',
  btnSwitchLang: 'EN',
  syncingState: '正在同步状态…',
  pausedTitle: '监控已暂停',
  pausedDesc: '后台轮询已暂停，可随时恢复。',
  offlineTitle: (device) => `${device} 已离线`,
  offlineDesc: (device) => `未连接到 ${device} 随身 Wi-Fi，连入后自动恢复。`,
  connectingTitle: (device) => `正在连接 ${device}…`,
  connectingDesc: '正在直连 192.168.0.1…',
  metricSignalBars: '信号格数',
  metricSignalQuality: '信号质量',
  signalFromRsrpHint: '基于 RSRP',
  metricInternet: '外网连通',
  trendTitle: '信号趋势（30 分钟）',
  trendMin: '低',
  trendNow: '现',
  trendMax: '高',
  trendThresholdPrefix: '阈值',
  trendEmpty: '等待采集 ≥ 2 个样本后显示曲线',
  signalExcellent: '极佳',
  signalGood: '良好',
  signalFair: '一般',
  signalPoor: '极弱',
  unknown: '未知',
  internetDisconnectedVal: '未拨号',
  internetDisconnectedHint: '蜂窝断开',
  internetConnectingVal: '拨号中',
  internetConnectingHint: '连接中',
  internetUnknownVal: '未知',
  internetUnknownHint: '状态未知',
  internetOkVal: '正常',
  internetOkHint: '204 正常',
  internetStallVal: '无响应',
  internetStallHint: '疑似假在线',
  internetPendingHint: '待探活',
  noticeCopied: '已复制诊断摘要',
  noticeCopyFallback: '当前环境限制剪贴板，请按 Ctrl+C 复制下方摘要',
  copyFallbackHead: '诊断摘要（按 Ctrl+C 复制）',
  noticeThrottled: (sec) => `刷新过快，请 ${sec}s 后重试`,
  noticePausedRefresh: '监控已暂停，请先恢复',
  noticeReadFailed: (msg) => `读取状态失败：${msg}`,
  noticeRefreshFailed: (msg) => `刷新失败：${msg}`,
  noticeActionFailed: (msg) => `操作失败：${msg}`,
  footerUpdated: (time, sec) => `更新于 ${time} · ${sec}s`,
  footerPaused: (device) => `${device} · 已暂停`,
  footerOffline: (device, sec) => `${device} · ${sec}s 探测`,
  footerConnecting: (device) => `${device} · 连接中`,
  diagHeader: (device, time) => `[${device} 诊断摘要] ${time}`,
  diagMode: (mode) => `运行模式: ${mode}`,
  diagModel: (model, fw) => `设备型号: ${model} (${fw})`,
  diagNetwork: (provider, gen, roam) =>
    roam ? `网络制式: ${provider} · ${gen} (${roam})` : `网络制式: ${provider} · ${gen}`,
  diagSignal: (rsrp, bar) => (bar ? `信号强度: ${rsrp} / ${bar}` : `信号强度: ${rsrp}`),
  diagPpp: (ppp) => `蜂窝拨号: ${ppp}`,
  diagProbe: (text) => `外网探活: ${text}`,
  diagDeviceState: (text) => `设备状态: ${text}`,
  diagAlerts: (text) => `活跃告警: ${text}`,
  diagConfig: (poll, backoff, rsrp) =>
    `轮询配置: 在线 ${poll}s / 离线退避 ${backoff}s / 弱信号阈值 ${rsrp}dBm`,
  modeOnline: '在线监控',
  modePaused: '已暂停',
  modeOffline: '已离线',
  probeOk: (ms) => `正常 (${ms}ms)`,
  probeFail: (reason) => `失败 (${reason})`,
  probeNotRun: '未探测'
}

const EN_STRINGS: UiStrings = {
  statusOnline: 'Online',
  statusOffline: 'Offline',
  statusPaused: 'Paused',
  statusConnecting: 'Connecting',
  btnRefresh: 'Refresh',
  btnPause: 'Pause',
  btnResume: 'Resume',
  btnRetry: 'Retry Now',
  btnClose: 'Close',
  btnCopyDiag: 'Copy Diag',
  btnSwitchLang: '中文',
  syncingState: 'Syncing status…',
  pausedTitle: 'Monitoring Paused',
  pausedDesc: 'Background polling is paused. Resume anytime.',
  offlineTitle: (device) => `${device} Offline`,
  offlineDesc: (device) => `Not connected to ${device} hotspot. Auto-resumes once connected.`,
  connectingTitle: (device) => `Connecting to ${device}…`,
  connectingDesc: 'Connecting directly to 192.168.0.1…',
  metricSignalBars: 'Signal Bars',
  metricSignalQuality: 'Signal Quality',
  signalFromRsrpHint: 'From RSRP',
  metricInternet: 'Internet',
  trendTitle: 'Signal Trend (30 min)',
  trendMin: 'Min',
  trendNow: 'Now',
  trendMax: 'Max',
  trendThresholdPrefix: 'Threshold',
  trendEmpty: 'Waiting for ≥ 2 samples to render trend',
  signalExcellent: 'Excellent',
  signalGood: 'Good',
  signalFair: 'Fair',
  signalPoor: 'Weak',
  unknown: 'Unknown',
  internetDisconnectedVal: 'No WAN',
  internetDisconnectedHint: 'Cellular down',
  internetConnectingVal: 'Dialing',
  internetConnectingHint: 'Connecting',
  internetUnknownVal: 'Unknown',
  internetUnknownHint: 'Unknown state',
  internetOkVal: 'Online',
  internetOkHint: 'HTTP 204 OK',
  internetStallVal: 'Stalled',
  internetStallHint: 'Suspected stall',
  internetPendingHint: 'Pending probe',
  noticeCopied: 'Diagnostics copied to clipboard',
  noticeCopyFallback: 'Clipboard restricted. Press Ctrl+C to copy below.',
  copyFallbackHead: 'Diagnostics (Press Ctrl+C to copy)',
  noticeThrottled: (sec) => `Too fast. Retry in ${sec}s.`,
  noticePausedRefresh: 'Monitoring is paused. Resume first.',
  noticeReadFailed: (msg) => `Failed to load state: ${msg}`,
  noticeRefreshFailed: (msg) => `Refresh failed: ${msg}`,
  noticeActionFailed: (msg) => `Action failed: ${msg}`,
  footerUpdated: (time, sec) => `Updated ${time} · ${sec}s`,
  footerPaused: (device) => `${device} · Paused`,
  footerOffline: (device, sec) => `${device} · ${sec}s probe`,
  footerConnecting: (device) => `${device} · Connecting`,
  diagHeader: (device, time) => `[${device} Diagnostics] ${time}`,
  diagMode: (mode) => `Mode: ${mode}`,
  diagModel: (model, fw) => `Device: ${model} (${fw})`,
  diagNetwork: (provider, gen, roam) =>
    roam ? `Network: ${provider} · ${gen} (${roam})` : `Network: ${provider} · ${gen}`,
  diagSignal: (rsrp, bar) => (bar ? `Signal: ${rsrp} / ${bar}` : `Signal: ${rsrp}`),
  diagPpp: (ppp) => `Cellular PPP: ${ppp}`,
  diagProbe: (text) => `Internet Probe: ${text}`,
  diagDeviceState: (text) => `Device State: ${text}`,
  diagAlerts: (text) => `Active Alerts: ${text}`,
  diagConfig: (poll, backoff, rsrp) =>
    `Config: poll ${poll}s / backoff ${backoff}s / weak RSRP ${rsrp}dBm`,
  modeOnline: 'Online',
  modePaused: 'Paused',
  modeOffline: 'Offline',
  probeOk: (ms) => `OK (${ms}ms)`,
  probeFail: (reason) => `Failed (${reason})`,
  probeNotRun: 'Not probed'
}

export function getUiStrings(locale: ResolvedLocale): UiStrings {
  return locale === 'zh-CN' ? ZH_STRINGS : EN_STRINGS
}
