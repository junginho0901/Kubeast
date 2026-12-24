import { useTranslation } from 'react-i18next'

import { Table } from '@/components/ui/Table'
import type { Frame } from '../queries'
import { seriesToken, tokenColor } from '../format'
import type { PanelProps } from './common'
import { areaBars, BARS_MAX_FRAMES, bucketLabel, heatGrid, rowLabel, timeColumns, ZERO_WIDTH } from './nativeHistogram'

const W = 400
const H = 120

// A native histogram panel: a series of one sample (an instant read) is bars as wide as their buckets and as high as
// their density, so on the linear axis an area is a count; a series of many samples is a grid of time by bucket, each
// cell as dark as its count. It draws the answer the panel already read.
export default function NativeHistogramPanel({ result, tableView }: PanelProps) {
  const { t } = useTranslation()
  const frames = result.frames.filter((f) => (f.histograms?.length ?? 0) > 0)
  if (frames.length === 0) {
    return <p className="flex h-full items-center justify-center text-center text-xs text-fg-neutral-muted" data-testid="nativehistogram-none">{t('dashboards.nativeHistogram.none')}</p>
  }
  const shown = frames.slice(0, BARS_MAX_FRAMES)
  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto" data-testid="nativehistogram-panel">
      {shown.map((frame, i) => (tableView ? <BucketTable key={i} frame={frame} /> : <Chart key={i} frame={frame} token={seriesToken(i)} />))}
      {frames.length > shown.length && <p className="text-xs text-fg-neutral-muted" data-testid="nativehistogram-more">{t('dashboards.nativeHistogram.moreSeries', { count: frames.length - shown.length })}</p>}
    </div>
  )
}

function Chart({ frame, token }: { frame: Frame; token: string }) {
  const samples = frame.histograms ?? []
  return samples.length === 1 ? <Bars frame={frame} token={token} /> : <Heat frame={frame} token={token} />
}

function Bars({ frame, token }: { frame: Frame; token: string }) {
  const { t } = useTranslation()
  const sample = (frame.histograms ?? [])[0]
  const { bars, zero, min, max, maxDensity, maxCount, undrawn } = areaBars(sample)
  const span = max - min
  const zeroWidth = ZERO_WIDTH * W
  const zeroX = Math.min(W - zeroWidth, Math.max(0, ((0 - min) / span) * W - zeroWidth / 2))
  const summary = t('dashboards.nativeHistogram.barsSummary', { name: frame.name, count: sample.count ?? '—', sum: sample.sum ?? '—', buckets: sample.buckets.length })
  return (
    <figure className="flex-auto shrink-0" data-testid="nativehistogram-bars">
      <figcaption className="truncate text-xs text-fg-neutral-muted" title={frame.name}>{frame.name}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={summary} className="h-24 w-full">
        {bars.map((b, i) => {
          // a bar narrower than a unit is clamped to the box instead of setting the scale
          const h = Math.min(1, b.density / maxDensity) * H
          return <rect key={i} data-testid="nativehistogram-bar" data-count={b.count} x={((b.lower - min) / span) * W} y={H - h} width={Math.max(0.5, ((b.upper - b.lower) / span) * W)} height={h} fill={tokenColor(token)} fillOpacity={0.85} />
        })}
        {zero && <rect data-testid="nativehistogram-zero" data-count={zero.count} x={zeroX} y={H - (zero.count / maxCount) * H} width={zeroWidth} height={(zero.count / maxCount) * H} fill={tokenColor(token)} fillOpacity={0.5} />}
      </svg>
      <div className="flex justify-between font-mono text-t1 text-fg-neutral-muted"><span>{bars.length || zero ? min : ''}</span><span>{bars.length || zero ? max : ''}</span></div>
      {zero && <p className="text-t1 text-fg-neutral-muted" data-testid="nativehistogram-zerotext">{t('dashboards.nativeHistogram.zero', { count: zero.count })}</p>}
      {undrawn > 0 && <p className="text-t1 text-fg-neutral-muted" data-testid="nativehistogram-undrawn">{t('dashboards.nativeHistogram.undrawn', { count: undrawn })}</p>}
      <span className="sr-only" data-testid="nativehistogram-summary">{summary}</span>
    </figure>
  )
}

function Heat({ frame, token }: { frame: Frame; token: string }) {
  const { t } = useTranslation()
  const samples = frame.histograms ?? []
  const columns = timeColumns(samples, frame.step)
  const grid = heatGrid(columns)
  // fewer columns with samples than samples: some were added up
  const added = columns.filter((s) => s.count !== null || s.buckets.length > 0).length < samples.length
  const cw = W / Math.max(1, grid.times.length)
  const ch = H / Math.max(1, grid.rows.length)
  const summary = t('dashboards.nativeHistogram.heatSummary', { name: frame.name, samples: samples.length, buckets: grid.rows.length, max: Number(grid.max.toPrecision(6)) })
  return (
    <figure className="flex-auto shrink-0" data-testid="nativehistogram-heat">
      <figcaption className="truncate text-xs text-fg-neutral-muted" title={frame.name}>{frame.name}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={summary} className="h-28 w-full">
        {grid.max > 0 && grid.rows.map((_, r) => grid.counts[r].map((n, c) => n > 0 && (
          // a bucket's row runs from the lowest at the bottom to the highest at the top
          <rect key={`${r}-${c}`} data-testid="nativehistogram-cell" data-count={n} x={c * cw} y={H - (r + 1) * ch} width={cw + 0.3} height={ch + 0.3} fill={tokenColor(token)} fillOpacity={Math.max(0.1, n / grid.max)} />
        )))}
      </svg>
      <div className="flex justify-between font-mono text-t1 text-fg-neutral-muted">
        <span>{grid.rows.length ? rowLabel(grid.rows[0]) : ''}</span>
        <span>{grid.rows.length ? rowLabel(grid.rows[grid.rows.length - 1]) : ''}</span>
      </div>
      {grid.rowsCut > 0 && <p className="text-t1 text-fg-neutral-muted" data-testid="nativehistogram-cut">{t('dashboards.nativeHistogram.cut', { rows: grid.rowsCut })}</p>}
      {added && <p className="text-t1 text-fg-neutral-muted" data-testid="nativehistogram-joined">{t('dashboards.nativeHistogram.joined')}</p>}
      <span className="sr-only" data-testid="nativehistogram-summary">{summary}</span>
    </figure>
  )
}

// The text alternative: the buckets of the series' last sample.
function BucketTable({ frame }: { frame: Frame }) {
  const { t } = useTranslation()
  const samples = frame.histograms ?? []
  const last = samples[samples.length - 1]
  return (
    <Table size="dense" data-testid="nativehistogram-table">
      <caption className="truncate text-left text-fg-neutral-muted" title={frame.name}>{frame.name}</caption>
      <thead><tr><th className="text-left">{t('dashboards.nativeHistogram.bucket')}</th><th className="text-right">{t('dashboards.nativeHistogram.countColumn')}</th></tr></thead>
      <tbody>
        {last.buckets.map((b, i) => (
          <tr key={i} data-testid="nativehistogram-row"><td className="font-mono">{bucketLabel(b)}</td><td className="text-right font-mono">{b.count}</td></tr>
        ))}
      </tbody>
    </Table>
  )
}
