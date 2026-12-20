import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_SETTINGS, type DeviceSnapshot } from '../src/shared/types.ts'
import { AlertEngine } from '../src/worker/alert-engine.ts'

function snap(ts: number, overrides: Partial<DeviceSnapshot> = {}): DeviceSnapshot {
  return {
    ts,
    modelName: 'MU3353',
    firmwareVersion: 'BD_CNMU3353V1.0.0B12',
    providerRaw: 'UNICOM',
    providerLabel: '联通',
    networkTypeRaw: 'SA',
    networkGen: '5G SA',
    signalBar: 5,
    rsrpDbm: -90,
    pppStatusRaw: 'ipv4_ipv6_connected',
    pppStatus: 'connected',
    roamStatus: 'Home',
    wifiOn: true,
    batteryCharging: '2',
    batteryPers: '4',
    internetReachable: true,
    probeLatencyMs: 30,
    probeErrorCode: null,
    probeError: null,
    ...overrides
  }
}

describe('AlertEngine', () => {
  it('breaks inactive streak on invalid reading and preserves active alert until valid recovery', () => {
    const engine = new AlertEngine()
    const s = { ...DEFAULT_SETTINGS, debounceCount: 3, minRsrpDbm: -105, minSignalBar: 1 }

    // 2 weak -> 1 invalid -> 1 weak: MUST NOT trigger
    assert.equal(engine.evaluate(snap(1000, { rsrpDbm: -110, signalBar: 1 }), s).activeAlerts.length, 0)
    assert.equal(engine.evaluate(snap(2000, { rsrpDbm: -112, signalBar: 1 }), s).activeAlerts.length, 0)
    assert.equal(engine.evaluate(snap(3000, { rsrpDbm: null, signalBar: null }), s).activeAlerts.length, 0)
    assert.equal(engine.evaluate(snap(4000, { rsrpDbm: -115, signalBar: 1 }), s).activeAlerts.length, 0)

    // 2 more weak -> triggers on 3rd consecutive
    engine.evaluate(snap(5000, { rsrpDbm: -115, signalBar: 1 }), s)
    const triggered = engine.evaluate(snap(6000, { rsrpDbm: -115, signalBar: 1 }), s)
    assert.equal(triggered.primaryAlert?.kind, 'weak-signal')
    assert.equal(triggered.newlyTriggeredToNotify.length, 1)

    // Invalid reading while active keeps alert active
    const duringInvalid = engine.evaluate(snap(7000, { rsrpDbm: null, signalBar: null }), s)
    assert.equal(duringInvalid.primaryAlert?.kind, 'weak-signal')

    // Valid normal reading clears alert
    const recovered = engine.evaluate(snap(8000, { rsrpDbm: -88, signalBar: 4 }), s)
    assert.equal(recovered.activeAlerts.length, 0)
    assert.equal(recovered.healthTone, 'success')
  })

  it('orders multi-alerts by priority and recalculates on partial recovery', () => {
    const engine = new AlertEngine()
    const s = { ...DEFAULT_SETTINGS, debounceCount: 2, minRsrpDbm: -105 }

    engine.evaluate(snap(1000, { pppStatus: 'disconnected', rsrpDbm: -112, internetReachable: null }), s)
    const both = engine.evaluate(
      snap(2000, { pppStatus: 'disconnected', rsrpDbm: -115, internetReachable: null }),
      s
    )
    assert.deepEqual(
      both.activeAlerts.map((a) => a.kind),
      ['cellular-disconnected', 'weak-signal']
    )
    assert.equal(both.primaryAlert?.kind, 'cellular-disconnected')
    assert.equal(both.healthTone, 'danger')

    // Partial recovery: cellular reconnects, weak-signal remains
    const partial = engine.evaluate(
      snap(3000, { pppStatus: 'connected', rsrpDbm: -112, internetReachable: true }),
      s
    )
    assert.deepEqual(
      partial.activeAlerts.map((a) => a.kind),
      ['weak-signal']
    )
    assert.equal(partial.primaryAlert?.kind, 'weak-signal')
    assert.equal(partial.healthTone, 'warning')
  })

  it('respects silent 4G fallback default and notifies only when enabled', () => {
    const engine = new AlertEngine()
    const silentSettings = { ...DEFAULT_SETTINGS, notifyFallbackTo4G: false }

    engine.evaluate(snap(1000, { networkGen: '5G SA' }), silentSettings)
    engine.evaluate(snap(2000, { networkGen: '4G' }), silentSettings)
    const silentRes = engine.evaluate(snap(3000, { networkGen: '4G' }), silentSettings)
    assert.equal(silentRes.activeAlerts.length, 0)
    assert.equal(silentRes.healthTone, 'success')

    const enabledSettings = { ...DEFAULT_SETTINGS, notifyFallbackTo4G: true }
    engine.evaluate(snap(4000, { networkGen: '4G' }), enabledSettings)
    const enabledRes = engine.evaluate(snap(5000, { networkGen: '4G' }), enabledSettings)
    assert.equal(enabledRes.primaryAlert?.kind, 'fallback-4g')
    assert.equal(enabledRes.newlyTriggeredToNotify.length, 1)
  })

  it('enforces cooldown and ignores unknown/connecting pppStatus', () => {
    const engine = new AlertEngine()
    const s = { ...DEFAULT_SETTINGS, debounceCount: 2, cooldownMin: 10 }

    // unknown/connecting never triggers cellular-disconnected or false-online
    for (let i = 1; i <= 4; i++) {
      const r = engine.evaluate(
        snap(i * 1000, { pppStatus: i % 2 === 0 ? 'unknown' : 'connecting', internetReachable: false }),
        s
      )
      assert.equal(r.activeAlerts.length, 0)
    }

    // Trigger false-online
    engine.evaluate(snap(10_000, { pppStatus: 'connected', internetReachable: false }), s)
    const first = engine.evaluate(snap(20_000, { pppStatus: 'connected', internetReachable: false }), s)
    assert.equal(first.primaryAlert?.kind, 'false-online')
    assert.equal(first.newlyTriggeredToNotify.length, 1)

    // Within cooldown: no duplicate notification
    const withinCooldown = engine.evaluate(
      snap(120_000, { pppStatus: 'connected', internetReachable: false }),
      s
    )
    assert.equal(withinCooldown.primaryAlert?.kind, 'false-online')
    assert.equal(withinCooldown.newlyTriggeredToNotify.length, 0)

    // After 10min cooldown: notifies again
    const afterCooldown = engine.evaluate(
      snap(20_000 + 10 * 60_000, { pppStatus: 'connected', internetReachable: false }),
      s
    )
    assert.equal(afterCooldown.newlyTriggeredToNotify.length, 1)
  })

  it('P1-02: recomputeForSettings does not advance debounce count or consume cooldown', () => {
    const engine = new AlertEngine()
    const s = { ...DEFAULT_SETTINGS, minRsrpDbm: -105, debounceCount: 2 }

    // 1st weak-signal sample: pending confirmation
    const s1 = snap(1000, { rsrpDbm: -110, signalBar: 2 })
    const r1 = engine.evaluate(s1, s)
    assert.equal(r1.activeAlerts.length, 0)

    // User changes pollIntervalSec -> must NOT trigger alert early or consume cooldown
    const recomputed = engine.recomputeForSettings(s1, { ...s, pollIntervalSec: 15 })
    assert.equal(recomputed.activeAlerts.length, 0)

    // 2nd real weak-signal sample -> triggers alert AND emits notification
    const s2 = snap(20_000, { rsrpDbm: -110, signalBar: 2 })
    const r2 = engine.evaluate(s2, { ...s, pollIntervalSec: 15 })
    assert.equal(r2.primaryAlert?.kind, 'weak-signal')
    assert.equal(r2.newlyTriggeredToNotify.length, 1)

    // Lowering minRsrpDbm below current RSRP clears active alert without waiting for next poll
    const cleared = engine.recomputeForSettings(s2, { ...s, minRsrpDbm: -120 })
    assert.equal(cleared.activeAlerts.length, 0)
    assert.equal(cleared.healthTone, 'success')
  })

  it('P2-02: changing alert thresholds resets pending inactive debounce counts for weak-signal', () => {
    const engine = new AlertEngine()
    const base = { ...DEFAULT_SETTINGS, minRsrpDbm: -105, minSignalBar: 1, debounceCount: 2 }

    // 1st sample: -106 dBm (<= -105), pending (count=1)
    const s1 = snap(1000, { rsrpDbm: -106, signalBar: 2 })
    assert.equal(engine.evaluate(s1, base).activeAlerts.length, 0)

    // Tighten minRsrpDbm to -110 -> pending count must reset to 0
    const nextSettings = { ...base, minRsrpDbm: -110 }
    engine.recomputeForSettings(s1, nextSettings)

    // Next sample: -112 dBm -> should be count=1 under new threshold (NOT trigger yet!)
    const s2 = snap(20_000, { rsrpDbm: -112, signalBar: 2 })
    const r2 = engine.evaluate(s2, nextSettings)
    assert.equal(r2.activeAlerts.length, 0)

    // 2nd consecutive sample under new threshold -> now triggers
    const s3 = snap(40_000, { rsrpDbm: -112, signalBar: 2 })
    const r3 = engine.evaluate(s3, nextSettings)
    assert.equal(r3.primaryAlert?.kind, 'weak-signal')
    assert.equal(r3.newlyTriggeredToNotify.length, 1)
  })

  it('resets alert state and 5G history when switching from F50 Pro to V50 and back', () => {
    const engine = new AlertEngine()
    const s = { ...DEFAULT_SETTINGS, debounceCount: 3, minRsrpDbm: -105, notifyFallbackTo4G: true }

    // 2 weak 5G SA samples on F50 Pro (MU3353)
    engine.evaluate(snap(1000, { modelName: 'MU3353', networkGen: '5G SA', rsrpDbm: -112, signalBar: 1 }), s)
    engine.evaluate(snap(2000, { modelName: 'MU3353', networkGen: '5G SA', rsrpDbm: -112, signalBar: 1 }), s)

    // Switch to V50 on 4G weak signal -> must NOT inherit weak-signal count or 5G fallback history
    const v1 = engine.evaluate(
      snap(3000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -112, signalBar: null }),
      s
    )
    assert.equal(v1.activeAlerts.length, 0)
    const v2 = engine.evaluate(
      snap(4000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -112, signalBar: null }),
      s
    )
    assert.equal(v2.activeAlerts.length, 0)

    // 3rd consecutive V50 weak sample -> triggers weak-signal with V50 tag, still no 4G fallback
    const v3 = engine.evaluate(
      snap(5000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -112, signalBar: null }),
      s
    )
    assert.deepEqual(
      v3.activeAlerts.map((a) => a.kind),
      ['weak-signal']
    )
    assert.equal(v3.primaryAlert?.shortLabel, '⚠ V50 弱信号')
    assert.ok(!v3.primaryAlert?.detail.includes('/ --'))

    // Switch back from V50 (with active weak-signal) to F50 Pro -> resets active alert and streak
    const f1 = engine.evaluate(
      snap(6000, { modelName: 'MU3353', networkGen: '4G', rsrpDbm: -112, signalBar: 1 }),
      s
    )
    assert.equal(f1.activeAlerts.length, 0)
  })

  it('handles V50 weak-signal recovery, false-online, and cellular-disconnected alerts', () => {
    const engine = new AlertEngine()
    const s = { ...DEFAULT_SETTINGS, debounceCount: 2, minRsrpDbm: -105 }

    // V50 weak-signal without signalBar triggers and recovers purely on rsrpDbm
    engine.evaluate(snap(1000, { modelName: 'V50', networkGen: '5G', rsrpDbm: -110, signalBar: null }), s)
    const weak = engine.evaluate(
      snap(2000, { modelName: 'V50', networkGen: '5G', rsrpDbm: -108, signalBar: null }),
      s
    )
    assert.equal(weak.primaryAlert?.kind, 'weak-signal')
    assert.equal(weak.primaryAlert?.shortLabel, '⚠ V50 弱信号')

    const recovered = engine.evaluate(
      snap(3000, { modelName: 'V50', networkGen: '5G', rsrpDbm: -76, signalBar: null }),
      s
    )
    assert.equal(recovered.activeAlerts.length, 0)

    // V50 false-online
    engine.evaluate(
      snap(4000, { modelName: 'V50', networkGen: '5G', rsrpDbm: -76, signalBar: null, internetReachable: false }),
      s
    )
    const stall = engine.evaluate(
      snap(5000, { modelName: 'V50', networkGen: '5G', rsrpDbm: -76, signalBar: null, internetReachable: false }),
      s
    )
    assert.equal(stall.primaryAlert?.kind, 'false-online')
    assert.equal(stall.primaryAlert?.shortLabel, '⚠ V50 假在线')
    assert.match(stall.primaryAlert?.detail ?? '', /V50/)

    // V50 cellular-disconnected
    engine.evaluate(
      snap(6000, {
        modelName: 'V50',
        networkGen: '5G',
        rsrpDbm: -76,
        signalBar: null,
        pppStatus: 'disconnected',
        internetReachable: null
      }),
      s
    )
    const disconn = engine.evaluate(
      snap(7000, {
        modelName: 'V50',
        networkGen: '5G',
        rsrpDbm: -76,
        signalBar: null,
        pppStatus: 'disconnected',
        internetReachable: null
      }),
      s
    )
    assert.equal(disconn.primaryAlert?.kind, 'cellular-disconnected')
    assert.equal(disconn.primaryAlert?.shortLabel, '⚠ V50 断网')
  })

  it('notifies 5G -> 4G fallback once per 5G session even across cooldown and setting toggle', () => {
    const engine = new AlertEngine()
    const enabled = { ...DEFAULT_SETTINGS, notifyFallbackTo4G: true, cooldownMin: 10 }
    const disabled = { ...DEFAULT_SETTINGS, notifyFallbackTo4G: false, cooldownMin: 10 }

    // V50 starts on generic 5G, then falls back to 4G
    engine.evaluate(snap(0, { modelName: 'V50', networkGen: '5G', rsrpDbm: -76, signalBar: null }), enabled)
    engine.evaluate(snap(20_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }), enabled)
    const first = engine.evaluate(
      snap(40_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }),
      enabled
    )
    assert.equal(first.primaryAlert?.kind, 'fallback-4g')
    assert.equal(first.newlyTriggeredToNotify.length, 1)

    // Still on 4G past 10-minute cooldown -> MUST NOT notify again
    const pastCooldown = engine.evaluate(
      snap(40_000 + 11 * 60_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }),
      enabled
    )
    assert.equal(pastCooldown.primaryAlert?.kind, 'fallback-4g')
    assert.equal(pastCooldown.newlyTriggeredToNotify.length, 0)

    // Toggling notifyFallbackTo4G off and back on while still on 4G -> MUST NOT notify again
    engine.evaluate(
      snap(40_000 + 12 * 60_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }),
      disabled
    )
    engine.evaluate(
      snap(40_000 + 13 * 60_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }),
      enabled
    )
    const afterToggle = engine.evaluate(
      snap(40_000 + 14 * 60_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }),
      enabled
    )
    assert.equal(afterToggle.primaryAlert?.kind, 'fallback-4g')
    assert.equal(afterToggle.newlyTriggeredToNotify.length, 0)

    // Recover to 5G, then fall back to 4G again -> allows next notification
    engine.evaluate(
      snap(40_000 + 15 * 60_000, { modelName: 'V50', networkGen: '5G', rsrpDbm: -76, signalBar: null }),
      enabled
    )
    engine.evaluate(
      snap(40_000 + 16 * 60_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }),
      enabled
    )
    const secondFallback = engine.evaluate(
      snap(40_000 + 17 * 60_000, { modelName: 'V50', networkGen: '4G', rsrpDbm: -90, signalBar: null }),
      enabled
    )
    assert.equal(secondFallback.primaryAlert?.kind, 'fallback-4g')
    assert.equal(secondFallback.newlyTriggeredToNotify.length, 1)
  })
})
