import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import '../protocol.ts'
import {
  formatDeviceFullLabel,
  formatDeviceName,
  formatDeviceShortTag,
  formatProviderName,
  formatRoamName,
  formatSafeErrorCategory,
  formatShortNetworkGen,
  resolveLocale
} from '../shared/i18n.ts'
import {
  DEFAULT_SETTINGS,
  type ActiveAlert,
  type HealthTone,
  type LanguageSetting,
  type MonitorStatePayload,
  type PluginSettings,
  type ResolvedLocale
} from '../shared/types.ts'
import { AlertEngine } from './alert-engine.ts'
import { fetchF50Status } from './f50-client.ts'
import { probeInternet204 } from './net-probe.ts'
import {
  clampNumber,
  MIN_POLL_INTERVAL_SEC,
  MonitorScheduler,
  OFFLINE_BACKOFF_MAX_SEC,
  OFFLINE_BACKOFF_MIN_SEC,
  type SchedulerUpdateEvent
} from './scheduler.ts'

const STATUS_BAR_ID = 'f50-status'
const PLUGIN_ID = 'f50-pro-monitor'
const DEFAULT_PLUGIN_KEY = `wsiscool.${PLUGIN_ID}`
const MONITOR_PANEL_ID = 'f50-monitor-panel'

let cachedOpenTarget: { cliPath: string; pluginKey: string } | null = null

function inferPluginKeysFromRuntime(): string[] {
  const keys: string[] = []
  try {
    const workerPath = fileURLToPath(import.meta.url)
    const suffix = `.${PLUGIN_ID}`
    const segments = workerPath.split(sep)
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const seg = segments[i]
      if (seg && seg.endsWith(suffix) && seg.length > suffix.length) {
        keys.push(seg)
        break
      }
    }
  } catch {
    // Ignore URL parsing issues
  }
  keys.push(DEFAULT_PLUGIN_KEY)
  return [...new Set(keys)]
}

function resolveOrcaCliCandidates(): string[] {
  const candidates: string[] = []
  const envCli = process.env.ORCA_CLI_COMMAND?.trim()
  if (envCli) candidates.push(envCli)

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim()
    if (localAppData) {
      const winCli = join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
      if (existsSync(winCli)) candidates.push(winCli)
    }
  } else if (process.platform === 'darwin') {
    const macCli = '/Applications/Orca.app/Contents/Resources/bin/orca'
    if (existsSync(macCli)) candidates.push(macCli)
  }

  candidates.push('orca')
  return [...new Set(candidates)]
}

function runOrcaOpenPanel(cliPath: string, pluginKey: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      cliPath,
      ['plugin', 'open', pluginKey, '--panel', MONITOR_PANEL_ID, '--json'],
      { timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve(false)
          return
        }
        try {
          const parsed = JSON.parse(stdout) as { ok?: boolean }
          resolve(parsed.ok === true)
        } catch {
          resolve(true)
        }
      }
    )
  })
}

function discoverPluginKeyFromCli(cliPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      cliPath,
      ['plugin', 'list', '--json'],
      { timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve(null)
          return
        }
        try {
          const parsed = JSON.parse(stdout) as {
            ok?: boolean
            result?: { plugins?: Array<{ pluginKey?: string; panels?: Array<{ id?: string }> }> }
          }
          const plugins = parsed.result?.plugins ?? []
          const matched = plugins.find(
            (p) =>
              typeof p.pluginKey === 'string' &&
              (p.pluginKey.endsWith(`.${PLUGIN_ID}`) ||
                p.panels?.some((panel) => panel.id === MONITOR_PANEL_ID))
          )
          resolve(matched?.pluginKey ?? null)
        } catch {
          resolve(null)
        }
      }
    )
  })
}

async function openMonitorPanel(): Promise<boolean> {
  if (cachedOpenTarget) {
    if (await runOrcaOpenPanel(cachedOpenTarget.cliPath, cachedOpenTarget.pluginKey)) {
      return true
    }
    cachedOpenTarget = null
  }

  const cliCandidates = resolveOrcaCliCandidates()
  const keyCandidates = inferPluginKeysFromRuntime()

  for (const cliPath of cliCandidates) {
    for (const pluginKey of keyCandidates) {
      if (await runOrcaOpenPanel(cliPath, pluginKey)) {
        cachedOpenTarget = { cliPath, pluginKey }
        return true
      }
    }
    const discoveredKey = await discoverPluginKeyFromCli(cliPath)
    if (discoveredKey && !keyCandidates.includes(discoveredKey)) {
      if (await runOrcaOpenPanel(cliPath, discoveredKey)) {
        cachedOpenTarget = { cliPath, pluginKey: discoveredKey }
        return true
      }
    }
  }
  return false
}

let activeScheduler: MonitorScheduler | null = null
let activeDisposers: Disposable[] = []

function readInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.round(clampNumber(n, min, max))
}

function readString(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  return trimmed || fallback
}

function readBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback
}

function readLanguage(raw: unknown): LanguageSetting {
  if (raw === 'zh-CN' || raw === 'en' || raw === 'auto') return raw
  return DEFAULT_SETTINGS.language
}

function normalizeSettings(raw: Record<string, unknown> | undefined): PluginSettings {
  if (!raw) return { ...DEFAULT_SETTINGS }
  return {
    language: readLanguage(raw.language),
    gateway: readString(raw.gateway, DEFAULT_SETTINGS.gateway),
    pollIntervalSec: readInt(raw.pollIntervalSec, DEFAULT_SETTINGS.pollIntervalSec, MIN_POLL_INTERVAL_SEC, 300),
    offlineBackoffSec: readInt(
      raw.offlineBackoffSec,
      DEFAULT_SETTINGS.offlineBackoffSec,
      OFFLINE_BACKOFF_MIN_SEC,
      OFFLINE_BACKOFF_MAX_SEC
    ),
    probeUrl: readString(raw.probeUrl, DEFAULT_SETTINGS.probeUrl),
    minRsrpDbm: readInt(raw.minRsrpDbm, DEFAULT_SETTINGS.minRsrpDbm, -140, -60),
    minSignalBar: readInt(raw.minSignalBar, DEFAULT_SETTINGS.minSignalBar, 0, 4),
    debounceCount: readInt(raw.debounceCount, DEFAULT_SETTINGS.debounceCount, 1, 10),
    cooldownMin: readInt(raw.cooldownMin, DEFAULT_SETTINGS.cooldownMin, 1, 120),
    notifyOnAlert: readBool(raw.notifyOnAlert, DEFAULT_SETTINGS.notifyOnAlert),
    notifyFallbackTo4G: readBool(raw.notifyFallbackTo4G, DEFAULT_SETTINGS.notifyFallbackTo4G)
  }
}

export function buildStatusBarPayload(state: MonitorStatePayload): {
  id: string
  text: string
  icon: 'activity' | 'warning' | 'error' | 'pause' | 'globe'
  tone: HealthTone
  tooltip: string
} {
  const locale = state.locale
  const zh = locale === 'zh-CN'
  const deviceName = formatDeviceName(state.snapshot?.modelName)
  const deviceTag = formatDeviceShortTag(state.snapshot?.modelName)

  if (state.mode === 'paused') {
    return {
      id: STATUS_BAR_ID,
      text: zh ? `${deviceTag} 已暂停` : `${deviceTag} Paused`,
      icon: 'pause',
      tone: 'neutral',
      tooltip: zh
        ? `中兴 ${deviceName} 监控已暂停\n点击打开右侧监控面板恢复`
        : `ZTE ${deviceName} monitoring is paused\nClick to open the monitor panel`
    }
  }

  if (state.mode === 'offline' || !state.snapshot) {
    const errText = state.lastErrorCode
      ? formatSafeErrorCategory(state.lastErrorCode, locale)
      : zh
        ? `等待连入 ${deviceName} 热点`
        : `Waiting for ${deviceName} hotspot`
    return {
      id: STATUS_BAR_ID,
      text: zh ? `${deviceTag} 离线` : `${deviceTag} Offline`,
      icon: 'globe',
      tone: 'neutral',
      tooltip: zh
        ? `中兴 ${deviceName} 未连接\n退避探测周期：${state.settings.offlineBackoffSec}s\n状态：${errText}`
        : `ZTE ${deviceName} offline\nBackoff probe: ${state.settings.offlineBackoffSec}s\nStatus: ${errText}`
    }
  }

  const snap = state.snapshot
  const primary = state.primaryAlert
  const provider = formatProviderName(snap.providerRaw, locale)
  const parts: string[] = [`${provider} ${formatShortNetworkGen(snap, locale)}`]
  if (snap.rsrpDbm !== null) parts.push(`${snap.rsrpDbm}dBm`)
  else if (snap.signalBar !== null) parts.push(zh ? `${snap.signalBar}格` : `${snap.signalBar}/5`)

  const text = primary ? primary.shortLabel : parts.join(' · ')
  const icon: 'activity' | 'warning' | 'error' =
    state.healthTone === 'danger'
      ? 'error'
      : state.healthTone === 'warning'
        ? 'warning'
        : 'activity'

  // Stable tooltip without volatile per-poll timestamp so IPC deduplication works effectively
  const internetLine =
    snap.pppStatus === 'disconnected'
      ? zh
        ? '蜂窝未拨号'
        : 'Cellular disconnected'
      : snap.pppStatus === 'connecting'
        ? zh
          ? '蜂窝拨号中'
          : 'Cellular connecting'
        : snap.internetReachable === true
          ? zh
            ? '外网连通正常'
            : 'Internet reachable (HTTP 204)'
          : snap.internetReachable === false
            ? zh
              ? '外网 204 探活失败（疑似假在线）'
              : 'HTTP 204 probe failed (suspected stall)'
            : zh
              ? '外网状态未知'
              : 'Internet status unknown'

  const roam = formatRoamName(snap.roamStatus, locale)
  const deviceLine = formatDeviceFullLabel(snap.modelName, snap.firmwareVersion, locale)
  const networkText = roam
    ? `${provider} · ${snap.networkGen} (${roam})`
    : `${provider} · ${snap.networkGen}`
  const signalTextZh =
    snap.rsrpDbm !== null && snap.signalBar !== null
      ? `${snap.rsrpDbm} dBm / ${snap.signalBar} 格`
      : snap.rsrpDbm !== null
        ? `${snap.rsrpDbm} dBm`
        : snap.signalBar !== null
          ? `${snap.signalBar} 格`
          : '--'
  const signalTextEn =
    snap.rsrpDbm !== null && snap.signalBar !== null
      ? `${snap.rsrpDbm} dBm / ${snap.signalBar}/5 bars`
      : snap.rsrpDbm !== null
        ? `${snap.rsrpDbm} dBm`
        : snap.signalBar !== null
          ? `${snap.signalBar}/5 bars`
          : '--'

  const tooltipLines = zh
    ? [
        `设备：${deviceLine}`,
        `网络：${networkText}`,
        `信号：${signalTextZh}`,
        `连通：${internetLine}`
      ]
    : [
        `Device: ${deviceLine}`,
        `Network: ${networkText}`,
        `Signal: ${signalTextEn}`,
        `Internet: ${internetLine}`
      ]

  if (state.activeAlerts.length > 0) {
    tooltipLines.push(
      zh
        ? `告警：${state.activeAlerts.map((a) => a.title).join('；')}`
        : `Alerts: ${state.activeAlerts.map((a) => a.title).join('; ')}`
    )
  }

  return {
    id: STATUS_BAR_ID,
    text,
    icon,
    tone: state.healthTone,
    tooltip: tooltipLines.join('\n')
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  let currentSettings = normalizeSettings((await orca.settings.get()) as Record<string, unknown> | undefined)
  const getLocale = (): ResolvedLocale => resolveLocale(currentSettings.language)
  const alertEngine = new AlertEngine()

  let activeAlerts: ActiveAlert[] = []
  let primaryAlert: ActiveAlert | null = null
  let healthTone: HealthTone = 'neutral'
  let lastStatusBarKey = ''
  let lastThrottledMessage: string | null = null

  const buildStatePayload = (): MonitorStatePayload => {
    const sched = scheduler.getState()
    const effectiveTone: HealthTone =
      sched.mode === 'paused' || sched.mode === 'offline' || !sched.snapshot ? 'neutral' : healthTone
    return {
      locale: getLocale(),
      mode: sched.mode,
      healthTone: effectiveTone,
      snapshot: sched.snapshot,
      history: sched.history,
      activeAlerts: sched.mode === 'online' ? activeAlerts : [],
      primaryAlert: sched.mode === 'online' ? primaryAlert : null,
      settings: { ...currentSettings },
      lastSuccessAt: sched.lastSuccessAt,
      lastAttemptAt: sched.lastAttemptAt,
      nextPollInSec: sched.nextPollInSec,
      lastErrorCode: sched.lastErrorCode,
      lastError: sched.lastError,
      throttledMessage: lastThrottledMessage
    }
  }

  const syncStatusBar = (state: MonitorStatePayload): void => {
    const payload = buildStatusBarPayload(state)
    const key = `${payload.text}|${payload.icon}|${payload.tone}|${payload.tooltip}`
    if (key === lastStatusBarKey) return
    lastStatusBarKey = key
    void orca.host.call('statusBar.update', payload).catch((err) => {
      orca.log(`statusBar.update failed: ${err instanceof Error ? err.message : String(err)}`)
    })
  }

  const pushStateToPanels = (state: MonitorStatePayload): void => {
    try {
      orca.panels.post('state.updated', state)
    } catch (err) {
      orca.log(`panels.post failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const notifyAlerts = (alerts: ActiveAlert[], modelName?: string | null): void => {
    const zh = getLocale() === 'zh-CN'
    const deviceName = formatDeviceName(modelName)
    for (const alert of alerts) {
      void orca.host
        .call('notifications.show', {
          title: zh ? `${deviceName}：${alert.title}` : `${deviceName}: ${alert.title}`,
          body: `${alert.detail} ${alert.advice}`
        })
        .catch((err) => {
          orca.log(`notifications.show failed: ${err instanceof Error ? err.message : String(err)}`)
        })
    }
  }

  const handleSchedulerUpdate = (event: SchedulerUpdateEvent): void => {
    lastThrottledMessage = null
    const locale = getLocale()
    if (event.reason === 'sample' && event.snapshot) {
      const evaluation = alertEngine.evaluate(event.snapshot, currentSettings, event.snapshot.ts, locale)
      activeAlerts = evaluation.activeAlerts
      primaryAlert = evaluation.primaryAlert
      healthTone = evaluation.healthTone
      notifyAlerts(evaluation.newlyTriggeredToNotify, event.snapshot.modelName)
    } else if (event.reason === 'offline') {
      healthTone = 'neutral'
    } else if (event.reason === 'settings') {
      const recomputed = alertEngine.recomputeForSettings(event.snapshot, currentSettings, locale)
      activeAlerts = recomputed.activeAlerts
      primaryAlert = recomputed.primaryAlert
      healthTone = event.snapshot ? recomputed.healthTone : 'neutral'
    }

    const state = buildStatePayload()
    syncStatusBar(state)
    pushStateToPanels(state)
  }

  const scheduler = new MonitorScheduler(currentSettings, {
    fetchStatus: (gateway, signal, nowMs) => fetchF50Status({ gateway, timeoutMs: 4000, signal, nowMs }),
    probeInternet: (probeUrl, signal) => probeInternet204({ url: probeUrl, timeoutMs: 3000, signal }),
    onUpdate: handleSchedulerUpdate
  })
  activeScheduler = scheduler

  activeDisposers = [
    orca.settings.onDidChange(async () => {
      const raw = (await orca.settings.get()) as Record<string, unknown> | undefined
      currentSettings = normalizeSettings(raw)
      scheduler.updateSettings(currentSettings)
    }),

    orca.panels.handle('panel.getState', () => buildStatePayload()),

    orca.panels.handle('panel.refresh', async () => {
      const res = await scheduler.triggerManualRefresh()
      const zh = getLocale() === 'zh-CN'
      lastThrottledMessage = res.throttled
        ? res.retryAfterSec > 0
          ? zh
            ? `距离上次采集不足 10 秒，已沿用最新快照（约 ${res.retryAfterSec} 秒后可再次刷新）`
            : `Minimum 10s interval active. Retry in ${res.retryAfterSec}s.`
          : zh
            ? '监控已暂停，请先恢复监控后再刷新'
            : 'Monitoring is paused. Resume first.'
        : null
      const state = buildStatePayload()
      if (res.throttled) {
        pushStateToPanels(state)
      }
      return {
        throttled: res.throttled,
        retryAfterSec: res.retryAfterSec,
        state
      }
    }),

    orca.panels.handle('panel.togglePause', () => {
      scheduler.togglePause()
      return buildStatePayload()
    }),

    orca.panels.handle('panel.setLanguage', async (input) => {
      const nextLang = readLanguage(input?.language)
      currentSettings = { ...currentSettings, language: nextLang }
      await orca.settings.set('language', nextLang).catch((err) => {
        orca.log(`settings.set(language) failed: ${err instanceof Error ? err.message : String(err)}`)
      })
      scheduler.updateSettings(currentSettings)
      return buildStatePayload()
    }),

    orca.commands.register('f50.showStatus', async () => {
      const zh = getLocale() === 'zh-CN'
      const state = buildStatePayload()
      const deviceName = formatDeviceName(state.snapshot?.modelName)
      const opened = await openMonitorPanel()
      if (opened) {
        return zh ? `已打开 ${deviceName} 监控面板` : `Opened ${deviceName} Monitor panel`
      }
      const summary = buildStatusBarPayload(state)
      const body = zh
        ? `${summary.tooltip}\n提示：可在右侧边栏打开监控面板查看趋势图`
        : `${summary.tooltip}\nTip: Open the monitor panel in the right sidebar for trends`
      await orca.host
        .call('notifications.show', {
          title: zh ? `${deviceName}：${summary.text}` : `${deviceName}: ${summary.text}`,
          body
        })
        .catch((err) => {
          orca.log(`showStatus notification failed: ${err instanceof Error ? err.message : String(err)}`)
        })
      return `${summary.text}\n${body}`
    }),

    orca.commands.register('f50.refresh', async () => {
      const zh = getLocale() === 'zh-CN'
      const res = await scheduler.triggerManualRefresh()
      if (res.throttled) {
        return res.retryAfterSec > 0
          ? zh
            ? `已节流：请 ${res.retryAfterSec} 秒后再刷新（最小间隔 10 秒）`
            : `Throttled: retry in ${res.retryAfterSec}s (10s minimum interval)`
          : zh
            ? '监控当前已暂停'
            : 'Monitoring is currently paused'
      }
      const state = buildStatePayload()
      return zh ? `刷新完成：${buildStatusBarPayload(state).text}` : `Refreshed: ${buildStatusBarPayload(state).text}`
    }),

    orca.commands.register('f50.togglePause', () => {
      const zh = getLocale() === 'zh-CN'
      const mode = scheduler.togglePause()
      const deviceName = formatDeviceName(scheduler.getState().snapshot?.modelName)
      return mode === 'paused'
        ? zh
          ? `${deviceName} 监控已暂停`
          : `${deviceName} monitoring paused`
        : zh
          ? `${deviceName} 监控已恢复`
          : `${deviceName} monitoring resumed`
    })
  ]

  syncStatusBar(buildStatePayload())
  scheduler.start()
  orca.log('F50 Pro monitor worker activated')
}

export async function deactivate(): Promise<void> {
  activeScheduler?.stop()
  activeScheduler = null
  for (const d of activeDisposers) {
    try {
      d.dispose()
    } catch {
      // Ignore cleanup errors
    }
  }
  activeDisposers = []
}
