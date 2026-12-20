import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_SETTINGS, type DeviceSnapshot } from '../src/shared/types.ts'
import {
  getEffectiveBackoffSec,
  getEffectivePollSec,
  HISTORY_MAX_POINTS,
  MonitorScheduler,
  type SchedulerUpdateEvent
} from '../src/worker/scheduler.ts'

function makeSnapshot(ts: number, overrides: Partial<DeviceSnapshot> = {}): DeviceSnapshot {
  return {
    ts,
    modelName: 'MU3353',
    firmwareVersion: 'BD_CNMU3353V1.0.0B12',
    providerRaw: 'UNICOM',
    providerLabel: '联通',
    networkTypeRaw: 'SA',
    networkGen: '5G SA',
    signalBar: 5,
    rsrpDbm: -91,
    pppStatusRaw: 'ipv4_ipv6_connected',
    pppStatus: 'connected',
    roamStatus: 'Home',
    wifiOn: true,
    batteryCharging: '2',
    batteryPers: '4',
    internetReachable: null,
    probeLatencyMs: null,
    probeErrorCode: null,
    probeError: null,
    ...overrides
  }
}

describe('MonitorScheduler', () => {
  it('clamps pollIntervalSec >= 10 and offlineBackoffSec within 60..120', () => {
    assert.equal(getEffectivePollSec({ ...DEFAULT_SETTINGS, pollIntervalSec: 3 }), 10)
    assert.equal(getEffectivePollSec({ ...DEFAULT_SETTINGS, pollIntervalSec: 25 }), 25)
    assert.equal(getEffectiveBackoffSec({ ...DEFAULT_SETTINGS, offlineBackoffSec: 15 }), 60)
    assert.equal(getEffectiveBackoffSec({ ...DEFAULT_SETTINGS, offlineBackoffSec: 300 }), 120)
    assert.equal(getEffectiveBackoffSec({ ...DEFAULT_SETTINGS, offlineBackoffSec: 90 }), 90)
  })

  it('enforces single-flight and unified 10s throttle on manual refresh', async () => {
    let clock = 100_000
    let fetchCount = 0
    let scheduledDelay: number | null = null
    let scheduledFn: (() => void) | null = null
    const events: SchedulerUpdateEvent[] = []

    const scheduler = new MonitorScheduler(
      { ...DEFAULT_SETTINGS, pollIntervalSec: 20 },
      {
        now: () => clock,
        setTimer: (fn, ms) => {
          scheduledFn = fn
          scheduledDelay = ms
          return 1
        },
        clearTimer: () => {
          scheduledFn = null
        },
        fetchStatus: async (_gw, _sig, nowMs) => {
          fetchCount += 1
          return { ok: true, snapshot: makeSnapshot(nowMs) }
        },
        probeInternet: async () => ({
          reachable: true,
          latencyMs: 35,
          statusCode: 204,
          errorCode: null,
          error: null,
          aborted: false
        }),
        onUpdate: (e) => events.push(e)
      }
    )

    scheduler.start()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(fetchCount, 1)
    assert.equal(scheduledDelay, 20_000)

    // 5s later: manual refresh must be throttled by unified 10s floor
    clock += 5_000
    const r1 = await scheduler.triggerManualRefresh()
    assert.equal(r1.throttled, true)
    assert.equal(r1.retryAfterSec, 5)
    assert.equal(fetchCount, 1)

    // 11s after first request: manual refresh succeeds
    clock += 6_000
    const r2 = await scheduler.triggerManualRefresh()
    assert.equal(r2.throttled, false)
    assert.equal(fetchCount, 2)
    assert.ok(scheduledFn !== null)
    scheduler.stop()
  })

  it('aborts in-flight request on pause and never reschedules from stale callback', async () => {
    let clock = 100_000
    let aborted = false
    let timerScheduledAfterPause = false
    const deferred: { resolve: (() => void) | null } = { resolve: null }

    const scheduler = new MonitorScheduler(DEFAULT_SETTINGS, {
      now: () => clock,
      setTimer: () => {
        timerScheduledAfterPause = true
        return 1
      },
      clearTimer: () => {},
      fetchStatus: async (_gw, signal) => {
        signal.addEventListener('abort', () => {
          aborted = true
        })
        await new Promise<void>((resolve) => {
          deferred.resolve = resolve
        })
        return { ok: false, reason: 'aborted', message: 'aborted' }
      },
      probeInternet: async () => ({
        reachable: true,
        latencyMs: 20,
        statusCode: 204,
        errorCode: null,
        error: null,
        aborted: false
      }),
      onUpdate: () => {}
    })

    scheduler.start()
    scheduler.pause()
    assert.equal(aborted, true)
    deferred.resolve?.()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(timerScheduledAfterPause, false)
    assert.equal(scheduler.getState().mode, 'paused')
  })

  it('backs off to 60..120s after 2 failures and recovers on valid sample', async () => {
    let clock = 100_000
    let fail = true
    let lastDelay = 0
    const timer: { tick: (() => void) | null } = { tick: null }

    const scheduler = new MonitorScheduler(
      { ...DEFAULT_SETTINGS, pollIntervalSec: 20, offlineBackoffSec: 150 },
      {
        now: () => clock,
        setTimer: (fn, ms) => {
          timer.tick = fn
          lastDelay = ms
          return 1
        },
        clearTimer: () => {},
        fetchStatus: async (_gw, _sig, nowMs) =>
          fail
            ? { ok: false, reason: 'timeout', message: 'timeout' }
            : { ok: true, snapshot: makeSnapshot(nowMs) },
        probeInternet: async () => ({
          reachable: true,
          latencyMs: 20,
          statusCode: 204,
          errorCode: null,
          error: null,
          aborted: false
        }),
        onUpdate: () => {}
      }
    )

    scheduler.start()
    await new Promise((r) => setTimeout(r, 0))
    // 1st failure: still online interval
    assert.equal(scheduler.getState().mode, 'online')
    assert.equal(lastDelay, 20_000)

    // 2nd failure: enters offline mode with clamped 120s backoff
    clock += 20_000
    timer.tick?.()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(scheduler.getState().mode, 'offline')
    assert.equal(lastDelay, 120_000)

    // Recovery
    fail = false
    clock += 120_000
    timer.tick?.()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(scheduler.getState().mode, 'online')
    assert.equal(lastDelay, 20_000)
    scheduler.stop()
  })

  it('evicts history by 30-minute window and 180-point cap', async () => {
    let clock = 1_000_000
    const timer: { tick: (() => void) | null } = { tick: null }

    const scheduler = new MonitorScheduler(
      { ...DEFAULT_SETTINGS, pollIntervalSec: 10 },
      {
        now: () => clock,
        setTimer: (fn) => {
          timer.tick = fn
          return 1
        },
        clearTimer: () => {},
        fetchStatus: async (_gw, _sig, nowMs) => ({ ok: true, snapshot: makeSnapshot(nowMs) }),
        probeInternet: async () => ({
          reachable: true,
          latencyMs: 20,
          statusCode: 204,
          errorCode: null,
          error: null,
          aborted: false
        }),
        onUpdate: () => {}
      }
    )

    scheduler.start()
    await new Promise((r) => setTimeout(r, 0))
    for (let i = 0; i < 200; i++) {
      clock += 10_000
      timer.tick?.()
      await new Promise((r) => setTimeout(r, 0))
    }
    const hist = scheduler.getState().history
    assert.ok(hist.length <= HISTORY_MAX_POINTS)
    assert.ok(hist[hist.length - 1].ts - hist[0].ts <= 30 * 60 * 1000)

    // P2-03: advancing clock >30min while paused prunes stale history on read
    scheduler.pause()
    clock += 31 * 60 * 1000
    assert.equal(scheduler.getState().history.length, 0)
    scheduler.stop()
  })

  it('P2-01: keeps lastSuccessAt distinct from lastAttemptAt when subsequent polls fail', async () => {
    let clock = 500_000
    let fail = false
    const timer: { tick: (() => void) | null } = { tick: null }

    const scheduler = new MonitorScheduler(DEFAULT_SETTINGS, {
      now: () => clock,
      setTimer: (fn) => {
        timer.tick = fn
        return 1
      },
      clearTimer: () => {},
      fetchStatus: async (_gw, _sig, nowMs) =>
        fail
          ? { ok: false, reason: 'timeout', message: 'timeout' }
          : { ok: true, snapshot: makeSnapshot(nowMs) },
      probeInternet: async () => ({
        reachable: true,
        latencyMs: 20,
        statusCode: 204,
        errorCode: null,
        error: null,
        aborted: false
      }),
      onUpdate: () => {}
    })

    scheduler.start()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(scheduler.getState().lastSuccessAt, 500_000)
    assert.equal(scheduler.getState().lastAttemptAt, 500_000)

    fail = true
    clock += 20_000
    timer.tick?.()
    await new Promise((r) => setTimeout(r, 0))
    clock += 20_000
    timer.tick?.()
    await new Promise((r) => setTimeout(r, 0))

    const state = scheduler.getState()
    assert.equal(state.mode, 'offline')
    assert.equal(state.lastSuccessAt, 500_000)
    assert.equal(state.lastAttemptAt, 540_000)
    assert.equal(state.lastErrorCode, 'timeout')
    scheduler.stop()
  })

  it('clears history buffer when switching between MU3353 and V50 devices', async () => {
    let clock = 700_000
    let activeModel: 'MU3353' | 'V50' = 'MU3353'
    const timer: { tick: (() => void) | null } = { tick: null }

    const scheduler = new MonitorScheduler(
      { ...DEFAULT_SETTINGS, pollIntervalSec: 10 },
      {
        now: () => clock,
        setTimer: (fn) => {
          timer.tick = fn
          return 1
        },
        clearTimer: () => {},
        fetchStatus: async (_gw, _sig, nowMs) => ({
          ok: true,
          snapshot: {
            ...makeSnapshot(nowMs),
            modelName: activeModel,
            rsrpDbm: activeModel === 'MU3353' ? -91 : -76,
            networkGen: activeModel === 'MU3353' ? '5G SA' : '5G',
            signalBar: activeModel === 'MU3353' ? 4 : null
          }
        }),
        probeInternet: async () => ({
          reachable: true,
          latencyMs: 20,
          statusCode: 204,
          errorCode: null,
          error: null,
          aborted: false
        }),
        onUpdate: () => {}
      }
    )

    scheduler.start()
    await new Promise((r) => setTimeout(r, 0))
    clock += 10_000
    timer.tick?.()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(scheduler.getState().history.length, 2)
    assert.equal(scheduler.getState().snapshot?.modelName, 'MU3353')

    // Switch to V50 -> old MU3353 history cleared, only new V50 sample kept
    activeModel = 'V50'
    clock += 10_000
    timer.tick?.()
    await new Promise((r) => setTimeout(r, 0))
    const v50State = scheduler.getState()
    assert.equal(v50State.snapshot?.modelName, 'V50')
    assert.equal(v50State.history.length, 1)
    assert.equal(v50State.history[0].rsrpDbm, -76)

    // Switch back to MU3353 -> V50 history cleared
    activeModel = 'MU3353'
    clock += 10_000
    timer.tick?.()
    await new Promise((r) => setTimeout(r, 0))
    const backState = scheduler.getState()
    assert.equal(backState.snapshot?.modelName, 'MU3353')
    assert.equal(backState.history.length, 1)
    assert.equal(backState.history[0].rsrpDbm, -91)
    scheduler.stop()
  })
})
