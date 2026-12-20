import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatProviderName,
  formatRoamName,
  formatSafeErrorCategory,
  getUiStrings,
  resolveLocale
} from '../src/shared/i18n.ts'
import { DEFAULT_SETTINGS, type DeviceSnapshot } from '../src/shared/types.ts'
import { AlertEngine } from '../src/worker/alert-engine.ts'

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
    assert.equal(formatSafeErrorCategory('timeout', 'zh-CN'), '请求超时')
    assert.equal(formatSafeErrorCategory('timeout', 'en'), 'Timeout')
    assert.equal(getUiStrings('zh-CN').btnRefresh, '刷新')
    assert.equal(getUiStrings('en').btnRefresh, 'Refresh')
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
})
