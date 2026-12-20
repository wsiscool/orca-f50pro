import { render, type JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import '../protocol.ts'
import type { DeviceSnapshot, MonitorStatePayload } from '../shared/types.ts'
import { SparklineChart } from './components/SparklineChart.tsx'

function formatTime(ts: number | null): string {
  if (!ts) return '--:--:--'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function formatRoamLabel(raw: string): string {
  const norm = raw.trim().toLowerCase()
  if (!norm || norm === 'home') return '本地'
  if (norm === 'roam' || norm === 'roaming') return '漫游'
  return raw.trim()
}

function getSignalQuality(snap: DeviceSnapshot): { label: string; level: 'ok' | 'warn' | 'err' } {
  if (snap.rsrpDbm !== null) {
    if (snap.rsrpDbm >= -85) return { label: '极佳', level: 'ok' }
    if (snap.rsrpDbm >= -95) return { label: '良好', level: 'ok' }
    if (snap.rsrpDbm >= -104) return { label: '一般', level: 'warn' }
    return { label: '极弱', level: 'err' }
  }
  if (snap.signalBar !== null) {
    if (snap.signalBar >= 4) return { label: '良好', level: 'ok' }
    if (snap.signalBar >= 2) return { label: '一般', level: 'warn' }
    return { label: '极弱', level: 'err' }
  }
  return { label: '未知', level: 'warn' }
}

function getTempLevel(tempC: number | null, maxTempC: number): 'ok' | 'warn' | 'err' {
  if (tempC === null) return 'warn'
  if (tempC >= maxTempC) return 'err'
  if (tempC >= maxTempC - 5) return 'warn'
  return 'ok'
}

function getInternetMeta(snap: DeviceSnapshot): {
  value: string
  hint: string
  level: 'ok' | 'warn' | 'err'
} {
  if (snap.pppStatus === 'disconnected') {
    return { value: '未拨号', hint: '蜂窝断开', level: 'err' }
  }
  if (snap.pppStatus === 'connecting') {
    return { value: '拨号中', hint: '连接中', level: 'warn' }
  }
  if (snap.pppStatus === 'unknown') {
    return { value: '未知', hint: '状态未知', level: 'warn' }
  }
  if (snap.internetReachable === true) {
    return {
      value: snap.probeLatencyMs !== null ? `${snap.probeLatencyMs} ms` : '正常',
      hint: '204 正常',
      level: 'ok'
    }
  }
  if (snap.internetReachable === false) {
    return { value: '无响应', hint: '疑似假在线', level: 'err' }
  }
  return { value: '--', hint: '待探活', level: 'warn' }
}

function formatSafeErrorCategory(code: string | null): string {
  if (!code) return '未知异常'
  if (code === 'timeout') return '请求超时'
  if (code === 'network' || code === 'network_error') return '网络连接失败'
  if (code === 'http') return '网关 HTTP 异常'
  if (code === 'parse') return '响应解析异常'
  if (code === 'non-target') return '非目标设备'
  if (code === 'invalid_url' || code === 'unsupported_protocol') return '探活地址配置无效'
  if (code.startsWith('http_')) return `返回非 204（${code.toUpperCase()}）`
  if (code === 'aborted') return '已取消'
  return '连接异常'
}

function buildDiagnosticSummary(state: MonitorStatePayload): string {
  const snap = state.snapshot
  const lines = [
    `[F50 Pro 诊断摘要] ${formatTime(Date.now())}`,
    `运行模式: ${state.mode === 'online' ? '在线监控' : state.mode === 'paused' ? '已暂停' : '已离线'}`
  ]
  if (snap && state.mode === 'online') {
    lines.push(
      `设备型号: ${snap.modelName} (${snap.firmwareVersion || 'unknown'})`,
      `网络制式: ${snap.providerLabel} · ${snap.networkGen} (${formatRoamLabel(snap.roamStatus)})`,
      `信号强度: ${snap.rsrpDbm !== null ? `${snap.rsrpDbm} dBm` : '--'} / ${snap.signalBar !== null ? `${snap.signalBar} 格` : '--'}`,
      `机身温度: ${snap.tempC !== null ? `${snap.tempC}°C` : '--'}`,
      `蜂窝拨号: ${snap.pppStatus}`,
      `外网探活: ${snap.internetReachable === true ? `正常 (${snap.probeLatencyMs ?? '--'}ms)` : snap.internetReachable === false ? `失败 (${formatSafeErrorCategory(snap.probeErrorCode)})` : '未探测'}`
    )
  } else {
    lines.push(`设备状态: ${state.mode === 'paused' ? '监控已暂停' : `未连接 (${formatSafeErrorCategory(state.lastErrorCode)})`}`)
  }
  if (state.activeAlerts.length > 0 && state.mode === 'online') {
    lines.push(`活跃告警: ${state.activeAlerts.map((a) => a.title).join(' | ')}`)
  }
  lines.push(
    `轮询配置: 在线 ${state.settings.pollIntervalSec}s / 离线退避 ${state.settings.offlineBackoffSec}s / 弱信号阈值 ${state.settings.minRsrpDbm}dBm / 高温阈值 ${state.settings.maxTempC}°C`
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
    <div class="f50-bars" aria-label={`信号 ${count ?? 0} 格`}>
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
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null)
  const fallbackRef = useRef<HTMLTextAreaElement | null>(null)
  const noticeTimerRef = useRef<number | null>(null)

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
      showNotice(`读取状态失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  useEffect(() => {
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
          res.retryAfterSec > 0
            ? `刷新过快，请 ${res.retryAfterSec}s 后重试`
            : '监控已暂停，请先恢复'
        )
      }
    } catch (err) {
      showNotice(`刷新失败：${err instanceof Error ? err.message : String(err)}`)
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
      showNotice(`操作失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const handleCopy = async () => {
    if (!state) return
    const summary = buildDiagnosticSummary(state)
    const method = await copyTextWithFallback(summary)
    if (method === 'manual') {
      setFallbackCopyText(summary)
      showNotice('当前环境限制剪贴板，请按 Ctrl+C 复制下方摘要')
    } else {
      setFallbackCopyText(null)
      showNotice('已复制诊断摘要')
    }
  }

  const snap = state?.snapshot ?? null
  const mode = state?.mode ?? 'offline'
  const isOffline = mode === 'offline'
  const showLiveMetrics = mode === 'online' && snap !== null

  const statusTone =
    mode === 'paused'
      ? ''
      : isOffline
        ? 'tone-danger'
        : !snap
          ? ''
          : `tone-${state?.healthTone ?? 'neutral'}`

  const statusText =
    mode === 'paused'
      ? '已暂停'
      : isOffline
        ? '已离线'
        : !snap
          ? '连接中'
          : state?.primaryAlert
            ? state.primaryAlert.title
            : '在线'

  const sigQuality = snap ? getSignalQuality(snap) : null
  const tempLevel = snap && state ? getTempLevel(snap.tempC, state.settings.maxTempC) : 'ok'
  const netMeta = snap ? getInternetMeta(snap) : null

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
            disabled={busy || mode === 'paused'}
            onClick={handleRefresh}
          >
            刷新
          </button>
          <button class="f50-btn" type="button" disabled={busy || !state} onClick={handleTogglePause}>
            {mode === 'paused' ? '恢复' : '暂停'}
          </button>
        </div>
      </header>

      {notice && <div class="f50-notice">{notice}</div>}

      {fallbackCopyText && (
        <section class="f50-copy-fallback">
          <div class="f50-copy-fallback-head">
            <span>诊断摘要（按 Ctrl+C 复制）</span>
            <button class="f50-btn" type="button" onClick={() => setFallbackCopyText(null)}>
              关闭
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
        <section class="f50-alerts" aria-label="活跃告警">
          {state.activeAlerts.map((alert) => (
            <div key={alert.kind} class={`f50-alert-card sev-${alert.severity}`}>
              <div class="f50-alert-title">{alert.title}</div>
              <div class="f50-alert-detail">{alert.detail}</div>
              <div class="f50-alert-advice">{alert.advice}</div>
            </div>
          ))}
        </section>
      )}

      {!showLiveMetrics ? (
        <section class={`f50-empty${isOffline ? ' is-offline' : ''}`}>
          <div class="f50-empty-icon" aria-hidden="true">
            {mode === 'paused' ? '❚❚' : isOffline ? '✕' : '···'}
          </div>
          <div class="f50-empty-title">
            {mode === 'paused'
              ? '监控已暂停'
              : isOffline
                ? 'F50 Pro 已离线'
                : '正在连接 F50 Pro…'}
          </div>
          <div class="f50-empty-desc">
            {mode === 'paused'
              ? '后台轮询已暂停，可随时恢复。'
              : isOffline
                ? '未连接到 F50 Pro 随身 Wi-Fi，连入后自动恢复。'
                : '正在直连 192.168.0.1…'}
          </div>
          {isOffline && (
            <div class="f50-empty-action">
              <button class="f50-btn solid" type="button" disabled={busy} onClick={handleRefresh}>
                立即重试
              </button>
            </div>
          )}
        </section>
      ) : (
        <>
          <section class="f50-panel-card" aria-label="实时状态概览">
            <div class="f50-hero">
              <div class="f50-hero-left">
                <div class="f50-hero-network">
                  {snap.providerLabel} · {snap.networkGen}
                </div>
                <div class="f50-hero-sub">
                  {formatRoamLabel(snap.roamStatus)} · {snap.modelName}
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
                <span class="f50-metric-label">机身温度</span>
                <span class={`f50-metric-val num ${tempLevel}`}>
                  {snap.tempC !== null ? `${snap.tempC}°C` : '--'}
                </span>
                <span class="f50-metric-hint num">阈值 {state?.settings.maxTempC ?? 45}°C</span>
              </div>

              <div class="f50-metric-cell">
                <span class="f50-metric-label">信号格数</span>
                <span class={`f50-metric-val num ${sigQuality?.level ?? ''}`}>
                  {snap.signalBar !== null ? `${snap.signalBar} / 5` : '--'}
                </span>
                <span class="f50-metric-hint">{sigQuality?.label ?? '--'}</span>
              </div>

              <div class="f50-metric-cell">
                <span class="f50-metric-label">外网连通</span>
                <span class={`f50-metric-val num ${netMeta?.level ?? ''}`}>
                  {netMeta?.value ?? '--'}
                </span>
                <span class="f50-metric-hint">{netMeta?.hint ?? '--'}</span>
              </div>
            </div>
          </section>

          {state && (
            <section class="f50-panel-card" aria-label="近期 30 分钟趋势">
              <SparklineChart
                id="rsrp"
                title="信号趋势"
                unit=" dBm"
                points={state.history.map((p) => ({ ts: p.ts, value: p.rsrpDbm }))}
                threshold={state.settings.minRsrpDbm}
                thresholdLabel={`${state.settings.minRsrpDbm} dBm`}
                strokeColor="var(--f50-chart-rsrp)"
                minSpan={12}
              />
              <SparklineChart
                id="temp"
                title="温度趋势"
                unit="°C"
                points={state.history.map((p) => ({ ts: p.ts, value: p.tempC }))}
                threshold={state.settings.maxTempC}
                thresholdLabel={`${state.settings.maxTempC}°C`}
                strokeColor="var(--f50-success)"
                minSpan={8}
              />
            </section>
          )}
        </>
      )}

      <footer class="f50-footer num">
        <span>
          {showLiveMetrics
            ? `更新于 ${formatTime(state?.lastSuccessAt ?? null)} · ${state?.nextPollInSec ?? 20}s`
            : mode === 'paused'
              ? 'MU3353 · 已暂停'
              : isOffline
                ? `MU3353 · ${state?.settings.offlineBackoffSec ?? 90}s 探测`
                : 'MU3353 · 连接中'}
        </span>
        <button class="f50-link-btn" type="button" disabled={!state} onClick={handleCopy}>
          复制诊断
        </button>
      </footer>
    </div>
  )
}

const root = document.getElementById('app')
if (root) {
  render(<App />, root)
}
