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
    tempC: 32,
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
    const s = { ...DEFAULT_SETTINGS, debounceCount: 2, maxTempC: 45 }

    engine.evaluate(snap(1000, { pppStatus: 'disconnected', tempC: 47, internetReachable: null }), s)
    const both = engine.evaluate(
      snap(2000, { pppStatus: 'disconnected', tempC: 48, internetReachable: null }),
      s
    )
    assert.deepEqual(
      both.activeAlerts.map((a) => a.kind),
      ['cellular-disconnected', 'high-temp']
    )
    assert.equal(both.primaryAlert?.kind, 'cellular-disconnected')
    assert.equal(both.healthTone, 'danger')

    // Partial recovery: cellular reconnects, high-temp remains
    const partial = engine.evaluate(
      snap(3000, { pppStatus: 'connected', tempC: 46, internetReachable: true }),
      s
    )
    assert.deepEqual(
      partial.activeAlerts.map((a) => a.kind),
      ['high-temp']
    )
    assert.equal(partial.primaryAlert?.kind, 'high-temp')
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
    const s = { ...DEFAULT_SETTINGS, maxTempC: 45 }

    // 1st high-temp sample: pending confirmation
    const s1 = snap(1000, { tempC: 49 })
    const r1 = engine.evaluate(s1, s)
    assert.equal(r1.activeAlerts.length, 0)

    // User changes pollIntervalSec -> must NOT trigger alert early or consume cooldown
    const recomputed = engine.recomputeForSettings(s1, { ...s, pollIntervalSec: 15 })
    assert.equal(recomputed.activeAlerts.length, 0)

    // 2nd real high-temp sample -> triggers alert AND emits notification
    const s2 = snap(20_000, { tempC: 49 })
    const r2 = engine.evaluate(s2, { ...s, pollIntervalSec: 15 })
    assert.equal(r2.primaryAlert?.kind, 'high-temp')
    assert.equal(r2.newlyTriggeredToNotify.length, 1)

    // Raising maxTempC above current temp clears active alert without waiting for next poll
    const cleared = engine.recomputeForSettings(s2, { ...s, maxTempC: 55 })
    assert.equal(cleared.activeAlerts.length, 0)
    assert.equal(cleared.healthTone, 'success')
  })

  it('P2-02: changing alert thresholds resets pending inactive debounce counts for temp and weak-signal', () => {
    const engine = new AlertEngine()
    const base = { ...DEFAULT_SETTINGS, maxTempC: 45, minRsrpDbm: -105, minSignalBar: 1, debounceCount: 2 }

    // 1st sample: 46°C (>= 45) and -106 dBm (<= -105), both pending (count=1)
    const s1 = snap(1000, { tempC: 46, rsrpDbm: -106, signalBar: 2 })
    assert.equal(engine.evaluate(s1, base).activeAlerts.length, 0)

    // Raise maxTempC to 50 and tighten minRsrpDbm to -110 -> pending counts must reset to 0
    const nextSettings = { ...base, maxTempC: 50, minRsrpDbm: -110 }
    engine.recomputeForSettings(s1, nextSettings)

    // Next sample: 51°C and -112 dBm -> should be count=1 under new thresholds (NOT trigger yet!)
    const s2 = snap(20_000, { tempC: 51, rsrpDbm: -112, signalBar: 2 })
    const r2 = engine.evaluate(s2, nextSettings)
    assert.equal(r2.activeAlerts.length, 0)

    // 2nd consecutive sample under new thresholds -> now both trigger
    const s3 = snap(40_000, { tempC: 51, rsrpDbm: -112, signalBar: 2 })
    const r3 = engine.evaluate(s3, nextSettings)
    assert.deepEqual(
      r3.activeAlerts.map((a) => a.kind),
      ['high-temp', 'weak-signal']
    )
    assert.equal(r3.newlyTriggeredToNotify.length, 2)
  })
})
