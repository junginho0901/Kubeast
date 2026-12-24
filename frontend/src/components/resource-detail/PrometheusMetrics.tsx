import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { failureText } from '@/utils/failureText'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { prometheusNotRead } from '@/utils/aiContext/metricsNotRead'
import { Tx } from './DetailCommon'
import { useDetailLabel } from './useDetailLabel'

/**
 * A horizontal metric bar with label, value text, and color-coded progress bar. A null value (Prometheus answered NaN
 * or ±Inf) reads "-" over an empty bar.
 */
export function MetricBar({
  label,
  value,
  max = 100,
  unit = '%',
  thresholds = { warn: 60, danger: 80 },
}: {
  label: string
  value: number | null
  max?: number
  unit?: string
  thresholds?: { warn: number; danger: number }
}) {
  const pct = value !== null && max > 0 ? Math.min((value / max) * 100, 100) : 0
  const displayVal = value === null ? '-' : `${unit === '%' ? Math.round(value) : value.toFixed(1)}${unit}`
  const color =
    pct >= thresholds.danger ? 'bg-red-500'
    : pct >= thresholds.warn ? 'bg-mark-warning'
    : 'bg-primary-bright'

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-400">{label}</span>
        <span className="font-mono text-slate-300">{displayVal}</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-700">
        <div
          className={`h-full rounded-full transition-all motion-reduce:transition-none ${color}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

/**
 * A compact metric card showing a single value with a bar. A count (`whole`) reads as a whole number; with `thresholds` null it is no state and keeps the text colour.
 */
export function MetricCard({
  label,
  value,
  unit = '%',
  whole = false,
  subtext,
  thresholds,
}: {
  label: string
  value: number
  unit?: string
  whole?: boolean
  subtext?: string
  thresholds?: { warn: number; danger: number } | null
}) {
  const t = thresholds === null ? null : thresholds ?? { warn: 60, danger: 80 }
  const color =
    t && value >= t.danger ? 'text-red-400'
    : t && value >= t.warn ? 'text-amber-400'
    : 'text-ink'

  return (
    <div className={`min-w-0 border-l border-hairline px-3 py-2.5 ${color}`}>
      <div className="text-xs text-slate-400"><Tx>{label}</Tx></div>
      <div className="mt-1 text-lg font-semibold">
        {whole || unit === '%' ? Math.round(value) : value.toFixed(1)}{unit}
      </div>
      {subtext && <div className="text-xs text-slate-500">{subtext}</div>}
    </div>
  )
}

/**
 * Section wrapper that only renders if Prometheus data is available.
 * Children are hidden entirely if `available` is false.
 */
export function PrometheusSection({
  available,
  title,
  children,
  failure = null,
}: {
  available: boolean
  title: string
  children: React.ReactNode
  // the query's error when the cluster's Prometheus is set but did not answer
  failure?: unknown
}) {
  const features = useClusterFeatures()
  const dl = useDetailLabel()
  const namespaceLimited = !!features.data?.prometheus?.namespaceLimited
  const notAnswering = !namespaceLimited && !available && failure ? failureText(failure) : null
  useMetricsNotReadForChat(notAnswering ? prometheusNotRead(dl(title), dl('Prometheus did not answer: {{reason}}', { reason: notAnswering }), notAnswering) : null)
  if (namespaceLimited) {
    return (
      <div className="mt-4 border-t border-hairline pt-4" data-testid="prometheus-namespace-limited">
        <h3 className="text-lg font-semibold text-ink mb-2"><Tx>{title}</Tx></h3>
        <p className="text-xs text-slate-400"><Tx>Metrics from the cluster's Prometheus need a grant on the whole cluster.</Tx></p>
      </div>
    )
  }
  if (!available && failure) {
    return (
      <div className="mt-4 rounded-lg border border-slate-700/50 bg-slate-800/30 p-4" data-testid="prometheus-not-answering">
        <h3 className="text-xs font-semibold text-slate-300 mb-2"><Tx>{title}</Tx></h3>
        <p className="text-xs text-slate-400"><Tx text="Prometheus did not answer: {{reason}}" values={{ reason: failureText(failure) }} /></p>
      </div>
    )
  }
  if (!available) return null
  return (
    <div className="mt-4 border-t border-hairline pt-4" data-testid="prometheus-section">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse motion-reduce:animate-none" />
        <h3 className="text-lg font-semibold text-ink"><Tx>{title}</Tx></h3>
      </div>
      {children}
    </div>
  )
}

/**
 * Lightweight inline-SVG sparkline. Renders one series with a stroked line
 * and an optional gradient fill underneath. No external chart library so the
 * detail modal bundle stays small.
 *
 * `points` is a chronologically-ordered list of (t, v) where t is unix
 * seconds (ignored by the renderer — used by callers for tooltips later).
 * If `min` / `max` are not given they're derived from the data.
 */
export function Sparkline({
  points,
  width = 240,
  height = 48,
  stroke = 'var(--color-primary-bright)',
  fillFrom = 'transparent',
  fillTo = 'transparent',
  min,
  max,
}: {
  points: Array<{ t: number; v: number }>
  width?: number
  height?: number
  stroke?: string
  fillFrom?: string
  fillTo?: string
  min?: number
  max?: number
}) {
  if (!points || points.length === 0) {
    return <div className="text-xs text-slate-500"><Tx>(no data)</Tx></div>
  }

  const vs = points.map((p) => p.v)
  const yMin = min ?? Math.min(...vs)
  const yMaxRaw = max ?? Math.max(...vs)
  const yMax = yMaxRaw === yMin ? yMin + 1 : yMaxRaw
  const w = width
  const h = height
  const pad = 2
  const stepX = points.length > 1 ? (w - pad * 2) / (points.length - 1) : 0
  const yScale = (v: number) => {
    const ratio = (v - yMin) / (yMax - yMin)
    return h - pad - ratio * (h - pad * 2)
  }
  const coords = points.map((p, i) => ({ x: pad + i * stepX, y: yScale(p.v) }))
  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ')
  const fillPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${h - pad} L ${coords[0].x.toFixed(1)} ${h - pad} Z`
  const gradientId = `spark-grad-${Math.random().toString(36).slice(2, 9)}`

  // width is the drawing's resolution; the graph takes its box's width and the line keeps its thickness.
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="block">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={fillFrom} />
          <stop offset="100%" stopColor={fillTo} />
        </linearGradient>
      </defs>
      <path d={fillPath} fill={`url(#${gradientId})`} stroke="none" />
      <path d={linePath} fill="none" stroke={stroke} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
