import type { JSX } from 'preact'

export interface SparklinePoint {
  ts: number
  value: number | null
}

export interface SparklineChartProps {
  id: string
  title: string
  unit: string
  points: SparklinePoint[]
  threshold: number
  thresholdLabel: string
  strokeColor: string
  minSpan?: number
  minLabel: string
  nowLabel: string
  maxLabel: string
  thresholdPrefix: string
  emptyText: string
}

const VIEW_W = 280
const VIEW_H = 68
const PAD_X = 4
const PAD_TOP = 8
const PAD_BOTTOM = 8

export function SparklineChart(props: SparklineChartProps): JSX.Element {
  const valid = props.points.filter(
    (p): p is { ts: number; value: number } => p.value !== null && Number.isFinite(p.value)
  )

  if (valid.length < 2) {
    return (
      <div class="f50-trend-section">
        <div class="f50-chart-head">
          <span>{props.title}</span>
          <span class="num">{props.thresholdPrefix} {props.thresholdLabel}</span>
        </div>
        <div class="f50-chart-empty">{props.emptyText}</div>
      </div>
    )
  }

  let minVal = valid[0].value
  let maxVal = valid[0].value
  for (const p of valid) {
    if (p.value < minVal) minVal = p.value
    if (p.value > maxVal) maxVal = p.value
  }
  const latest = valid[valid.length - 1].value

  let domainMin = Math.min(minVal, props.threshold)
  let domainMax = Math.max(maxVal, props.threshold)
  const minSpan = props.minSpan ?? 6
  if (domainMax - domainMin < minSpan) {
    const mid = (domainMin + domainMax) / 2
    domainMin = mid - minSpan / 2
    domainMax = mid + minSpan / 2
  }
  const padY = (domainMax - domainMin) * 0.14
  domainMin -= padY
  domainMax += padY

  const plotW = VIEW_W - PAD_X * 2
  const plotH = VIEW_H - PAD_TOP - PAD_BOTTOM
  const toX = (idx: number) => PAD_X + (idx / (valid.length - 1)) * plotW
  const toY = (val: number) => PAD_TOP + ((domainMax - val) / (domainMax - domainMin)) * plotH

  const coords = valid.map((p, idx) => ({ x: toX(idx), y: toY(p.value) }))
  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
  const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(VIEW_H - PAD_BOTTOM).toFixed(1)} L${coords[0].x.toFixed(1)},${(VIEW_H - PAD_BOTTOM).toFixed(1)} Z`

  const thresholdY = toY(props.threshold)
  const lastCoord = coords[coords.length - 1]
  const gradId = `f50-grad-${props.id}`

  return (
    <div class="f50-trend-section">
      <div class="f50-chart-head">
        <span>{props.title}</span>
        <div class="f50-chart-stats num">
          <span>{props.minLabel} {minVal}{props.unit}</span>
          <span>{props.nowLabel} {latest}{props.unit}</span>
          <span>{props.maxLabel} {maxVal}{props.unit}</span>
        </div>
      </div>
      <svg
        class="f50-chart-svg"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${props.title}趋势图`}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color={props.strokeColor} stop-opacity="0.22" />
            <stop offset="100%" stop-color={props.strokeColor} stop-opacity="0.01" />
          </linearGradient>
        </defs>

        <line
          x1={PAD_X}
          y1={thresholdY.toFixed(1)}
          x2={VIEW_W - PAD_X}
          y2={thresholdY.toFixed(1)}
          stroke="var(--f50-warning)"
          stroke-opacity="0.55"
          stroke-width="1"
          stroke-dasharray="3 3"
        />
        <text
          x={VIEW_W - PAD_X}
          y={Math.max(10, thresholdY - 3).toFixed(1)}
          text-anchor="end"
          fill="var(--f50-text-dim)"
          font-size="9"
          font-family="var(--f50-font-mono)"
        >
          {props.thresholdPrefix} {props.thresholdLabel}
        </text>

        <path d={areaPath} fill={`url(#${gradId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={props.strokeColor}
          stroke-width="1.75"
          stroke-linejoin="round"
          stroke-linecap="round"
        />
        <circle cx={lastCoord.x.toFixed(1)} cy={lastCoord.y.toFixed(1)} r="3" fill={props.strokeColor} />
      </svg>
    </div>
  )
}
