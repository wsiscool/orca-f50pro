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

function getTempMeta(tempC: number | null, maxTempC: number): {
  label: string
  level: 'ok' | 'warn' | 'err'
  pct: number
} {
  if (tempC === null) return { label: '未知', level: 'warn', pct: 0 }
  const pct = Math.max(8, Math.min(100, Math.round(((tempC - 20) / 45) * 100)))
  if (tempC >= maxTempC) return { label: '偏高', level: 'err', pct }
  if (tempC >= maxTempC - 5) return { label: '温热', level: 'warn', pct }
  return { label: '正常', level: 'ok', pct }
}

function getInternetMeta(snap: DeviceSnapshot): {
  value: string
  badge: string
  level: 'ok' | 'warn' | 'err'
  sub: string
} {
  if (snap.pppStatus === 'disconnected') {
    return { value: '未拨号', badge: '断网', level: 'err', sub: `PPP: ${snap.pppStatusRaw || 'disconnected'}` }
  }
  if (snap.pppStatus === 'connecting') {
    return { value: '拨号中', badge: '连接中', level: 'warn', sub: `PPP: ${snap.pppStatusRaw || 'connecting'}` }
  }
  if (snap.pppStatus === 'unknown') {
    return { value: '未知', badge: '未知', level: 'warn', sub: `PPP: ${snap.pppStatusRaw || 'unknown'}` }
  }
  if (snap.internetReachable === true) {
    return {
      value: snap.probeLatencyMs !== null ? `${snap.probeLatencyMs} ms` : '连通',
      badge: '正常',
      level: 'ok',
      sub: 'HTTP 204 真实往返正常'
    }
  }
  if (snap.internetReachable === false) {
    return {
      value: '无响应',
      badge: '疑似假在线',
      level: 'err',
      sub: snap.probeError || '外网 204 探活失败'
    }
  }
  return { value: '--', badge: '待探活', level: 'warn', sub: '等待下一次探活' }
}

function formatRoamLabel(raw: string): string {
  const norm = raw.trim().toLowerCase()
  if (!norm) return '本地'
  if (norm === 'home') return '本地'
  if (norm === 'roam' || norm === 'roaming') return '漫游'
  return raw.trim()
}

function formatNetworkSubLabel(snap: DeviceSnapshot): string {
  const roam = formatRoamLabel(snap.roamStatus)
  switch (snap.networkGen) {
    case '5G SA':
      return `${roam} · 5G 独立组网`
    case '5G NSA':
      return `${roam} · 5G 非独立组网`
    case '4G':
      return `${roam} · 4G LTE`
    case 'NO_SERVICE':
      return `${roam} · 无蜂窝服务`
    default:
      return roam
  }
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
    `运行模式: ${state.mode === 'online' ? '在线监控' : state.mode === 'paused' ? '已暂停' : '离线退避'}`
  ]
  if (snap) {
    lines.push(
      `设备型号: ${snap.modelName} (${snap.firmwareVersion || 'unknown'})`,
      `网络制式: ${snap.providerLabel} · ${snap.networkGen} (${formatRoamLabel(snap.roamStatus)})`,
      `信号强度: ${snap.rsrpDbm !== null ? `${snap.rsrpDbm} dBm` : '--'} / ${snap.signalBar !== null ? `${snap.signalBar} 格` : '--'}`,
      `机身温度: ${snap.tempC !== null ? `${snap.tempC}°C` : '--'}`,
      `蜂窝拨号: ${snap.pppStatus}`,
      `外网探活: ${snap.internetReachable === true ? `正常 (${snap.probeLatencyMs ?? '--'}ms)` : snap.internetReachable === false ? `失败 (${formatSafeErrorCategory(snap.probeErrorCode)})` : '未探测'}`,
      `最后成功: ${formatTime(state.lastSuccessAt)}${state.mode === 'offline' ? '（当前处于离线缓存态）' : ''}`
    )
  } else {
    lines.push(`设备状态: 未获取快照 (${formatSafeErrorCategory(state.lastErrorCode)})`)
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
      // Fall through to execCommand fallback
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
    // Fall through to manual selectable box
  }
  return 'manual'
}

function SignalBars({ count, level }: { count: number | null; level: 'ok' | 'warn' | 'err' }): JSX.Element {
  const active = count ?? 0
  const heights = [4, 7, 10, 13, 16]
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
    }, 3500)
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
            ? `距离上次采集不足 10 秒，已沿用最新快照（约 ${res.retryAfterSec}s 后可刷新）`
            : '监控已暂停，请先恢复监控'
        )
      } else {
        showNotice('已刷新最新设备状态')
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
      showNotice(next.mode === 'paused' ? '已暂停后台轮询' : '已恢复后台监控')
    } catch (err) {
      showNotice(`切换状态失败：${err instanceof Error ? err.message : String(err)}`)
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
      showNotice('当前环境限制剪贴板写入，已展开只读诊断框，请按 Ctrl+C 复制')
    } else {
      setFallbackCopyText(null)
      showNotice('已复制脱敏诊断摘要到剪贴板')
    }
  }

  const snap = state?.snapshot ?? null
  const mode = state?.mode ?? 'offline'
  const pillLabel =
    mode === 'paused'
      ? '已暂停'
      : mode === 'offline' || !snap
        ? '离线退避'
        : state?.primaryAlert
          ? state.primaryAlert.severity === 'danger'
            ? '严重告警'
            : '注意告警'
          : '在线正常'
  const pillToneClass =
    mode === 'paused' || mode === 'offline' || !snap
      ? ''
      : `tone-${state?.healthTone ?? 'neutral'}`

  const sigQuality = snap ? getSignalQuality(snap) : null
  const tempMeta = snap && state ? getTempMeta(snap.tempC, state.settings.maxTempC) : null
  const netMeta = snap ? getInternetMeta(snap) : null

  return (
    <div class="f50-root">
      <header class="f50-header">
        <div class="f50-title-group">
          <h1 class="f50-title">F50 Pro 监控</h1>
          <span class={`f50-pill ${pillToneClass}`}>
            <span class="f50-pill-dot" />
            {pillLabel}
          </span>
        </div>
        <div class="f50-actions">
          <button
            class="f50-btn primary"
            type="button"
            disabled={busy || mode === 'paused'}
            onClick={handleRefresh}
          >
            刷新
          </button>
          <button class="f50-btn" type="button" disabled={busy || !state} onClick={handleTogglePause}>
            {mode === 'paused' ? '恢复' : '暂停'}
          </button>
          <button class="f50-btn" type="button" disabled={!state} onClick={handleCopy}>
            复制诊断
          </button>
        </div>
      </header>

      {notice && <div class="f50-notice">{notice}</div>}

      {fallbackCopyText && (
        <section class="f50-copy-fallback">
          <div class="f50-copy-fallback-head">
            <span>脱敏诊断摘要（已全选，按 Ctrl+C 复制）</span>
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

      {state && mode === 'offline' && snap && (
        <section class="f50-alerts" aria-label="离线缓存提示">
          <div class="f50-alert-card sev-warning">
            <div class="f50-alert-title">设备已离线，当前展示历史缓存数据</div>
            <div class="f50-alert-detail">
              最后成功采集：{formatTime(state.lastSuccessAt)} · 最近尝试：{formatTime(state.lastAttemptAt)}
            </div>
            <div class="f50-alert-advice">
              已切换至 {state.settings.offlineBackoffSec} 秒静默退避探测，重新连入 F50 Pro 后将自动恢复。
            </div>
          </div>
        </section>
      )}

      {!snap ? (
        <section class="f50-empty">
          <div class="f50-empty-title">
            {mode === 'paused' ? '监控已暂停' : '等待连接中兴 F50 Pro (MU3353)'}
          </div>
          <div class="f50-empty-desc">
            {state?.lastError ?? '请确认电脑已接入 F50 Pro 随身 Wi-Fi，插件将在连入后自动恢复采集。'}
          </div>
        </section>
      ) : (
        <>
          <section class="f50-kpi-grid" aria-label="核心遥测指标">
            <div class="f50-card">
              <div class="f50-card-head">
                <span>蜂窝信号</span>
                {sigQuality && <span class={`f50-badge ${sigQuality.level}`}>{sigQuality.label}</span>}
              </div>
              <div class="f50-card-value-row">
                <div class="f50-kpi-value num">
                  {snap.rsrpDbm !== null ? snap.rsrpDbm : '--'}
                  <span class="f50-kpi-unit">dBm</span>
                </div>
                <SignalBars count={snap.signalBar} level={sigQuality?.level ?? 'warn'} />
              </div>
              <div class="f50-card-sub">
                信号格数：{snap.signalBar !== null ? `${snap.signalBar} / 5 格` : '--'}
              </div>
            </div>

            <div class="f50-card">
              <div class="f50-card-head">
                <span>机身温度</span>
                {tempMeta && <span class={`f50-badge ${tempMeta.level}`}>{tempMeta.label}</span>}
              </div>
              <div class="f50-card-value-row">
                <div class="f50-kpi-value num">
                  {snap.tempC !== null ? snap.tempC : '--'}
                  <span class="f50-kpi-unit">°C</span>
                </div>
                <span class="f50-card-sub num">阈值 {state?.settings.maxTempC ?? 45}°C</span>
              </div>
              <div class="f50-meter" aria-hidden="true">
                <div
                  class={`f50-meter-fill ${tempMeta?.level ?? 'ok'}`}
                  style={{ width: `${tempMeta?.pct ?? 0}%` }}
                />
              </div>
            </div>

            <div class="f50-card">
              <div class="f50-card-head">
                <span>网络与运营商</span>
                <span class="f50-badge ok">{snap.networkGen}</span>
              </div>
              <div class="f50-card-value-row">
                <div class="f50-kpi-value">{snap.providerLabel}</div>
              </div>
              <div class="f50-card-sub">
                {formatNetworkSubLabel(snap)}
              </div>
            </div>

            <div class="f50-card">
              <div class="f50-card-head">
                <span>外网连通</span>
                {netMeta && <span class={`f50-badge ${netMeta.level}`}>{netMeta.badge}</span>}
              </div>
              <div class="f50-card-value-row">
                <div class="f50-kpi-value num">{netMeta?.value ?? '--'}</div>
              </div>
              <div class="f50-card-sub" title={netMeta?.sub}>
                {netMeta?.sub ?? '--'}
              </div>
            </div>
          </section>

          {state && (
            <section class="f50-trends-grid" aria-label="近期 30 分钟趋势">
              <SparklineChart
                id="rsrp"
                title="信号趋势（RSRP）"
                unit=" dBm"
                points={state.history.map((p) => ({ ts: p.ts, value: p.rsrpDbm }))}
                threshold={state.settings.minRsrpDbm}
                thresholdLabel={`${state.settings.minRsrpDbm} dBm`}
                strokeColor="var(--f50-chart-rsrp)"
                minSpan={12}
              />
              <SparklineChart
                id="temp"
                title="机身温度趋势"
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
          {snap ? `${snap.modelName} · ${snap.firmwareVersion || 'F50 Pro'}` : 'MU3353'}
        </span>
        <span>
          {mode === 'offline' && state?.lastAttemptAt
            ? `最后成功 ${formatTime(state.lastSuccessAt)} · 尝试 ${formatTime(state.lastAttemptAt)}`
            : `最后成功 ${formatTime(state?.lastSuccessAt ?? null)}`}
          {state?.nextPollInSec ? ` · 周期 ${state.nextPollInSec}s` : ''}
        </span>
      </footer>
    </div>
  )
}

const root = document.getElementById('app')
if (root) {
  render(<App />, root)
}
