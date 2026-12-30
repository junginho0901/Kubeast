import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { formatField, formattedText, tokenColor } from '../format'
import { drawOf, fieldFor } from './common'
import type { PanelProps } from './common'
import { histLookOf, histogramOf, histStackOf, histWithout, lazyLines, tipModeOf, tipRows, tipText } from './distribution'
import { frameItems, histogramFrame } from './chartMenus'
import LegendList from './LegendList'
import { niceTicks, thinTicks, xTicksOf, yTicksOf } from './plotMath'
import { PlotArea } from './XYPlot'
import { axisLookOf, YAxisContext } from './yAxisLook'
import { calcHeadOf, legendColsOf } from './legendCols'
import { legendDrawn, legendLayoutOf } from './legendLayout'
import { hiddenFrom } from './seriesDraw'
import { useClickMenu } from './useClickMenu'
import { useLegendNums } from './useLegendNums'
import { useXYLegend } from './useXYLegend'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_ITEMS, NO_VALUE_LINKS, type ItemsFor } from './valueItems'

const W = 10
const H = 100

// A histogram panel: the values of each series counted into equal bins (bucketCount, bucketSize, bucketOffset, combine),
// a bar a bin, the series drawn over one another in their colours. The edges of the first and last bin are written
// under the bars in the field's unit. The legend lists every series (not only those with a menu) and clicks as a time
// series legend does: a name keeps that series, Ctrl or Cmd and the colour mark show or hide one.
export default function HistogramPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <HistogramBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <HistogramBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function HistogramBody({ panel, result, rowEnv, itemsFor, onVisible, onDirty }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('histogram-bar-menu')
  const empty = result.frames.length === 0
  const all = useMemo(() => (empty ? null : histogramOf(panel, result.frames)), [empty, panel, result.frames])
  // each series' overrides: a combined histogram is the first frame's
  const seriesFields = useMemo(() => (all?.series ?? []).map((_, i) => (result.frames[i] ? fieldFor(panel, result.frames[i], i) : {})), [all, panel, result.frames])
  const legendOff = useMemo(() => hiddenFrom(seriesFields, 'legend'), [seriesFields])
  const vizOff = useMemo(() => hiddenFrom(seriesFields, 'viz'), [seriesFields])
  const legend = useXYLegend((all?.series ?? []).map((s, i) => ({ name: s.name, labels: all?.series.length === result.frames.length ? result.frames[i]?.labels : undefined })), onVisible, legendOff, vizOff)
  const layout = legendLayoutOf(panel)
  // a combined histogram is one series of every frame's values
  const seriesValues = useMemo(() => {
    const frames = result.frames
    if (!all) return []
    if (all.series.length !== frames.length) return [{ values: frames.flatMap((f) => f.values as (number | null)[]) }]
    return frames.map((f) => ({ values: f.values as (number | null)[] }))
  }, [all, result.frames])
  const legendNums = useLegendNums(seriesValues, layout.calcs)
  const goneKey = [...legend.gone].join(',')
  const shownHist = useMemo(() => (all ? histWithout(all, new Set(goneKey === '' ? [] : goneKey.split(',').map(Number))) : null), [all, goneKey])
  if (!all || !shownHist) return null
  const { hist, kept } = shownHist
  const tipMode = tipModeOf(panel)
  const look = histLookOf(panel)
  const stack = histStackOf(hist, look.stacking)
  const field = fieldFor(panel, result.frames[0], 0)
  const bins = Math.max(0, all.edges.length - 1)
  const text = (v: number) => formattedText(formatField(v, field))
  if (bins === 0) return <p className="text-xs text-fg-neutral-muted" data-testid="histogram-empty">{t('dashboards.chart.histogramNone')}</p>
  // a bar belongs to one series unless the panel combined them; each series' ⋯ in the legend is the way by keyboard
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const menus = all.series.map((s, si) => {
    const frame = histogramFrame(panel, result.frames, si)
    return frame ? frameItems(itemsFor, frame, s.name, '', null, links) : NO_ITEMS
  })
  // an "all" tooltip lists every series of the bin: made for that mode only, once a bin
  const binLines = lazyLines(tipMode, (b) => [`${text(hist.edges[b])} - ${text(hist.edges[b + 1])}`, ...tipRows(panel, hist.series, (o) => o.counts[b]).map((o) => `${o.name} · ${o.counts[b]}`)])
  const showLegend = legendDrawn(layout, all.series.length - legendOff.size)
  // switch axes: the bars stand in the plot of 100 by 100 units, with ticks and grid lines; without it, as before
  const axesOn = drawOf(panel).axes === true
  const unit = axesOn ? 100 / bins : W
  const plotWidth = bins * unit
  const count = (v: number) => (look.stacking === 'percent' ? formattedText(formatField(v, { unit: 'percent' })) : String(v))
  const step = Math.ceil(bins / 5)
  const edges = all.edges.flatMap((_, i) => (i % step === 0 ? [i] : []))
  const bars = hist.series.map((s, si) => s.counts.map((n, b) => {
    if (!(n > 0 && stack.max > 0)) return null
    const span = stack.spans[si][b]
    const full = kept[si]
    const frame = histogramFrame(panel, result.frames, full)
    const clickable = !!frame && itemCount(menus[full]) > 0
    const header = `${s.name} · ${text(hist.edges[b])} - ${text(hist.edges[b + 1])} · ${n}`
    const title = tipText(tipMode, header, binLines(b))
    const base = look.fillOpacity !== null ? look.fillOpacity / 100 : hist.series.length > 1 && look.stacking === 'none' ? 0.55 : 0.9
    const outline = look.lineWidth === null ? {} : { stroke: tokenColor(s.token), strokeWidth: look.lineWidth, strokeOpacity: legend.opacityOf(full), vectorEffect: 'non-scaling-stroke' as const }
    return (
      <rect key={`${full}-${b}`} x={b * unit + unit * 0.05} y={H - (span.to / stack.max) * H} width={unit * 0.9} height={((span.to - span.from) / stack.max) * H} fillOpacity={base * legend.opacityOf(full)} {...outline} style={clickable ? { fill: tokenColor(s.token), cursor: 'pointer' } : { fill: tokenColor(s.token) }} data-testid="histogram-bar" data-count={n}
        {...(clickable && frame ? { onClick: (e: { clientX: number; clientY: number }) => click.show(e, () => frameItems(itemsFor, frame, s.name, String(n), n, links), header), 'data-menu': 'bar' } : {})}>
        {title !== null && <title>{title}</title>}
      </rect>
    )
  }))
  const ariaLabel = t('dashboards.chart.histogram', { bins, from: text(hist.edges[0]), to: text(hist.edges[bins]) })
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="histogram-panel" data-bins={bins}>
      <div className={`flex min-h-0 flex-1 gap-1 ${showLegend && layout.right ? 'flex-row' : 'flex-col'}`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
      {axesOn ? (
        <YAxisContext.Provider value={axisLookOf(panel)}>
          <PlotArea testId="histogram-axes" label={ariaLabel} yTop={count(stack.max)} yBottom={count(0)} xLeft={text(all.edges[0])} xRight={text(all.edges[bins])}
            ticks={{ y: yTicksOf(niceTicks(0, stack.max, 5, look.stacking !== 'percent'), 0, stack.max || 1, count), x: thinTicks(xTicksOf(edges, 0, bins, (i) => text(all.edges[i]))) }}>
            {bars}
          </PlotArea>
        </YAxisContext.Provider>
      ) : (
        <>
          <svg viewBox={`0 0 ${plotWidth} ${H}`} preserveAspectRatio="none" className="min-h-0 flex-1" role="img" aria-label={ariaLabel}>
            {bars}
          </svg>
          <div className="flex justify-between text-xs text-fg-neutral-muted tabular-nums" aria-hidden>
            <span>{text(all.edges[0])}</span>
            <span>{text(all.edges[bins])}</span>
          </div>
        </>
      )}
      </div>
      {showLegend && (
        <LegendList
          entries={all.series.map((s, si) => ({ name: s.name, token: s.token, labels: all.series.length === result.frames.length ? result.frames[si]?.labels : undefined, items: itemCount(menus[si]) > 0 ? menus[si] : undefined, cols: legendColsOf(legendNums[si] ?? [], field) }))}
          off={legendOff}
          pick={legend}
          layout={layout}
          heads={layout.calcs.map((c) => calcHeadOf(t, c))}
          prefix="histogram"
          menuTestId="histogram-row-menu"
          // three rows and a peek of the fourth (the ⋯ stand 4px out of their row, so the box has 4px padding above and below): past that the legend scrolls inside itself (every ⋯ stays one Tab stop, and the focus brings it into view) so the bars keep their height
          listClass="max-h-[4.5rem] shrink-0 overflow-y-auto py-1"
          onDirty={onDirty}
        />
      )}
      </div>
      {click.menu}
      <span className="sr-only" data-testid="histogram-summary">{t('dashboards.chart.histogramParts', { bins, count: all.series.length, max: all.max })}</span>
    </div>
  )
}
