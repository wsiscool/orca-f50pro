import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  evaluateSignalPresentation,
  formatDeviceFullLabel,
  formatDeviceName,
  formatDeviceShortTag,
  formatProviderName,
  formatRoamName,
  formatSafeErrorCategory,
  formatShortNetworkGen,
  getUiStrings,
  resolveLocale
} from '../src/shared/i18n.ts'
import { DEFAULT_SETTINGS, type DeviceSnapshot, type MonitorStatePayload } from '../src/shared/types.ts'
import { AlertEngine } from '../src/worker/alert-engine.ts'
import { buildStatusBarPayload } from '../src/worker/index.ts'

function makeSnap(ts: number, overrides: Partial<DeviceSnapshot> = {}): DeviceSnapshot {
  return {
    ts,
    modelName: 'MU3353',
    firmwareVersion: 'BD_CNMU3353V1.0.0B12',
    providerRaw: 'UNICOM',
    providerLabel: '联通',
    networkTypeRaw: 'SA',
    networkGen: '5G SA',
    signalBar: 1,
    rsrpDbm: -112,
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

describe('i18n helpers', () => {
  it('resolves explicit and auto locales properly', () => {
    assert.equal(resolveLocale('zh-CN', 'en-US'), 'zh-CN')
    assert.equal(resolveLocale('en', 'zh-CN'), 'en')
    assert.equal(resolveLocale('auto', 'zh-Hans-CN'), 'zh-CN')
    assert.equal(resolveLocale('auto', 'en-US'), 'en')
    assert.equal(resolveLocale('auto', 'ja-JP'), 'en')
  })

  it('localizes provider, roam, error category, and UI strings', () => {
    assert.equal(formatProviderName('UNICOM', 'zh-CN'), '联通')
    assert.equal(formatProviderName('UNICOM', 'en'), 'Unicom')
    assert.equal(formatProviderName('TELECOM', 'en'), 'Telecom')
    assert.equal(formatRoamName('Home', 'zh-CN'), '本地')
    assert.equal(formatRoamName('Home', 'en'), 'Home')
    assert.equal(formatRoamName('', 'zh-CN'), '')
    assert.equal(formatRoamName('   ', 'en'), '')
    assert.equal(formatSafeErrorCategory('timeout', 'zh-CN'), '请求超时')
    assert.equal(formatSafeErrorCategory('timeout', 'en'), 'Timeout')
    assert.equal(getUiStrings('zh-CN').btnRefresh, '刷新')
    assert.equal(getUiStrings('en').btnRefresh, 'Refresh')
  })

  it('formats device names, short tags, and 5G short generation consistently', () => {
    assert.equal(formatDeviceName('MU3353'), 'F50 Pro')
    assert.equal(formatDeviceName('v50'), 'V50')
    assert.equal(formatDeviceName(' V50 '), 'V50')
    assert.equal(formatDeviceName(null), 'F50 Pro / V50')

    assert.equal(formatDeviceShortTag('MU3353'), 'F50')
    assert.equal(formatDeviceShortTag('V50'), 'V50')
    assert.equal(formatDeviceShortTag(undefined), 'F50')

    assert.equal(formatDeviceFullLabel('MU3353', 'B12', 'zh-CN'), '中兴 F50 Pro (MU3353) B12')
    assert.equal(formatDeviceFullLabel('V50', 'V50_V1.0.0B27', 'zh-CN'), '中兴 V50 V50_V1.0.0B27')
    assert.equal(formatDeviceFullLabel('V50', 'V50_V1.0.0B27', 'en'), 'ZTE V50 V50_V1.0.0B27')

    assert.equal(formatShortNetworkGen(makeSnap(1000, { networkGen: '5G', networkTypeRaw: '5G' }), 'zh-CN'), '5G')
    assert.equal(formatShortNetworkGen(makeSnap(1000, { networkGen: '5G SA' }), 'en'), '5G')
    assert.equal(formatShortNetworkGen(makeSnap(1000, { networkGen: '4G' }), 'zh-CN'), '4G')
  })

  it('evaluates unified signal presentation across RSRP thresholds and edge cases', () => {
    const ui = getUiStrings('zh-CN')

    // Estimated bars from RSRP when signalBar is null (V50)
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -85, signalBar: null }, ui), {
      label: '极佳',
      level: 'ok',
      displayBars: 5,
      isEstimatedBars: true
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -86, signalBar: null }, ui), {
      label: '良好',
      level: 'ok',
      displayBars: 4,
      isEstimatedBars: true
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -95, signalBar: null }, ui), {
      label: '良好',
      level: 'ok',
      displayBars: 4,
      isEstimatedBars: true
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -96, signalBar: null }, ui), {
      label: '一般',
      level: 'warn',
      displayBars: 3,
      isEstimatedBars: true
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -104, signalBar: null }, ui), {
      label: '一般',
      level: 'warn',
      displayBars: 3,
      isEstimatedBars: true
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -105, signalBar: null }, ui), {
      label: '极弱',
      level: 'err',
      displayBars: 2,
      isEstimatedBars: true
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -112, signalBar: null }, ui), {
      label: '极弱',
      level: 'err',
      displayBars: 2,
      isEstimatedBars: true
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -113, signalBar: null }, ui), {
      label: '极弱',
      level: 'err',
      displayBars: 1,
      isEstimatedBars: true
    })

    // Explicit signalBar === 0 must be preserved without estimation
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: -80, signalBar: 0 }, ui), {
      label: '极佳',
      level: 'ok',
      displayBars: 0,
      isEstimatedBars: false
    })

    // rsrpDbm === null with explicit signalBar falls back to bar grading
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: null, signalBar: 4 }, ui), {
      label: '良好',
      level: 'ok',
      displayBars: 4,
      isEstimatedBars: false
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: null, signalBar: 2 }, ui), {
      label: '一般',
      level: 'warn',
      displayBars: 2,
      isEstimatedBars: false
    })
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: null, signalBar: 0 }, ui), {
      label: '极弱',
      level: 'err',
      displayBars: 0,
      isEstimatedBars: false
    })

    // Both null -> unknown
    assert.deepEqual(evaluateSignalPresentation({ rsrpDbm: null, signalBar: null }, ui), {
      label: '未知',
      level: 'warn',
      displayBars: 0,
      isEstimatedBars: false
    })
  })

  it('localizes active alerts on language switch without advancing debounce', () => {
    const engine = new AlertEngine()
    const settings = { ...DEFAULT_SETTINGS, debounceCount: 2, minRsrpDbm: -105 }

    const s1 = makeSnap(1000)
    assert.equal(engine.evaluate(s1, settings, 1000, 'zh-CN').activeAlerts.length, 0)

    // Switching language while pending must NOT trigger early
    assert.equal(engine.recomputeForSettings(s1, { ...settings, language: 'en' }, 'en').activeAlerts.length, 0)

    // 2nd real sample triggers in English
    const s2 = makeSnap(20_000)
    const r2 = engine.evaluate(s2, { ...settings, language: 'en' }, 20_000, 'en')
    assert.equal(r2.primaryAlert?.title, 'Weak Cellular Signal')
    assert.equal(r2.primaryAlert?.shortLabel, '⚠ F50 Weak')

    // Switching back to Chinese updates active alert text immediately
    const rZh = engine.recomputeForSettings(s2, { ...settings, language: 'zh-CN' }, 'zh-CN')
    assert.equal(rZh.primaryAlert?.title, '蜂窝信号极弱')
    assert.equal(rZh.primaryAlert?.shortLabel, '⚠ F50 弱信号')
  })

  it('keeps V50 device naming consistent across online, paused, offline, and resumed status bar payloads', () => {
    const v50Snap = makeSnap(1000, {
      modelName: 'V50',
      firmwareVersion: 'V50_V1.0.0B27',
      providerRaw: 'CMCC',
      providerLabel: '移动',
      networkTypeRaw: '5G',
      networkGen: '5G',
      rsrpDbm: -76,
      signalBar: null,
      roamStatus: ''
    })
    const baseState: MonitorStatePayload = {
      locale: 'zh-CN',
      mode: 'online',
      healthTone: 'success',
      snapshot: v50Snap,
      history: [],
      activeAlerts: [],
      primaryAlert: null,
      settings: { ...DEFAULT_SETTINGS },
      lastSuccessAt: 1000,
      lastAttemptAt: 1000,
      nextPollInSec: 20,
      lastErrorCode: null,
      lastError: null,
      throttledMessage: null
    }

    const online = buildStatusBarPayload(baseState)
    assert.equal(online.text, '移动 5G · -76dBm')
    assert.match(online.tooltip, /中兴 V50 V50_V1\.0\.0B27/)
    assert.ok(!online.tooltip.includes('/ --'))
    assert.ok(!online.tooltip.includes('本地'))

    const paused = buildStatusBarPayload({ ...baseState, mode: 'paused' })
    assert.equal(paused.text, 'V50 已暂停')
    assert.match(paused.tooltip, /中兴 V50 监控已暂停/)

    const offline = buildStatusBarPayload({ ...baseState, mode: 'offline', lastErrorCode: 'timeout' })
    assert.equal(offline.text, 'V50 离线')
    assert.match(offline.tooltip, /中兴 V50 未连接/)

    const resumed = buildStatusBarPayload({ ...baseState, mode: 'online' })
    assert.equal(resumed.text, '移动 5G · -76dBm')
    assert.match(resumed.tooltip, /中兴 V50/)
  })
})
