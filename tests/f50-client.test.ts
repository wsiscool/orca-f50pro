import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import {
  fetchF50Status,
  normalizeNetworkGeneration,
  normalizePppStatus,
  normalizeProvider,
  parseF50Response
} from '../src/worker/f50-client.ts'

async function withServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('f50-client normalization', () => {
  it('accurately distinguishes connected vs disconnected vs connecting vs unknown', () => {
    assert.equal(normalizePppStatus('ipv4_ipv6_connected'), 'connected')
    assert.equal(normalizePppStatus('ipv4_connected'), 'connected')
    assert.equal(normalizePppStatus('ppp_connected'), 'connected')
    assert.equal(normalizePppStatus('disconnected'), 'disconnected')
    assert.equal(normalizePppStatus('ppp_disconnected'), 'disconnected')
    assert.equal(normalizePppStatus('ipv4_disconnected'), 'disconnected')
    assert.equal(normalizePppStatus('ppp_connecting'), 'connecting')
    assert.equal(normalizePppStatus(''), 'unknown')
    assert.equal(normalizePppStatus('weird_state'), 'unknown')
  })

  it('normalizes providers and network generations', () => {
    assert.equal(normalizeProvider('UNICOM'), '联通')
    assert.equal(normalizeProvider('CHN-CT'), '电信')
    assert.equal(normalizeNetworkGeneration('5G'), '5G')
    assert.equal(normalizeNetworkGeneration('NR5G'), '5G')
    assert.equal(normalizeNetworkGeneration('SA'), '5G SA')
    assert.equal(normalizeNetworkGeneration('ENDC'), '5G NSA')
    assert.equal(normalizeNetworkGeneration('LTE'), '4G')
    assert.equal(normalizeNetworkGeneration('NO_SERVICE'), 'NO_SERVICE')
  })

  it('rejects unsupported devices and sanitizes out-of-range numbers to null', () => {
    const nonTarget = parseF50Response({ model_name: 'MU5120', signalbar: '4' }, 1000)
    assert.equal(nonTarget.ok, false)
    if (!nonTarget.ok) {
      assert.equal(nonTarget.reason, 'non-target')
      assert.match(nonTarget.message, /MU3353/)
      assert.match(nonTarget.message, /V50/)
    }

    const valid = parseF50Response(
      {
        model_name: ' MU3353 ',
        wa_inner_version: 'BD_CNMU3353V1.0.0B12',
        network_provider: 'UNICOM',
        network_type: 'SA',
        signalbar: '9',
        Z5g_rsrp: '-999',
        lte_rsrp: '',
        battery_temp: '250',
        ppp_status: 'ipv4_ipv6_connected'
      },
      2000
    )
    assert.equal(valid.ok, true)
    if (valid.ok) {
      assert.equal(valid.snapshot.modelName, 'MU3353')
      assert.equal(valid.snapshot.signalBar, null)
      assert.equal(valid.snapshot.rsrpDbm, null)
      assert.equal(valid.snapshot.pppStatus, 'connected')
    }
  })

  it('parses ZTE V50 unauthenticated response and normalizes model name casing/whitespace', () => {
    const v50 = parseF50Response(
      {
        wa_inner_version: 'V50_V1.0.0B27',
        ppp_status: 'ipv4_ipv6_connected',
        network_type: '5G',
        network_provider: 'CMCC',
        battery_charging: '1',
        model_name: ' v50 ',
        Z5g_rsrp: -76
      },
      3000
    )
    assert.equal(v50.ok, true)
    if (v50.ok) {
      assert.equal(v50.snapshot.modelName, 'V50')
      assert.equal(v50.snapshot.firmwareVersion, 'V50_V1.0.0B27')
      assert.equal(v50.snapshot.providerLabel, '移动')
      assert.equal(v50.snapshot.networkGen, '5G')
      assert.equal(v50.snapshot.rsrpDbm, -76)
      assert.equal(v50.snapshot.signalBar, null)
      assert.equal(v50.snapshot.roamStatus, '')
      assert.equal(v50.snapshot.wifiOn, null)
      assert.equal(v50.snapshot.pppStatus, 'connected')
    }
  })
})

describe('fetchF50Status HTTP behavior', () => {
  it('fetches 5G SA and 4G fallback snapshots with Referer header', async () => {
    let seenReferer = ''
    let mode: '5g' | '4g' = '5g'

    await withServer(
      (req, res) => {
        seenReferer = String(req.headers.referer ?? '')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (mode === '5g') {
          res.end(
            JSON.stringify({
              model_name: 'MU3353',
              wa_inner_version: 'BD_CNMU3353V1.0.0B12',
              network_provider: 'UNICOM',
              network_type: 'SA',
              signalbar: '5',
              Z5g_rsrp: '-91',
              lte_rsrp: '',
              battery_temp: '30',
              ppp_status: 'ipv4_ipv6_connected',
              simcard_roam: 'Home',
              wifi_onoff_state: '1'
            })
          )
        } else {
          res.end(
            JSON.stringify({
              model_name: 'MU3353',
              wa_inner_version: 'BD_CNMU3353V1.0.0B12',
              network_provider: 'TELECOM',
              network_type: 'LTE',
              signalbar: '3',
              Z5g_rsrp: '',
              lte_rsrp: '-102',
              battery_temp: '38',
              ppp_status: 'ppp_disconnected'
            })
          )
        }
      },
      async (baseUrl) => {
        const res5g = await fetchF50Status({ gateway: baseUrl, timeoutMs: 2000, nowMs: 1000 })
        assert.equal(res5g.ok, true)
        assert.equal(seenReferer, `${baseUrl}/index.html`)
        if (res5g.ok) {
          assert.equal(res5g.snapshot.providerLabel, '联通')
          assert.equal(res5g.snapshot.networkGen, '5G SA')
          assert.equal(res5g.snapshot.rsrpDbm, -91)
          assert.equal(res5g.snapshot.pppStatus, 'connected')
        }

        mode = '4g'
        const res4g = await fetchF50Status({ gateway: baseUrl, timeoutMs: 2000, nowMs: 2000 })
        assert.equal(res4g.ok, true)
        if (res4g.ok) {
          assert.equal(res4g.snapshot.providerLabel, '电信')
          assert.equal(res4g.snapshot.networkGen, '4G')
          assert.equal(res4g.snapshot.rsrpDbm, -102)
          assert.equal(res4g.snapshot.pppStatus, 'disconnected')
        }
      }
    )
  })

  it('hard-aborts a hanging response on timeout instead of stalling forever', async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        // Intentionally never end response
      },
      async (baseUrl) => {
        const start = Date.now()
        const result = await fetchF50Status({ gateway: baseUrl, timeoutMs: 150 })
        const elapsed = Date.now() - start
        assert.equal(result.ok, false)
        if (!result.ok) {
          assert.equal(result.reason, 'timeout')
        }
        assert.ok(elapsed < 1000, `Expected fast timeout abort, got ${elapsed}ms`)
      }
    )
  })
})
