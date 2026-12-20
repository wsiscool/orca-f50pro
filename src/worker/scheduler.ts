import type { DeviceSnapshot, HistoryPoint, PluginSettings, SchedulerMode } from '../shared/types.ts'
import type { FetchF50Result } from './f50-client.ts'
import type { ProbeResult } from './net-probe.ts'

export const MIN_POLL_INTERVAL_SEC = 10
export const OFFLINE_BACKOFF_MIN_SEC = 60
export const OFFLINE_BACKOFF_MAX_SEC = 120
export const OFFLINE_FAILURE_THRESHOLD = 2
export const HISTORY_WINDOW_MS = 30 * 60 * 1000
export const HISTORY_MAX_POINTS = 180

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

export function getEffectivePollSec(settings: PluginSettings): number {
  return Math.max(MIN_POLL_INTERVAL_SEC, Math.round(settings.pollIntervalSec))
}

export function getEffectiveBackoffSec(settings: PluginSettings): number {
  return Math.round(clampNumber(settings.offlineBackoffSec, OFFLINE_BACKOFF_MIN_SEC, OFFLINE_BACKOFF_MAX_SEC))
}

export interface SchedulerUpdateEvent {
  reason: 'sample' | 'offline' | 'pause' | 'resume' | 'settings'
  mode: SchedulerMode
  snapshot: DeviceSnapshot | null
  history: HistoryPoint[]
  lastSuccessAt: number | null
  lastAttemptAt: number | null
  nextPollInSec: number | null
  lastErrorCode: string | null
  lastError: string | null
}

export interface SchedulerDeps {
  fetchStatus: (gateway: string, signal: AbortSignal, nowMs: number) => Promise<FetchF50Result>
  probeInternet: (probeUrl: string, signal: AbortSignal) => Promise<ProbeResult>
  onUpdate: (event: SchedulerUpdateEvent) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export class MonitorScheduler {
  private settings: PluginSettings
  private readonly deps: SchedulerDeps
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  private mode: SchedulerMode = 'online'
  private started = false
  private stopped = false
  private generation = 0
  private timerHandle: unknown = null
  private inFlight: Promise<void> | null = null
  private activeController: AbortController | null = null

  private consecutiveFailures = 0
  private lastRequestAtMs: number | null = null
  private lastSuccessAtMs: number | null = null
  private lastAttemptAtMs: number | null = null
  private lastErrorCode: string | null = null
  private lastError: string | null = null
  private latestSnapshot: DeviceSnapshot | null = null
  private history: HistoryPoint[] = []

  constructor(initialSettings: PluginSettings, deps: SchedulerDeps) {
    this.settings = { ...initialSettings }
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  start(): void {
    if (this.started && !this.stopped) return
    this.started = true
    this.stopped = false
    this.mode = 'online'
    this.generation += 1
    void this.runCycle(this.generation)
  }

  stop(): void {
    this.stopped = true
    this.generation += 1
    this.cancelTimer()
    this.abortInFlight()
  }

  pause(): void {
    if (this.mode === 'paused') return
    this.mode = 'paused'
    this.generation += 1
    this.cancelTimer()
    this.abortInFlight()
    this.emit('pause')
  }

  resume(): void {
    if (this.mode !== 'paused') return
    this.stopped = false
    this.mode = this.consecutiveFailures >= OFFLINE_FAILURE_THRESHOLD ? 'offline' : 'online'
    this.generation += 1
    this.emit('resume')
    const waitMs = this.remainingMinIntervalMs()
    if (waitMs > 0) {
      this.scheduleNext(waitMs, this.generation)
    } else {
      void this.runCycle(this.generation)
    }
  }

  togglePause(): SchedulerMode {
    if (this.mode === 'paused') {
      this.resume()
    } else {
      this.pause()
    }
    return this.mode
  }

  updateSettings(nextSettings: PluginSettings): void {
    this.settings = { ...nextSettings }
    if (this.mode !== 'paused' && !this.stopped && !this.inFlight && this.timerHandle !== null) {
      this.cancelTimer()
      this.scheduleNext(this.currentIntervalSec() * 1000, this.generation)
    }
    this.emit('settings')
  }

  async triggerManualRefresh(): Promise<{ throttled: boolean; retryAfterSec: number }> {
    if (this.stopped) {
      return { throttled: true, retryAfterSec: MIN_POLL_INTERVAL_SEC }
    }
    if (this.mode === 'paused') {
      return { throttled: true, retryAfterSec: 0 }
    }
    if (this.inFlight) {
      const retrySec = Math.max(1, Math.ceil(this.remainingMinIntervalMs() / 1000))
      return { throttled: true, retryAfterSec: retrySec }
    }
    const waitMs = this.remainingMinIntervalMs()
    if (waitMs > 0) {
      return { throttled: true, retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)) }
    }

    this.cancelTimer()
    await this.runCycle(this.generation)
    return { throttled: false, retryAfterSec: 0 }
  }

  getState(): Omit<SchedulerUpdateEvent, 'reason'> {
    this.pruneHistory(this.now())
    return {
      mode: this.mode,
      snapshot: this.latestSnapshot,
      history: this.history.slice(),
      lastSuccessAt: this.lastSuccessAtMs,
      lastAttemptAt: this.lastAttemptAtMs,
      nextPollInSec: this.mode === 'paused' ? null : this.currentIntervalSec(),
      lastErrorCode: this.lastErrorCode,
      lastError: this.lastError
    }
  }

  private remainingMinIntervalMs(): number {
    if (this.lastRequestAtMs === null) return 0
    const elapsed = this.now() - this.lastRequestAtMs
    return Math.max(0, MIN_POLL_INTERVAL_SEC * 1000 - elapsed)
  }

  private currentIntervalSec(): number {
    return this.mode === 'offline'
      ? getEffectiveBackoffSec(this.settings)
      : getEffectivePollSec(this.settings)
  }

  private cancelTimer(): void {
    if (this.timerHandle !== null) {
      this.clearTimer(this.timerHandle)
      this.timerHandle = null
    }
  }

  private abortInFlight(): void {
    if (this.activeController) {
      this.activeController.abort()
      this.activeController = null
    }
  }

  private scheduleNext(delayMs: number, gen: number): void {
    if (this.stopped || this.mode === 'paused' || gen !== this.generation) return
    this.cancelTimer()
    this.timerHandle = this.setTimer(() => {
      this.timerHandle = null
      if (this.stopped || this.mode === 'paused' || gen !== this.generation) return
      void this.runCycle(gen)
    }, delayMs)
  }

  private pruneHistory(nowMs: number): void {
    const cutoff = nowMs - HISTORY_WINDOW_MS
    while (this.history.length > 0 && this.history[0].ts < cutoff) {
      this.history.shift()
    }
    if (this.history.length > HISTORY_MAX_POINTS) {
      this.history.splice(0, this.history.length - HISTORY_MAX_POINTS)
    }
  }

  private pushHistory(point: HistoryPoint, nowMs: number): void {
    this.history.push(point)
    this.pruneHistory(nowMs)
  }

  private emit(reason: SchedulerUpdateEvent['reason']): void {
    this.deps.onUpdate({
      reason,
      ...this.getState()
    })
  }

  private isCancelled(gen: number): boolean {
    return this.stopped || this.mode === 'paused' || gen !== this.generation
  }

  private async runCycle(gen: number): Promise<void> {
    if (this.inFlight || this.isCancelled(gen)) {
      return
    }

    const controller = new AbortController()
    this.activeController = controller
    const reqStartMs = this.now()
    this.lastRequestAtMs = reqStartMs

    const task = (async () => {
      try {
        const res = await this.deps.fetchStatus(this.settings.gateway, controller.signal, reqStartMs)
        if (this.isCancelled(gen)) {
          return
        }

        if (!res.ok) {
          if (res.reason === 'aborted') return
          this.consecutiveFailures += 1
          this.lastAttemptAtMs = this.now()
          this.lastErrorCode = res.reason
          this.lastError = res.message
          if (this.consecutiveFailures >= OFFLINE_FAILURE_THRESHOLD) {
            this.mode = 'offline'
          }
          this.emit('offline')
          return
        }

        const snapshot: DeviceSnapshot = { ...res.snapshot }
        if (snapshot.pppStatus === 'connected') {
          const probe = await this.deps.probeInternet(this.settings.probeUrl, controller.signal)
          if (this.isCancelled(gen)) {
            return
          }
          if (!probe.aborted) {
            snapshot.internetReachable = probe.reachable
            snapshot.probeLatencyMs = probe.latencyMs
            snapshot.probeErrorCode = probe.errorCode
            snapshot.probeError = probe.error
          }
        } else {
          snapshot.internetReachable = null
          snapshot.probeLatencyMs = null
          snapshot.probeErrorCode = null
          snapshot.probeError = null
        }

        const doneMs = this.now()
        this.consecutiveFailures = 0
        this.mode = 'online'
        this.lastSuccessAtMs = snapshot.ts
        this.lastAttemptAtMs = doneMs
        this.lastErrorCode = null
        this.lastError = null
        if (
          this.latestSnapshot !== null &&
          this.latestSnapshot.modelName.trim().toUpperCase() !== snapshot.modelName.trim().toUpperCase()
        ) {
          this.history = []
        }
        this.latestSnapshot = snapshot
        this.pushHistory(
          {
            ts: snapshot.ts,
            rsrpDbm: snapshot.rsrpDbm,
            signalBar: snapshot.signalBar,
            networkGen: snapshot.networkGen,
            internetReachable: snapshot.internetReachable,
            probeLatencyMs: snapshot.probeLatencyMs
          },
          doneMs
        )
        this.emit('sample')
      } finally {
        if (this.activeController === controller) {
          this.activeController = null
        }
        this.inFlight = null
        if (!this.isCancelled(gen)) {
          this.scheduleNext(this.currentIntervalSec() * 1000, gen)
        }
      }
    })()

    this.inFlight = task
    await task
  }
}
