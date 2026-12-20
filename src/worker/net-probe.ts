import http from 'node:http'
import https from 'node:https'

export interface ProbeOptions {
  url: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface ProbeResult {
  reachable: boolean
  latencyMs: number | null
  statusCode: number | null
  errorCode: string | null
  error: string | null
  aborted: boolean
}

function combineSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  return externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal
}

export async function probeInternet204(options: ProbeOptions): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? 3000
  let parsedUrl: URL
  try {
    parsedUrl = new URL(options.url.trim())
  } catch {
    return {
      reachable: false,
      latencyMs: null,
      statusCode: null,
      errorCode: 'invalid_url',
      error: '外网探活地址配置无效',
      aborted: false
    }
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      reachable: false,
      latencyMs: null,
      statusCode: null,
      errorCode: 'unsupported_protocol',
      error: '外网探活仅支持 http/https 协议',
      aborted: false
    }
  }

  const combinedSignal = combineSignals(timeoutMs, options.signal)
  if (combinedSignal.aborted) {
    const isExternalAbort = Boolean(options.signal?.aborted)
    return {
      reachable: false,
      latencyMs: null,
      statusCode: null,
      errorCode: isExternalAbort ? 'aborted' : 'timeout',
      error: isExternalAbort ? '探活已取消' : `探活超时（>${timeoutMs}ms）`,
      aborted: isExternalAbort
    }
  }

  const startMs = Date.now()
  const transport = parsedUrl.protocol === 'https:' ? https : http

  return new Promise<ProbeResult>((resolve) => {
    let settled = false
    const finish = (result: ProbeResult) => {
      if (settled) return
      settled = true
      combinedSignal.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const req = transport.request(
      parsedUrl,
      {
        method: 'GET',
        agent: false,
        timeout: timeoutMs,
        signal: combinedSignal,
        headers: {
          'Cache-Control': 'no-cache',
          Connection: 'close'
        }
      },
      (res) => {
        const statusCode = res.statusCode ?? 0
        const latencyMs = Math.max(0, Date.now() - startMs)
        res.resume()
        if (statusCode === 204) {
          finish({
            reachable: true,
            latencyMs,
            statusCode,
            errorCode: null,
            error: null,
            aborted: false
          })
          return
        }
        finish({
          reachable: false,
          latencyMs,
          statusCode,
          errorCode: `http_${statusCode}`,
          error: `期望 HTTP 204，实际返回 HTTP ${statusCode}（可能为门户页或代理拦截）`,
          aborted: false
        })
      }
    )

    const onAbort = () => {
      const isExternalAbort = Boolean(options.signal?.aborted)
      req.destroy(new Error(isExternalAbort ? 'Aborted' : 'Probe timeout'))
      finish({
        reachable: false,
        latencyMs: null,
        statusCode: null,
        errorCode: isExternalAbort ? 'aborted' : 'timeout',
        error: isExternalAbort ? '探活已取消' : `探活超时（>${timeoutMs}ms）`,
        aborted: isExternalAbort
      })
    }

    combinedSignal.addEventListener('abort', onAbort, { once: true })

    req.on('timeout', () => {
      req.destroy(new Error('Probe timeout'))
      finish({
        reachable: false,
        latencyMs: null,
        statusCode: null,
        errorCode: 'timeout',
        error: `探活超时（>${timeoutMs}ms）`,
        aborted: false
      })
    })

    req.on('error', (err) => {
      if (options.signal?.aborted) {
        finish({
          reachable: false,
          latencyMs: null,
          statusCode: null,
          errorCode: 'aborted',
          error: '探活已取消',
          aborted: true
        })
        return
      }
      if (combinedSignal.aborted || err.name === 'AbortError' || err.name === 'TimeoutError') {
        finish({
          reachable: false,
          latencyMs: null,
          statusCode: null,
          errorCode: 'timeout',
          error: `探活超时（>${timeoutMs}ms）`,
          aborted: false
        })
        return
      }
      finish({
        reachable: false,
        latencyMs: null,
        statusCode: null,
        errorCode: 'network_error',
        error: '外网探活连接失败',
        aborted: false
      })
    })

    req.end()
  })
}
