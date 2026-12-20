import { render, type JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import '../protocol.ts'
import {
  formatProviderName,
  formatRoamName,
  formatSafeErrorCategory,
  getUiStrings,
  resolveLocale,
  type UiStrings
} from '../shared/i18n.ts'
import type { DeviceSnapshot, MonitorStatePayload, ResolvedLocale } from '../shared/types.ts'
import { SparklineChart } from './components/SparklineChart.tsx'

function formatTime(ts: number | null): string {
  if (!ts) return '--:--:--'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function getSignalQuality(
  snap: DeviceSnapshot,
  ui: UiStrings
): { label: string; level: 'ok' | 'warn' | 'err' } {
  if (snap.rsrpDbm !== null) {
    if (snap.rsrpDbm >= -85) return { label: ui.signalExcellent, level: 'ok' }
    if (snap.rsrpDbm >= -95) return { label: ui.signalGood, level: 'ok' }
    if (snap.rsrpDbm >= -104) return { label: ui.signalFair, level: 'warn' }
    return { label: ui.signalPoor, level: 'err' }
  }
  if (snap.signalBar !== null) {
    if (snap.signalBar >= 4) return { label: ui.signalGood, level: 'ok' }
    if (snap.signalBar >= 2) return { label: ui.signalFair, level: 'warn' }
    return { label: ui.signalPoor, level: 'err' }
  }
  return { label: ui.unknown, level: 'warn' }
}

function getInternetMeta(
  snap: DeviceSnapshot,
  ui: UiStrings
): {
  value: string
  hint: string
  level: 'ok' | 'warn' | 'err'
} {
  if (snap.pppStatus === 'disconnected') {
    return { value: ui.internetDisconnectedVal, hint: ui.internetDisconnectedHint, level: 'err' }
  }
  if (snap.pppStatus === 'connecting') {
    return { value: ui.internetConnectingVal, hint: ui.internetConnectingHint, level: 'warn' }
  }
  if (snap.pppStatus === 'unknown') {
    return { value: ui.internetUnknownVal, hint: ui.internetUnknownHint, level: 'warn' }
  }
  if (snap.internetReachable === true) {
    return {
      value: snap.probeLatencyMs !== null ? `${snap.probeLatencyMs} ms` : ui.internetOkVal,
      hint: ui.internetOkHint,
      level: 'ok'
    }
  }
  if (snap.internetReachable === false) {
    return { value: ui.internetStallVal, hint: ui.internetStallHint, level: 'err' }
  }
  return { value: '--', hint: ui.internetPendingHint, level: 'warn' }
}

function buildDiagnosticSummary(
  state: MonitorStatePayload,
  locale: ResolvedLocale,
  ui: UiStrings
): string {
  const snap = state.snapshot
  const modeLabel =
    state.mode === 'online'
      ? ui.modeOnline
      : state.mode === 'paused'
        ? ui.modePaused
        : ui.modeOffline
  const lines = [ui.diagHeader(formatTime(Date.now())), ui.diagMode(modeLabel)]

  if (snap && state.mode === 'online') {
    const provider = formatProviderName(snap.providerRaw, locale)
    const roam = formatRoamName(snap.roamStatus, locale)
    const rsrpText = snap.rsrpDbm !== null ? `${snap.rsrpDbm} dBm` : '--'
    const barText =
      snap.signalBar !== null
        ? locale === 'zh-CN'
          ? `${snap.signalBar} 格`
          : `${snap.signalBar}/5`
        : '--'
    const probeText =
      snap.internetReachable === true
        ? ui.probeOk(String(snap.probeLatencyMs ?? '--'))
        : snap.internetReachable === false
          ? ui.probeFail(formatSafeErrorCategory(snap.probeErrorCode, locale))
          : ui.probeNotRun

    lines.push(
      ui.diagModel(snap.modelName, snap.firmwareVersion || 'unknown'),
      ui.diagNetwork(provider, snap.networkGen, roam),
      ui.diagSignal(rsrpText, barText),
      ui.diagPpp(snap.pppStatus),
      ui.diagProbe(probeText)
    )
  } else {
    const statusText =
      state.mode === 'paused'
        ? ui.pausedTitle
        : formatSafeErrorCategory(state.lastErrorCode, locale)
    lines.push(ui.diagDeviceState(statusText))
  }

  if (state.activeAlerts.length > 0 && state.mode === 'online') {
    lines.push(ui.diagAlerts(state.activeAlerts.map((a) => a.title).join(' | ')))
  }
  lines.push(
    ui.diagConfig(
      state.settings.pollIntervalSec,
      state.settings.offlineBackoffSec,
      state.settings.minRsrpDbm
    )
  )
  return lines.join('\n')
}

async function copyTextWithFallback(text: string): Promise<'clipboard' | 'execCommand' | 'manual'> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return 'clipboard'
    } catch {
      // Fall through
    }
  }
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    if (ok) return 'execCommand'
  } catch {
    // Fall through
  }
  return 'manual'
}

function SignalBars({ count, level }: { count: number | null; level: 'ok' | 'warn' | 'err' }): JSX.Element {
  const active = count ?? 0
  const heights = [5, 8, 11, 14, 17]
  return (
    <div class="f50-bars" aria-label={`Signal ${count ?? 0}/5`}>
      {heights.map((h, i) => (
        <span
          key={i}
          class={`f50-bar${i < active ? ` active ${level}` : ''}`}
          style={{ height: `${h}px` }}
        />
      ))}
    </div>
  )
}

function App(): JSX.Element {
  const [state, setState] = useState<MonitorStatePayload | null>(null)
  const [showBootstrapHint, setShowBootstrapHint] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null)
  const fallbackRef = useRef<HTMLTextAreaElement | null>(null)
  const noticeTimerRef = useRef<number | null>(null)

  const hostLocaleHint =
    (typeof (orca as { locale?: string }).locale === 'string'
      ? (orca as { locale?: string }).locale
      : undefined) ?? (typeof navigator !== 'undefined' ? navigator.language : undefined)

  const locale: ResolvedLocale = state
    ? state.settings.language === 'auto'
      ? resolveLocale('auto', hostLocaleHint)
      : state.locale
    : resolveLocale('auto', hostLocaleHint)
  const ui = getUiStrings(locale)

  const showNotice = (msg: string) => {
    setNotice(msg)
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null)
      noticeTimerRef.current = null
    }, 3200)
  }

  const fetchState = async () => {
    try {
      const next = await orca.plugin.request('panel.getState')
      setState(next)
    } catch (err) {
      showNotice(ui.noticeReadFailed(err instanceof Error ? err.message : String(err)))
    }
  }

  useEffect(() => {
    const bootstrapTimer = window.setTimeout(() => {
      setShowBootstrapHint(true)
    }, 120)
    void fetchState()

    const sub = orca.plugin.on('state.updated', (payload: MonitorStatePayload) => {
      if (document.visibilityState === 'hidden') return
      setState(payload)
    })

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchState()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.clearTimeout(bootstrapTimer)
      sub.dispose()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (fallbackCopyText && fallbackRef.current) {
      fallbackRef.current.focus()
      fallbackRef.current.select()
    }
  }, [fallbackCopyText])

  const handleRefresh = async () => {
    setBusy(true)
    try {
      const res = await orca.plugin.request('panel.refresh')
      setState(res.state)
      if (res.throttled) {
        showNotice(
          res.retryAfterSec > 0 ? ui.noticeThrottled(res.retryAfterSec) : ui.noticePausedRefresh
        )
      }
    } catch (err) {
      showNotice(ui.noticeRefreshFailed(err instanceof Error ? err.message : String(err)))
    } finally {
      setBusy(false)
    }
  }

  const handleTogglePause = async () => {
    setBusy(true)
    try {
      const next = await orca.plugin.request('panel.togglePause')
      setState(next)
    } catch (err) {
      showNotice(ui.noticeActionFailed(err instanceof Error ? err.message : String(err)))
    } finally {
      setBusy(false)
    }
  }

  const handleSwitchLanguage = async () => {
    setBusy(true)
    try {
      const nextLang = locale === 'zh-CN' ? 'en' : 'zh-CN'
      const next = await orca.plugin.request('panel.setLanguage', { language: nextLang })
      setState(next)
    } catch (err) {
      showNotice(ui.noticeActionFailed(err instanceof Error ? err.message : String(err)))
    } finally {
      setBusy(false)
    }
  }

  const handleCopy = async () => {
    if (!state) return
    const summary = buildDiagnosticSummary(state, locale, ui)
    const method = await copyTextWithFallback(summary)
    if (method === 'manual') {
      setFallbackCopyText(summary)
      showNotice(ui.noticeCopyFallback)
    } else {
      setFallbackCopyText(null)
      showNotice(ui.noticeCopied)
    }
  }

  const isBootstrapping = state === null
  const snap = state?.snapshot ?? null
  const mode = state?.mode ?? null
  const isOffline = mode === 'offline'
  const isPaused = mode === 'paused'
  const showLiveMetrics = mode === 'online' && snap !== null

  const statusTone =
    isBootstrapping || isPaused
      ? ''
      : isOffline
        ? 'tone-danger'
        : !snap
          ? ''
          : `tone-${state?.healthTone ?? 'neutral'}`

  const statusText = isBootstrapping
    ? ''
    : isPaused
      ? ui.statusPaused
      : isOffline
        ? ui.statusOffline
        : !snap
          ? ui.statusConnecting
          : state?.primaryAlert
            ? state.primaryAlert.title
            : ui.statusOnline

  const sigQuality = snap ? getSignalQuality(snap, ui) : null
  const netMeta = snap ? getInternetMeta(snap, ui) : null

  return (
    <div class="f50-root">
      <header class="f50-header">
        <div class="f50-brand">
          <span class={`f50-status-dot ${statusTone}`} />
          <h1 class="f50-title">F50 Pro</h1>
          <span class={`f50-status-text ${statusTone}`}>{statusText}</span>
        </div>
        <div class="f50-actions">
          <button
            class="f50-btn"
            type="button"
            disabled={busy || isBootstrapping || isPaused}
            onClick={handleRefresh}
          >
            {ui.btnRefresh}
          </button>
          <button
            class="f50-btn"
            type="button"
            disabled={busy || isBootstrapping}
            onClick={handleTogglePause}
          >
            {isPaused ? ui.btnResume : ui.btnPause}
          </button>
        </div>
      </header>

      {notice && <div class="f50-notice">{notice}</div>}

      {fallbackCopyText && (
        <section class="f50-copy-fallback">
          <div class="f50-copy-fallback-head">
            <span>{ui.copyFallbackHead}</span>
            <button class="f50-btn" type="button" onClick={() => setFallbackCopyText(null)}>
              {ui.btnClose}
            </button>
          </div>
          <textarea
            ref={fallbackRef}
            class="f50-copy-textarea"
            readOnly
            value={fallbackCopyText}
          />
        </section>
      )}

      {state && state.activeAlerts.length > 0 && mode === 'online' && (
        <section class="f50-alerts" aria-label="Active alerts">
          {state.activeAlerts.map((alert) => (
            <div key={alert.kind} class={`f50-alert-card sev-${alert.severity}`}>
              <div class="f50-alert-title">{alert.title}</div>
              <div class="f50-alert-detail">{alert.detail}</div>
              <div class="f50-alert-advice">{alert.advice}</div>
            </div>
          ))}
        </section>
      )}

      {isBootstrapping ? (
        showBootstrapHint ? (
          <section class="f50-empty">
            <div class="f50-empty-icon" aria-hidden="true">···</div>
            <div class="f50-empty-title">{ui.syncingState}</div>
          </section>
        ) : null
      ) : !showLiveMetrics ? (
        <section class={`f50-empty${isOffline ? ' is-offline' : ''}`}>
          <div class="f50-empty-icon" aria-hidden="true">
            {isPaused ? '❚❚' : isOffline ? '✕' : '···'}
          </div>
          <div class="f50-empty-title">
            {isPaused
              ? ui.pausedTitle
              : isOffline
                ? ui.offlineTitle
                : ui.connectingTitle}
          </div>
          <div class="f50-empty-desc">
            {isPaused
              ? ui.pausedDesc
              : isOffline
                ? ui.offlineDesc
                : ui.connectingDesc}
          </div>
          {isOffline && (
            <div class="f50-empty-action">
              <button class="f50-btn solid" type="button" disabled={busy} onClick={handleRefresh}>
                {ui.btnRetry}
              </button>
            </div>
          )}
        </section>
      ) : (
        <>
          <section class="f50-panel-card" aria-label="Live telemetry">
            <div class="f50-hero">
              <div class="f50-hero-left">
                <div class="f50-hero-network">
                  {formatProviderName(snap.providerRaw, locale)} · {snap.networkGen}
                </div>
                <div class="f50-hero-sub">
                  {formatRoamName(snap.roamStatus, locale)} · {snap.modelName}
                </div>
              </div>
              <div class="f50-hero-right">
                <div class="f50-hero-rsrp num">
                  {snap.rsrpDbm !== null ? snap.rsrpDbm : '--'}
                  <span class="f50-hero-unit">dBm</span>
                </div>
                <SignalBars count={snap.signalBar} level={sigQuality?.level ?? 'warn'} />
              </div>
            </div>

            <div class="f50-metrics-strip">
              <div class="f50-metric-cell">
                <span class="f50-metric-label">{ui.metricSignalBars}</span>
                <span class={`f50-metric-val num ${sigQuality?.level ?? ''}`}>
                  {snap.signalBar !== null ? `${snap.signalBar} / 5` : '--'}
                </span>
                <span class="f50-metric-hint">{sigQuality?.label ?? '--'}</span>
              </div>

              <div class="f50-metric-cell">
                <span class="f50-metric-label">{ui.metricInternet}</span>
                <span class={`f50-metric-val num ${netMeta?.level ?? ''}`}>
                  {netMeta?.value ?? '--'}
                </span>
                <span class="f50-metric-hint">{netMeta?.hint ?? '--'}</span>
              </div>
            </div>
          </section>

          {state && (
            <section class="f50-panel-card" aria-label={ui.trendTitle}>
              <SparklineChart
                id="rsrp"
                title={ui.trendTitle}
                unit=" dBm"
                points={state.history.map((p) => ({ ts: p.ts, value: p.rsrpDbm }))}
                threshold={state.settings.minRsrpDbm}
                thresholdLabel={`${state.settings.minRsrpDbm} dBm`}
                strokeColor="var(--f50-chart-rsrp)"
                minSpan={12}
                minLabel={ui.trendMin}
                nowLabel={ui.trendNow}
                maxLabel={ui.trendMax}
                thresholdPrefix={ui.trendThresholdPrefix}
                emptyText={ui.trendEmpty}
              />
            </section>
          )}
        </>
      )}

      {!isBootstrapping && (
        <footer class="f50-footer num">
          <span>
            {showLiveMetrics
              ? ui.footerUpdated(formatTime(state?.lastSuccessAt ?? null), state?.nextPollInSec ?? 20)
              : isPaused
                ? ui.footerPaused
                : isOffline
                  ? ui.footerOffline(state?.settings.offlineBackoffSec ?? 90)
                  : ui.footerConnecting}
          </span>
          <div class="f50-footer-actions">
            <button
              class="f50-link-btn"
              type="button"
              disabled={busy || !state}
              onClick={handleSwitchLanguage}
            >
              {ui.btnSwitchLang}
            </button>
            <button class="f50-link-btn" type="button" disabled={!state} onClick={handleCopy}>
              {ui.btnCopyDiag}
            </button>
          </div>
        </footer>
      )}
    </div>
  )
}

const root = document.getElementById('app')
if (root) {
  render(<App />, root)
}
