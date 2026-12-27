import { useTranslation } from 'react-i18next'
import { useClusterFeatures, type PrometheusReadState } from '@/hooks/usePrometheusQuery'
import { storeWarningText } from '@/utils/storeWarningText'
import { failureText } from '@/utils/failureText'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { prometheusNotRead } from '@/utils/aiContext/metricsNotRead'
import { SectionEmpty, Tx } from './DetailCommon'
import { useDetailLabel } from './useDetailLabel'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Box } from '@/components/ui/Box'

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
  const tone = pct >= thresholds.danger ? 'critical' : pct >= thresholds.warn ? 'warning' : 'brand'

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-fg-neutral-muted">{label}</span>
        <span className="font-mono text-fg-neutral">{displayVal}</span>
      </div>
      <ProgressBar aria-label={label} value={pct} tone={tone} />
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
    t && value >= t.danger ? 'text-fg-critical'
    : t && value >= t.warn ? 'text-fg-warning'
    : 'text-fg-neutral'

  return (
    <div className={`min-w-0 border-l border-stroke-neutral-muted px-3 py-2.5 ${color}`}>
      <div className="text-xs text-fg-neutral-muted"><Tx>{label}</Tx></div>
      <div className="mt-1 text-lg font-semibold">
        {whole || unit === '%' ? Math.round(value) : value.toFixed(1)}{unit}
      </div>
      {subtext && <div className="text-xs text-fg-neutral-subtle">{subtext}</div>}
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
  read,
}: {
  available: boolean
  title: string
  children: React.ReactNode
  // the query's error when the cluster's Prometheus is set but did not answer
  failure?: unknown
  // what the queries behind the section leave to be said (usePrometheusQueries)
  read?: PrometheusReadState
}) {
  const features = useClusterFeatures()
  const dl = useDetailLabel()
  const { t } = useTranslation()
  const namespaceLimited = !!features.data?.prometheus?.namespaceLimited
  const notAnswering = !namespaceLimited && !available && failure ? failureText(failure) : null
  const partly = !namespaceLimited && available && read?.partialFailure ? failureText(read.partialFailure) : null
  const notes = available && read ? [
    partly ? dl('Part of this could not be read from Prometheus: {{reason}}', { reason: partly }) : '',
    read.empty ? dl('Prometheus has no series for this object. It may not be running, its metrics may not be collected, or the collector may name the labels otherwise.') : '',
    ...read.warnings.slice(0, 2).map((w) => storeWarningText(t, w)),
    read.more > 0 ? dl('{{n}} more series are not shown.', { n: read.more }) : '',
  ].filter(Boolean) : []
  useMetricsNotReadForChat(notAnswering
    ? prometheusNotRead(dl(title), dl('Prometheus did not answer: {{reason}}', { reason: notAnswering }), notAnswering)
    : notes.length > 0 ? { summary: `${dl(title)}: ${notes.join(' ')}`, data: { section: dl(title), prometheus_notes: notes } } : null)
  if (namespaceLimited) {
    return (
      <div className="mt-4 border-t border-stroke-neutral-muted pt-4" data-testid="prometheus-namespace-limited">
        <h3 className="text-section-title text-fg-neutral mb-2"><Tx>{title}</Tx></h3>
        <SectionEmpty><Tx>Metrics from the cluster's Prometheus need a grant on the whole cluster.</Tx></SectionEmpty>
      </div>
    )
  }
  if (!available && failure) {
    return (
      <Box className="mt-4" data-testid="prometheus-not-answering">
        <h3 className="text-label-title text-fg-neutral-muted mb-2"><Tx>{title}</Tx></h3>
        <SectionEmpty><Tx text="Prometheus did not answer: {{reason}}" values={{ reason: failureText(failure) }} /></SectionEmpty>
      </Box>
    )
  }
  if (!available) return null
  return (
    <div className="mt-4 border-t border-stroke-neutral-muted pt-4" data-testid="prometheus-section">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div role="img" aria-label={dl('Live Prometheus data')} title={dl('Live Prometheus data')} className="h-2 w-2 rounded-full bg-fg-positive animate-pulse motion-reduce:animate-none" />
        <h3 className="text-section-title text-fg-neutral"><Tx>{title}</Tx></h3>
      </div>
      {notes.map((note) => <p key={note} className="mb-2 text-xs text-fg-neutral-muted" data-testid="prometheus-note">{note}</p>)}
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
    return <div className="text-xs text-fg-neutral-subtle"><Tx>(no data)</Tx></div>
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
