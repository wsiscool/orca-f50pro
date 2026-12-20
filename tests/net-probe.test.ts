import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import { probeInternet204 } from '../src/worker/net-probe.ts'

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

describe('probeInternet204', () => {
  it('succeeds strictly on HTTP 204 and records latency', async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(204)
        res.end()
      },
      async (baseUrl) => {
        const res = await probeInternet204({ url: `${baseUrl}/generate_204`, timeoutMs: 2000 })
        assert.equal(res.reachable, true)
        assert.equal(res.statusCode, 204)
        assert.equal(typeof res.latencyMs, 'number')
        assert.equal(res.error, null)
      }
    )
  })

  it('rejects HTTP 200 captive portal and HTTP 302 redirects', async () => {
    let status = 200
    await withServer(
      (_req, res) => {
        res.writeHead(status, { 'Content-Type': 'text/html' })
        res.end('<html>Login Portal</html>')
      },
      async (baseUrl) => {
        const res200 = await probeInternet204({ url: `${baseUrl}/generate_204`, timeoutMs: 2000 })
        assert.equal(res200.reachable, false)
        assert.equal(res200.statusCode, 200)

        status = 302
        const res302 = await probeInternet204({ url: `${baseUrl}/generate_204`, timeoutMs: 2000 })
        assert.equal(res302.reachable, false)
        assert.equal(res302.statusCode, 302)
      }
    )
  })

  it('hard-aborts a hanging probe on timeout', async () => {
    await withServer(
      (_req, _res) => {
        // Never reply
      },
      async (baseUrl) => {
        const start = Date.now()
        const res = await probeInternet204({ url: `${baseUrl}/generate_204`, timeoutMs: 150 })
        const elapsed = Date.now() - start
        assert.equal(res.reachable, false)
        assert.equal(res.aborted, false)
        assert.ok(elapsed < 1000, `Expected fast timeout abort, got ${elapsed}ms`)
      }
    )
  })
})
