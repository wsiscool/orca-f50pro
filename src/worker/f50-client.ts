import http from 'node:http'
import type { DeviceSnapshot, NetworkGeneration, PppStatus } from '../shared/types.ts'

export const F50_QUERY_FIELDS = [
  'model_name',
  'wa_inner_version',
  'network_provider',
  'network_type',
  'signalbar',
  'Z5g_rsrp',
  'lte_rsrp',
  'ppp_status',
  'simcard_roam',
  'wifi_onoff_state',
  'battery_charging',
  'battery_pers'
] as const

export const TARGET_MODEL_NAME = 'MU3353'
export const SUPPORTED_MODEL_NAMES = ['MU3353', 'V50'] as const
const SUPPORTED_MODEL_SET = new Set<string>(SUPPORTED_MODEL_NAMES)
const MAX_BODY_BYTES = 64 * 1024

const PPP_CONNECTED_SET = new Set([
  'ipv4_connected',
  'ipv6_connected',
  'ipv4_ipv6_connected',
  'ppp_connected',
  'connected'
])

const PPP_DISCONNECTED_SET = new Set([
  'ppp_disconnected',
  'disconnected',
  'ipv4_disconnected',
  'ipv6_disconnected'
])

const PPP_CONNECTING_SET = new Set(['ppp_connecting', 'connecting'])

export function normalizePppStatus(raw: unknown): PppStatus {
  if (typeof raw !== 'string') return 'unknown'
  const norm = raw.trim().toLowerCase()
  if (!norm) return 'unknown'
  if (PPP_CONNECTED_SET.has(norm)) return 'connected'
  if (PPP_DISCONNECTED_SET.has(norm)) return 'disconnected'
  if (PPP_CONNECTING_SET.has(norm)) return 'connecting'
  return 'unknown'
}

export function normalizeProvider(raw: unknown): string {
  if (typeof raw !== 'string') return '未知运营商'
  const trimmed = raw.trim()
  if (!trimmed) return '未知运营商'
  const upper = trimmed.toUpperCase()
  if (
    upper === 'UNICOM' ||
    upper === 'CHN-UNICOM' ||
    upper === 'CHINA UNICOM' ||
    upper === 'CUCC' ||
    trimmed.includes('联通')
  ) {
    return '联通'
  }
  if (
    upper === 'TELECOM' ||
    upper === 'CHN-CT' ||
    upper === 'CHINA TELECOM' ||
    upper === 'CTCC' ||
    trimmed.includes('电信')
  ) {
    return '电信'
  }
  if (
    upper === 'CMCC' ||
    upper === 'CHN-CMCC' ||
    upper === 'CHINA MOBILE' ||
    trimmed.includes('移动')
  ) {
    return '移动'
  }
  return trimmed
}

export function normalizeNetworkGeneration(raw: unknown): NetworkGeneration {
  if (typeof raw !== 'string') return 'NO_SERVICE'
  const upper = raw.trim().toUpperCase()
  if (!upper || upper === 'NO_SERVICE' || upper === 'NOSERVICE' || upper === 'LIMITED_SERVICE') {
    return 'NO_SERVICE'
  }
  if (upper === '5G' || upper === 'NR5G' || upper === '5G_ONLY') {
    return '5G'
  }
  if (upper === 'SA' || upper === '5G SA' || upper === '5G_SA' || upper === 'NR5G-SA' || upper === 'NR5G_SA') {
    return '5G SA'
  }
  if (
    upper === 'NSA' ||
    upper === 'ENDC' ||
    upper === '5G NSA' ||
    upper === '5G_NSA' ||
    upper === 'NR5G-NSA' ||
    upper === 'NR5G_NSA'
  ) {
    return '5G NSA'
  }
  if (
    upper === 'LTE' ||
    upper === 'LTE_A' ||
    upper === 'LTE+' ||
    upper === '4G' ||
    upper === '4G+' ||
    upper === 'TDD-LTE' ||
    upper === 'FDD-LTE'
  ) {
    return '4G'
  }
  return 'UNKNOWN'
}

export function parseBoundedNumber(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'string' && raw.trim() === '') return null
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(num)) return null
  if (num < min || num > max) return null
  return num
}

export function parseBoundedInt(raw: unknown, min: number, max: number): number | null {
  const num = parseBoundedNumber(raw, min, max)
  if (num === null) return null
  const rounded = Math.round(num)
  if (rounded < min || rounded > max) return null
  return rounded
}

export function parseF50Response(
  raw: Record<string, unknown>,
  nowMs: number = Date.now()
): { ok: true; snapshot: DeviceSnapshot } | { ok: false; reason: 'non-target'; message: string } {
  const modelNameRaw = typeof raw.model_name === 'string' ? raw.model_name.trim() : ''
  const modelName = modelNameRaw.toUpperCase()
  if (!SUPPORTED_MODEL_SET.has(modelName)) {
    const supportedList = SUPPORTED_MODEL_NAMES.join(' / ')
    return {
      ok: false,
      reason: 'non-target',
      message: modelNameRaw
        ? `非目标设备型号 (${modelNameRaw}，当前支持 ${supportedList})`
        : `网关响应缺少受支持设备型号 (${supportedList})`
    }
  }

  const networkTypeRaw = typeof raw.network_type === 'string' ? raw.network_type.trim() : ''
  const networkGen = normalizeNetworkGeneration(networkTypeRaw)
  const rsrp5g = parseBoundedNumber(raw.Z5g_rsrp, -150, -30)
  const rsrpLte = parseBoundedNumber(raw.lte_rsrp, -150, -30)
  const rsrpDbm = networkGen === '4G' ? (rsrpLte ?? rsrp5g) : (rsrp5g ?? rsrpLte)

  const providerRaw = typeof raw.network_provider === 'string' ? raw.network_provider.trim() : ''
  const pppStatusRaw = typeof raw.ppp_status === 'string' ? raw.ppp_status.trim() : ''
  const wifiStateRaw = typeof raw.wifi_onoff_state === 'string' ? raw.wifi_onoff_state.trim() : ''

  return {
    ok: true,
    snapshot: {
      ts: nowMs,
      modelName,
      firmwareVersion: typeof raw.wa_inner_version === 'string' ? raw.wa_inner_version.trim() : '',
      providerRaw,
      providerLabel: normalizeProvider(providerRaw),
      networkTypeRaw,
      networkGen,
      signalBar: parseBoundedInt(raw.signalbar, 0, 5),
      rsrpDbm,
      pppStatusRaw,
      pppStatus: normalizePppStatus(pppStatusRaw),
      roamStatus: typeof raw.simcard_roam === 'string' ? raw.simcard_roam.trim() : '',
      wifiOn: wifiStateRaw === '1' ? true : wifiStateRaw === '0' ? false : null,
      batteryCharging: typeof raw.battery_charging === 'string' ? raw.battery_charging.trim() : '',
      batteryPers: typeof raw.battery_pers === 'string' ? raw.battery_pers.trim() : '',
      internetReachable: null,
      probeLatencyMs: null,
      probeErrorCode: null,
      probeError: null
    }
  }
}

export interface FetchF50Options {
  gateway: string
  timeoutMs?: number
  signal?: AbortSignal
  nowMs?: number
}

export type FetchF50Result =
  | { ok: true; snapshot: DeviceSnapshot }
  | { ok: false; reason: 'aborted' | 'timeout' | 'network' | 'http' | 'parse' | 'non-target'; message: string }

function combineSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  return externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal
}

export async function fetchF50Status(options: FetchF50Options): Promise<FetchF50Result> {
  const timeoutMs = options.timeoutMs ?? 4000
  let baseUrl: URL
  try {
    const rawGateway = options.gateway.trim().replace(/\/+$/, '')
    baseUrl = new URL(rawGateway.startsWith('http://') || rawGateway.startsWith('https://') ? rawGateway : `http://${rawGateway}`)
  } catch {
    return { ok: false, reason: 'network', message: '网关地址配置无效' }
  }

  if (baseUrl.protocol !== 'http:') {
    return { ok: false, reason: 'network', message: '设备管理后台仅支持 http 协议' }
  }

  const cmd = F50_QUERY_FIELDS.join(',')
  const targetUrl = new URL(`/goform/goform_get_cmd_process?isTest=false&cmd=${encodeURIComponent(cmd)}&multi_data=1`, baseUrl)
  const combinedSignal = combineSignals(timeoutMs, options.signal)

  if (combinedSignal.aborted) {
    const isExternalAbort = Boolean(options.signal?.aborted)
    return {
      ok: false,
      reason: isExternalAbort ? 'aborted' : 'timeout',
      message: isExternalAbort ? '采集请求已取消' : '采集请求超时'
    }
  }

  return new Promise<FetchF50Result>((resolve) => {
    let settled = false
    const finish = (result: FetchF50Result) => {
      if (settled) return
      settled = true
      combinedSignal.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const req = http.request(
      targetUrl,
      {
        method: 'GET',
        agent: false,
        timeout: timeoutMs,
        signal: combinedSignal,
        headers: {
          Referer: `${baseUrl.origin}/index.html`,
          Accept: 'application/json, text/plain, */*',
          Connection: 'close'
        }
      },
      (res) => {
        const statusCode = res.statusCode ?? 0
        if (statusCode !== 200) {
          res.resume()
          finish({ ok: false, reason: 'http', message: `网关返回异常状态码 HTTP ${statusCode}` })
          return
        }

        const chunks: Buffer[] = []
        let totalBytes = 0

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length
          if (totalBytes > MAX_BODY_BYTES) {
            req.destroy(new Error('Response body too large'))
            finish({ ok: false, reason: 'parse', message: '网关响应体超过安全上限' })
            return
          }
          chunks.push(chunk)
        })

        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trim()
          try {
            const parsed = JSON.parse(text) as unknown
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              finish({ ok: false, reason: 'parse', message: '网关返回非对象 JSON' })
              return
            }
            const validated = parseF50Response(parsed as Record<string, unknown>, options.nowMs ?? Date.now())
            if (!validated.ok) {
              finish(validated)
              return
            }
            finish({ ok: true, snapshot: validated.snapshot })
          } catch {
            finish({ ok: false, reason: 'parse', message: '网关返回非合法 JSON' })
          }
        })

        res.on('error', (err) => {
          finish({
            ok: false,
            reason: options.signal?.aborted ? 'aborted' : 'network',
            message: err.message || '读取网关响应失败'
          })
        })
      }
    )

    const onAbort = () => {
      const isExternalAbort = Boolean(options.signal?.aborted)
      req.destroy(new Error(isExternalAbort ? 'Aborted' : 'Request timeout'))
      finish({
        ok: false,
        reason: isExternalAbort ? 'aborted' : 'timeout',
        message: isExternalAbort ? '采集请求已取消' : `采集超时（>${timeoutMs}ms）`
      })
    }

    combinedSignal.addEventListener('abort', onAbort, { once: true })

    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'))
      finish({ ok: false, reason: 'timeout', message: `采集超时（>${timeoutMs}ms）` })
    })

    req.on('error', (err) => {
      if (options.signal?.aborted) {
        finish({ ok: false, reason: 'aborted', message: '采集请求已取消' })
        return
      }
      if (combinedSignal.aborted || err.name === 'AbortError' || err.name === 'TimeoutError') {
        finish({ ok: false, reason: 'timeout', message: `采集超时（>${timeoutMs}ms）` })
        return
      }
      finish({ ok: false, reason: 'network', message: err.message || '无法连接设备网关' })
    })

    req.end()
  })
}
