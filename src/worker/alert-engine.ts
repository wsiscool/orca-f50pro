import {
  formatDeviceName,
  formatDeviceShortTag,
  formatProviderName
} from '../shared/i18n.ts'
import type {
  ActiveAlert,
  AlertKind,
  DeviceSnapshot,
  HealthTone,
  PluginSettings,
  ResolvedLocale
} from '../shared/types.ts'

export const ALERT_PRIORITY: readonly AlertKind[] = [
  'cellular-disconnected',
  'false-online',
  'weak-signal',
  'fallback-4g'
] as const

type SampleEval = 'triggered' | 'normal' | 'invalid'

interface RuleState {
  consecutiveCount: number
  active: ActiveAlert | null
  lastNotifiedAt: number | null
}

export interface AlertEvaluation {
  activeAlerts: ActiveAlert[]
  primaryAlert: ActiveAlert | null
  newlyTriggeredToNotify: ActiveAlert[]
  healthTone: HealthTone
}

function is5G(gen: DeviceSnapshot['networkGen']): boolean {
  return gen === '5G' || gen === '5G SA' || gen === '5G NSA'
}

function buildLocalizedAlert(
  kind: AlertKind,
  snapshot: DeviceSnapshot,
  sinceTs: number,
  locale: ResolvedLocale
): ActiveAlert {
  const zh = locale === 'zh-CN'
  const provider = formatProviderName(snapshot.providerRaw, locale)
  const deviceName = formatDeviceName(snapshot.modelName)
  const deviceTag = formatDeviceShortTag(snapshot.modelName)
  const hasRsrp = snapshot.rsrpDbm !== null && Number.isFinite(snapshot.rsrpDbm)
  const hasBar = snapshot.signalBar !== null && Number.isFinite(snapshot.signalBar)
  const signalTextZh =
    hasRsrp && hasBar
      ? `${snapshot.rsrpDbm} dBm / ${snapshot.signalBar} 格`
      : hasRsrp
        ? `${snapshot.rsrpDbm} dBm`
        : hasBar
          ? `${snapshot.signalBar} 格`
          : '--'
  const signalTextEn =
    hasRsrp && hasBar
      ? `${snapshot.rsrpDbm} dBm / ${snapshot.signalBar} bars`
      : hasRsrp
        ? `${snapshot.rsrpDbm} dBm`
        : hasBar
          ? `${snapshot.signalBar} bars`
          : '--'

  switch (kind) {
    case 'cellular-disconnected':
      return zh
        ? {
            kind,
            severity: 'danger',
            title: '蜂窝网络未连接',
            detail: `当前拨号状态异常（${snapshot.pppStatusRaw || 'disconnected'}），${deviceName} 未建立蜂窝数据连接。`,
            advice: '请检查无尘车间屏蔽遮挡或稍候自动重连，极端弱网可考虑切卡或挪动设备位置。',
            shortLabel: `⚠ ${deviceTag} 断网`,
            sinceTs
          }
        : {
            kind,
            severity: 'danger',
            title: 'Cellular Disconnected',
            detail: `${deviceName} cellular PPP is disconnected (${snapshot.pppStatusRaw || 'disconnected'}).`,
            advice: 'Check signal shielding or move the hotspot to a clearer spot.',
            shortLabel: `⚠ ${deviceTag} No WAN`,
            sinceTs
          }

    case 'false-online':
      return zh
        ? {
            kind,
            severity: 'danger',
            title: '疑似蜂窝假在线 / 断流',
            detail: `${deviceName} 拨号显示已连接，但外网 204 探活连续失败（${snapshot.probeError ?? '无响应'}）。`,
            advice: '疑似蜂窝假在线断流（多网卡环境请确认路由出口），可等待看门狗自愈或手动重启设备。',
            shortLabel: `⚠ ${deviceTag} 假在线`,
            sinceTs
          }
        : {
            kind,
            severity: 'danger',
            title: 'Suspected Cellular Stall',
            detail: `${deviceName} cellular PPP reports connected, but HTTP 204 internet probes repeatedly failed.`,
            advice: 'Wait for the device watchdog to recover or restart the hotspot (verify egress on multi-NIC hosts).',
            shortLabel: `⚠ ${deviceTag} Stalled`,
            sinceTs
          }

    case 'weak-signal':
      return zh
        ? {
            kind,
            severity: 'warning',
            title: '蜂窝信号极弱',
            detail: `当前信号 ${signalTextZh}，低于设定阈值。`,
            advice: '弱信号会拉高基带发射功率导致充电宝掉电翻倍，建议移至高处、靠走道或玻璃窗位置。',
            shortLabel: `⚠ ${deviceTag} 弱信号`,
            sinceTs
          }
        : {
            kind,
            severity: 'warning',
            title: 'Weak Cellular Signal',
            detail: `Current signal ${signalTextEn} is below threshold.`,
            advice: 'Weak signal increases TX power and battery drain. Move the hotspot higher or near a window/aisle.',
            shortLabel: `⚠ ${deviceTag} Weak`,
            sinceTs
          }

    case 'fallback-4g':
      return zh
        ? {
            kind,
            severity: 'info',
            title: '网络已回落至 4G',
            detail: `${deviceName} 已由 5G 平滑回落至 4G（${provider}）。`,
            advice: '车间铝合金对 5G 高频屏蔽较强，4G 低频穿透更稳妥，属正常回落。',
            shortLabel: `ℹ ${deviceTag} 4G回落`,
            sinceTs
          }
        : {
            kind,
            severity: 'info',
            title: 'Switched to 4G',
            detail: `${deviceName} cellular network fell back from 5G to 4G (${provider}).`,
            advice: 'Normal fallback when 5G high-band signal is shielded.',
            shortLabel: `ℹ ${deviceTag} 4G`,
            sinceTs
          }
  }
}

export class AlertEngine {
  private readonly rules = new Map<AlertKind, RuleState>()
  private lastModelName: string | null = null
  private hasSeen5G = false
  private fallbackNotifiedForCurrent5G = false
  private lastThresholds: { minRsrpDbm: number; minSignalBar: number } | null = null

  constructor() {
    for (const kind of ALERT_PRIORITY) {
      this.rules.set(kind, {
        consecutiveCount: 0,
        active: null,
        lastNotifiedAt: null
      })
    }
  }

  evaluate(
    snapshot: DeviceSnapshot,
    settings: PluginSettings,
    nowMs: number = snapshot.ts,
    locale: ResolvedLocale = 'zh-CN'
  ): AlertEvaluation {
    const modelKey = snapshot.modelName.trim().toUpperCase()
    if (modelKey && this.lastModelName !== null && this.lastModelName !== modelKey) {
      this.reset()
    }
    if (modelKey) {
      this.lastModelName = modelKey
    }

    if (is5G(snapshot.networkGen)) {
      this.hasSeen5G = true
      this.fallbackNotifiedForCurrent5G = false
    }
    this.lastThresholds = {
      minRsrpDbm: settings.minRsrpDbm,
      minSignalBar: settings.minSignalBar
    }

    const debounce = Math.max(1, Math.round(settings.debounceCount))
    const cooldownMs = Math.max(1, Math.round(settings.cooldownMin)) * 60 * 1000
    const newlyTriggeredToNotify: ActiveAlert[] = []

    // 1. cellular-disconnected
    const cellularEval: SampleEval =
      snapshot.pppStatus === 'disconnected'
        ? 'triggered'
        : snapshot.pppStatus === 'connected'
          ? 'normal'
          : 'invalid'
    this.stepRule(
      'cellular-disconnected',
      cellularEval,
      debounce,
      cooldownMs,
      settings.notifyOnAlert,
      nowMs,
      () => buildLocalizedAlert('cellular-disconnected', snapshot, nowMs, locale),
      newlyTriggeredToNotify
    )

    // 2. false-online
    const falseOnlineEval: SampleEval =
      snapshot.pppStatus === 'connected'
        ? snapshot.internetReachable === false
          ? 'triggered'
          : snapshot.internetReachable === true
            ? 'normal'
            : 'invalid'
        : snapshot.pppStatus === 'disconnected'
          ? 'normal'
          : 'invalid'
    this.stepRule(
      'false-online',
      falseOnlineEval,
      debounce,
      cooldownMs,
      settings.notifyOnAlert,
      nowMs,
      () => buildLocalizedAlert('false-online', snapshot, nowMs, locale),
      newlyTriggeredToNotify
    )

    // 3. weak-signal
    const hasRsrp = snapshot.rsrpDbm !== null && Number.isFinite(snapshot.rsrpDbm)
    const hasBar = snapshot.signalBar !== null && Number.isFinite(snapshot.signalBar)
    let weakEval: SampleEval
    if (!hasRsrp && !hasBar) {
      weakEval = 'invalid'
    } else {
      const rsrpWeak = hasRsrp && (snapshot.rsrpDbm as number) <= settings.minRsrpDbm
      const barWeak = hasBar && (snapshot.signalBar as number) <= settings.minSignalBar
      weakEval = rsrpWeak || barWeak ? 'triggered' : 'normal'
    }
    this.stepRule(
      'weak-signal',
      weakEval,
      debounce,
      cooldownMs,
      settings.notifyOnAlert,
      nowMs,
      () => buildLocalizedAlert('weak-signal', snapshot, nowMs, locale),
      newlyTriggeredToNotify
    )

    // 4. fallback-4g (only active when notifyFallbackTo4G === true)
    const fallbackRule = this.rules.get('fallback-4g')!
    if (!settings.notifyFallbackTo4G) {
      fallbackRule.consecutiveCount = 0
      fallbackRule.active = null
    } else {
      const fallbackEval: SampleEval =
        !this.hasSeen5G
          ? 'normal'
          : snapshot.networkGen === '4G'
            ? 'triggered'
            : is5G(snapshot.networkGen)
              ? 'normal'
              : 'invalid'
      const beforeNotifyCount = newlyTriggeredToNotify.length
      this.stepRule(
        'fallback-4g',
        fallbackEval,
        2,
        cooldownMs,
        settings.notifyOnAlert && !this.fallbackNotifiedForCurrent5G,
        nowMs,
        () => buildLocalizedAlert('fallback-4g', snapshot, nowMs, locale),
        newlyTriggeredToNotify
      )
      if (newlyTriggeredToNotify.length > beforeNotifyCount) {
        this.fallbackNotifiedForCurrent5G = true
      }
    }

    const activeAlerts = this.getActiveAlerts()
    const primaryAlert = activeAlerts[0] ?? null
    const healthTone: HealthTone =
      primaryAlert === null
        ? 'success'
        : primaryAlert.severity === 'danger'
          ? 'danger'
          : 'warning'

    return {
      activeAlerts,
      primaryAlert,
      newlyTriggeredToNotify,
      healthTone
    }
  }

  /**
   * Re-evaluates active alert visibility and localized text when user settings change.
   * Does NOT advance debounce counters and does NOT consume notification cooldowns.
   */
  recomputeForSettings(
    snapshot: DeviceSnapshot | null,
    settings: PluginSettings,
    locale: ResolvedLocale = 'zh-CN'
  ): Omit<AlertEvaluation, 'newlyTriggeredToNotify'> {
    const fallbackRule = this.rules.get('fallback-4g')!
    if (!settings.notifyFallbackTo4G) {
      fallbackRule.consecutiveCount = 0
      fallbackRule.active = null
    }

    const weakRule = this.rules.get('weak-signal')!

    if (this.lastThresholds) {
      if (
        (this.lastThresholds.minRsrpDbm !== settings.minRsrpDbm ||
          this.lastThresholds.minSignalBar !== settings.minSignalBar) &&
        !weakRule.active
      ) {
        weakRule.consecutiveCount = 0
      }
    }
    this.lastThresholds = {
      minRsrpDbm: settings.minRsrpDbm,
      minSignalBar: settings.minSignalBar
    }

    if (snapshot) {
      if (weakRule.active) {
        const hasRsrp = snapshot.rsrpDbm !== null && Number.isFinite(snapshot.rsrpDbm)
        const hasBar = snapshot.signalBar !== null && Number.isFinite(snapshot.signalBar)
        if (hasRsrp || hasBar) {
          const rsrpWeak = hasRsrp && (snapshot.rsrpDbm as number) <= settings.minRsrpDbm
          const barWeak = hasBar && (snapshot.signalBar as number) <= settings.minSignalBar
          if (!rsrpWeak && !barWeak) {
            weakRule.active = null
            weakRule.consecutiveCount = 0
          }
        }
      }

      // Refresh localized copy for any currently active alert
      for (const kind of ALERT_PRIORITY) {
        const state = this.rules.get(kind)!
        if (state.active) {
          state.active = buildLocalizedAlert(kind, snapshot, state.active.sinceTs, locale)
        }
      }
    }

    const activeAlerts = this.getActiveAlerts()
    const primaryAlert = activeAlerts[0] ?? null
    const healthTone: HealthTone =
      primaryAlert === null
        ? 'success'
        : primaryAlert.severity === 'danger'
          ? 'danger'
          : 'warning'

    return {
      activeAlerts,
      primaryAlert,
      healthTone
    }
  }

  getActiveAlerts(): ActiveAlert[] {
    const list: ActiveAlert[] = []
    for (const kind of ALERT_PRIORITY) {
      const alert = this.rules.get(kind)?.active
      if (alert) list.push(alert)
    }
    return list
  }

  reset(): void {
    this.lastModelName = null
    this.hasSeen5G = false
    this.fallbackNotifiedForCurrent5G = false
    this.lastThresholds = null
    for (const state of this.rules.values()) {
      state.consecutiveCount = 0
      state.active = null
      state.lastNotifiedAt = null
    }
  }

  private stepRule(
    kind: AlertKind,
    evalResult: SampleEval,
    requiredCount: number,
    cooldownMs: number,
    notifyEnabled: boolean,
    nowMs: number,
    buildAlert: () => ActiveAlert,
    notifyQueue: ActiveAlert[]
  ): void {
    const state = this.rules.get(kind)!
    if (evalResult === 'invalid') {
      if (!state.active) {
        state.consecutiveCount = 0
      }
      return
    }
    if (evalResult === 'normal') {
      state.consecutiveCount = 0
      state.active = null
      return
    }

    state.consecutiveCount += 1
    if (state.consecutiveCount >= requiredCount) {
      const next = buildAlert()
      if (state.active) {
        next.sinceTs = state.active.sinceTs
      }
      state.active = next
      if (
        notifyEnabled &&
        (state.lastNotifiedAt === null || nowMs - state.lastNotifiedAt >= cooldownMs)
      ) {
        state.lastNotifiedAt = nowMs
        notifyQueue.push(next)
      }
    }
  }
}
