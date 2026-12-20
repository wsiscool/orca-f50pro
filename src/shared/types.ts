export type LanguageSetting = 'auto' | 'zh-CN' | 'en'

export type ResolvedLocale = 'zh-CN' | 'en'

export type PppStatus = 'connected' | 'disconnected' | 'connecting' | 'unknown'

export type NetworkGeneration = '5G' | '5G SA' | '5G NSA' | '4G' | 'NO_SERVICE' | 'UNKNOWN'

export type SchedulerMode = 'online' | 'offline' | 'paused'

export type HealthTone = 'neutral' | 'success' | 'warning' | 'danger'

export type AlertKind =
  | 'cellular-disconnected'
  | 'false-online'
  | 'weak-signal'
  | 'fallback-4g'

export type AlertSeverity = 'warning' | 'danger' | 'info'

export interface PluginSettings {
  language: LanguageSetting
  gateway: string
  pollIntervalSec: number
  offlineBackoffSec: number
  probeUrl: string
  minRsrpDbm: number
  minSignalBar: number
  debounceCount: number
  cooldownMin: number
  notifyOnAlert: boolean
  notifyFallbackTo4G: boolean
}

export const DEFAULT_SETTINGS: PluginSettings = {
  language: 'auto',
  gateway: 'http://192.168.0.1',
  pollIntervalSec: 20,
  offlineBackoffSec: 90,
  probeUrl: 'http://connect.rom.miui.com/generate_204',
  minRsrpDbm: -105,
  minSignalBar: 1,
  debounceCount: 3,
  cooldownMin: 10,
  notifyOnAlert: true,
  notifyFallbackTo4G: false
}

export interface DeviceSnapshot {
  ts: number
  modelName: string
  firmwareVersion: string
  providerRaw: string
  providerLabel: string
  networkTypeRaw: string
  networkGen: NetworkGeneration
  signalBar: number | null
  rsrpDbm: number | null
  pppStatusRaw: string
  pppStatus: PppStatus
  roamStatus: string
  wifiOn: boolean | null
  batteryCharging: string
  batteryPers: string
  internetReachable: boolean | null
  probeLatencyMs: number | null
  probeErrorCode: string | null
  probeError: string | null
}

export interface HistoryPoint {
  ts: number
  rsrpDbm: number | null
  signalBar: number | null
  networkGen: NetworkGeneration
  internetReachable: boolean | null
  probeLatencyMs: number | null
}

export interface ActiveAlert {
  kind: AlertKind
  severity: AlertSeverity
  title: string
  detail: string
  advice: string
  shortLabel: string
  sinceTs: number
}

export interface MonitorStatePayload {
  locale: ResolvedLocale
  mode: SchedulerMode
  healthTone: HealthTone
  snapshot: DeviceSnapshot | null
  history: HistoryPoint[]
  activeAlerts: ActiveAlert[]
  primaryAlert: ActiveAlert | null
  settings: PluginSettings
  lastSuccessAt: number | null
  lastAttemptAt: number | null
  nextPollInSec: number | null
  lastErrorCode: string | null
  lastError: string | null
  throttledMessage: string | null
}
