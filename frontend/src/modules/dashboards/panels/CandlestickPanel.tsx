import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import type { AnnotationKind } from '../annotations'
import { formatField, formattedText, tokenColor } from '../format'
import { drawOf, fieldFor, type PanelProps } from './common'
import { formatTime } from '../zoneTime'
import { hiddenFrom } from './seriesDraw'
import { candleLook, candleSlots, candlesOf, cutSpanSec, directionOf, extentOf, extraFrames, isUp, MAX_EXTRA_LINES, MAX_POINTS, spread, strideKeepingHoles, type Candle, type XYSeries } from './xy'
import type { Frame } from '../queries'
import { tipModeOf, tipRows } from './distribution'
import XYPlot from './XYPlot'
import { linePath, niceTicks, place, yTicksOf } from './plotMath'
import { axisLookOf, YAxisContext } from './yAxisLook'
import { candleFrame, frameItems } from './chartMenus'
import { useClickMenu } from './useClickMenu'
import { useXYLegend } from './useXYLegend'
import { calcHeadOf, legendColsOf } from './legendCols'
import { legendLayoutOf } from './legendLayout'
import { useLegendNums } from './useLegendNums'
import WithValueLinks from './WithValueLinks'
import { useTimeAxisPointer } from './useTimeAxisPointer'
import DragBand from './DragBand'
import { itemCount, NO_ITEMS, NO_VALUE_LINKS, type ItemsFor, type ValueItems } from './valueItems'

// The colours of the marks, as the time series panel draws them.
const MARK_COLOUR: Record<AnnotationKind, string> = { rollout: tokenColor('state-info'), warning: tokenColor('state-warn'), event: 'var(--color-slate-400)', query: 'var(--color-primary-400)', note: tokenColor('state-ok'), grafana: 'var(--color-primary-400)' }

const NO_CANDLES: Candle[] = []

// The last value a series has inside each candle's span (a cut span's own length, else up to the next candle); a null is
// no sample. One walk over the series, whose times run forward.
function valuesByCandle(frame: Frame, candles: readonly Candle[], cutSec: number | null): (number | null)[] {
  const out = candles.map((): number | null => null)
  let i = 0
  for (let j = 0; j < frame.times.length && i < candles.length; j++) {
    const time = frame.times[j]
    while (i < candles.length && time >= (cutSec !== null ? candles[i].t + cutSec : (candles[i + 1]?.t ?? Infinity))) i++
    const value = frame.values[j]
    if (i < candles.length && time >= candles[i].t && value !== null) out[i] = value
  }
  return out
}

// The share of the plot the volume bars take, when they are drawn.
const VOLUME = 22

// A candlestick panel: one candle a span of the range with its open, close, high and low. A candle that closed at or above
// where it opened (or above the last close, by colorStrategy) is hollow and one that closed lower is filled, so the
// direction is told by the drawing and not by a colour — a state colour is for a state, and a rise is not one. With series
// named open, high, low and close (or named by the options) a candle is one sample time of them; with any other answer the
// first series is cut into equal spans.
export default function CandlestickPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <CandlestickBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <CandlestickBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function CandlestickBody({ panel, result, fromMs, toMs, rowEnv, itemsFor, syncKey, onZoom, annotations, onVisible, onDirty }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('candlestick-candle-menu')
  const axis = useTimeAxisPointer({ syncKey, fromMs, toMs, onZoom })
  const look = candleLook(panel)
  const { candles: allCandles, fromRoles, folded } = useMemo(() => candlesOf(panel, result.frames, fromMs, toMs), [panel, result.frames, fromMs, toMs])
  const field = fieldFor(panel, result.frames[0] ?? { refId: 'A', name: '', labels: {}, times: [], values: [] }, 0)
  const series = candleFrame(panel, result.frames, fromRoles)
  const seriesField = series ? fieldFor(panel, series, Math.max(0, result.frames.indexOf(series))) : field
  // the legend's one entry is the candles' series: hidden, no candle or volume bar is drawn
  // includeAllFields: the series that are no candle's are lines; their legend entries follow the candles'
  const allExtras = useMemo(() => (look.includeAll ? extraFrames(panel, result.frames, fromRoles) : []), [look.includeAll, panel, result.frames, fromRoles])
  const extras = useMemo(() => allExtras.slice(0, MAX_EXTRA_LINES), [allExtras])
  const extraFields = extras.map((f) => fieldFor(panel, f, result.frames.indexOf(f)))
  const allFields = [seriesField, ...extraFields]
  const legendOff = hiddenFrom(allFields, 'legend')
  // hideFrom.viz leaves the candles out of the drawing, hideFrom.tooltip leaves out the title that reads each candle
  const vizOff = hiddenFrom(allFields, 'viz')
  const tipHidden = hiddenFrom(allFields, 'tooltip')
  const tipOff = tipHidden.has(0)
  const legend = useXYLegend(allFields.map((f, i) => ({ name: f.name, labels: i === 0 ? series?.labels : extras[i - 1].labels })), onVisible, legendOff, vizOff)
  const layout = legendLayoutOf(panel)
  const seriesValues = useMemo(() => [{ values: series?.values ?? [] }, ...extras.map((f) => ({ values: f.values }))], [series, extras])
  const legendNums = useLegendNums(seriesValues, layout.calcs)
  const candles = legend.gone.has(0) ? NO_CANDLES : allCandles
  const fieldColour = tokenColor(seriesField.token)
  const showVolume = look.mode !== 'candles' && candles.some((c) => c.volume !== undefined)
  const showCandles = look.mode !== 'volume'
  // the lines of includeAllFields, along the same time axis, on the price axis
  const fromSec = fromMs / 1000
  const rangeSec = Math.max(1, (toMs - fromMs) / 1000)
  // sifted and thinned once, not at every move of the shared cursor, which draws this body again
  const goneKey = [...legend.gone].join(',')
  const lines = useMemo(() => {
    const gone = new Set(goneKey === '' ? [] : goneKey.split(',').map(Number))
    return extras.map((f, k) => ({ i: k + 1, points: showCandles && !gone.has(k + 1) ? strideKeepingHoles(f.times.reduce<XYSeries['points']>((out, time, j) => {
      const v = f.values[j]
      if (v !== null && Number.isFinite(v) && time >= fromSec && time <= fromSec + rangeSec) out.push({ x: time, y: v, ...(j > 0 && f.values[j - 1] === null ? { gapBefore: true as const } : {}) })
      return out
    }, []), MAX_POINTS) : [] }))
  }, [extras, showCandles, goneKey, fromSec, rangeSec])
  const prices = showCandles ? [...candles.flatMap((c) => [c.high, c.low]), ...lines.flatMap((l) => l.points.map((p) => p.y))] : []
  const pe = extentOf(prices, panel.fieldDefaults?.min, panel.fieldDefaults?.max)
  const vmax = Math.max(1, spread(candles.map((c) => c.volume ?? 0)).max)
  const top = showVolume && showCandles ? 100 - VOLUME - 2 : 100
  // on the time axis the drag and the shared cursor read, not in the order they came
  const cutSec = cutSpanSec(fromRoles, result.frames[0], fromMs, toMs)
  const slots = candleSlots(candles, cutSec, fromMs, toMs, folded === true)
  const text = (v: number) => formattedText(formatField(v, field))
  const py = (v: number) => (place(v, pe.min, pe.max, true) * top) / 100
  // the tooltip: none writes no title; all adds the lines' values of the candle's time
  const tipMode = tipModeOf(panel)
  const readsLines = tipMode === 'multi' && extras.length > 0
  const tipValues = useMemo(() => (readsLines ? extras.map((f) => valuesByCandle(f, candles, cutSec)) : []), [readsLines, extras, candles, cutSec])
  const tipLines = (candle: number): string => {
    const rows = tipValues.flatMap((values, k) => {
      const value = values[candle]
      const of = extraFields[k]
      if (value === null || legend.gone.has(k + 1) || tipHidden.has(k + 1)) return []
      return [{ name: of.name, value, text: formattedText(formatField(value, of)) }]
    })
    return tipRows(panel, rows, (r) => r.value).map((r) => `\n${r.name}: ${r.text}`).join('')
  }
  // switch axes: ticks, grid lines and the y title; switch marks: the dashboard's notes, rollouts and events along the time axis
  const axesOn = drawOf(panel).axes === true
  const ticks = axesOn ? {
    ...(showCandles ? { y: yTicksOf(niceTicks(pe.min, pe.max), pe.min, pe.max, text).map((k) => ({ at: (k.at * top) / 100, text: k.text })) } : {}),
  } : undefined
  const marks = drawOf(panel).marks === true ? (annotations ?? []) : []
  const ups = allCandles.filter((c, i) => isUp(c, allCandles[i - 1], look.strategy)).length
  // every candle is of one series: its items come from that series' labels and the field's links, worked out at the click
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const seriesItems = (value: number | null, shown: string, timeMs?: number): ValueItems => (series ? frameItems(itemsFor, series, seriesField.name, shown, value, links, timeMs) : NO_ITEMS)
  const legendItems = seriesItems(null, '')
  const clickable = itemCount(legendItems) > 0
  return (
    <>
    <div className="flex h-full min-h-0 flex-col gap-1">
    <div className="min-h-0 flex-1" {...axis.handlers}>
    <YAxisContext.Provider value={axesOn ? axisLookOf(panel) : undefined}>
    <XYPlot
      ticks={ticks}
      testId="candlestick-panel"
      pick={legend}
      onDirty={onDirty}
      legend={allFields.map((f, i) => ({ name: f.name, token: f.token, labels: i === 0 ? series?.labels : extras[i - 1].labels, items: i === 0 && clickable ? legendItems : undefined, cols: legendColsOf(legendNums[i] ?? [], f) }))}
      heads={layout.calcs.map((c) => calcHeadOf(t, c))}
      layout={layout}
      off={legendOff}
      label={t('dashboards.chart.candles', { count: allCandles.length, up: ups, down: allCandles.length - ups })}
      yTop={showCandles ? text(pe.max) : ''}
      yBottom={showCandles ? text(pe.min) : ''}
      xLeft={formatTime(fromMs)}
      xRight={formatTime(toMs)}
    >
      {candles.map((c, i) => {
        const up = isUp(c, candles[i - 1], look.strategy)
        // two channels: the colour follows the strategy's direction (Grafana's up, down and flat colours when the panel has them), the fill follows open against close
        const named = look.colors[directionOf(c, candles[i - 1], look.strategy)]
        const colour = named ? tokenColor(named) : fieldColour
        const hollow = c.close >= c.open
        const { cx, w: slot } = slots[i]
        const half = slot * 0.3
        return (
          <g key={c.t} data-testid="candle" data-up={up} data-hollow={hollow} data-open={c.open} data-close={c.close} data-high={c.high} data-low={c.low}>
            {!tipOff && tipMode !== 'none' && <title>{t(c.volume !== undefined ? 'dashboards.chart.candleTitleVolume' : 'dashboards.chart.candleTitle', { time: formatTime(c.t * 1000), open: text(c.open), high: text(c.high), low: text(c.low), close: text(c.close), volume: c.volume }) + (readsLines ? tipLines(i) : '')}</title>}
            {showVolume && c.volume !== undefined && (
              <rect x={cx - half} width={half * 2} y={100 - (c.volume / vmax) * VOLUME} height={(c.volume / vmax) * VOLUME} fill={colour} fillOpacity={0.35} className="forced-color-adjust-none" />
            )}
            {showCandles && look.style === 'candles' && (
              <>
                <line x1={cx} x2={cx} y1={py(c.high)} y2={py(c.low)} stroke={colour} strokeWidth={1.5} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" />
                <rect x={cx - half} width={half * 2} y={Math.min(py(c.open), py(c.close))} height={Math.max(0.4, Math.abs(py(c.open) - py(c.close)))} fill={hollow ? 'none' : colour} stroke={colour} strokeWidth={1.5} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" />
              </>
            )}
            {showCandles && look.style === 'ohlcbars' && (
              <path d={`M${cx} ${py(c.high)}V${py(c.low)}M${cx - half} ${py(c.open)}H${cx}M${cx} ${py(c.close)}H${cx + half}`} fill="none" stroke={colour} strokeWidth={hollow ? 1.5 : 2.5} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" />
            )}
            {clickable && (
              <rect x={cx - slot / 2} width={slot} y={0} height={100} fill="transparent" style={{ cursor: 'pointer' }} data-menu="candle"
                onClick={(e) => click.show(e, () => seriesItems(c.close, text(c.close), c.t * 1000), `${formatTime(c.t * 1000)} · ${text(c.close)}`)} />
            )}
          </g>
        )
      })}
      {lines.map((l) => {
        if (l.points.length === 0) return null
        const drawnAs = extraFields[l.i - 1]
        const runs: XYSeries['points'][] = []
        for (const p of l.points) {
          if (runs.length === 0 || p.gapBefore) runs.push([])
          runs[runs.length - 1].push(p)
        }
        return <path key={`${l.i}-${drawnAs.name}`} d={runs.map((r) => linePath(r.map((p) => ({ x: place(p.x, fromSec, fromSec + rangeSec, false), y: py(p.y) })))).join('')} fill="none" stroke={tokenColor(drawnAs.token)} strokeOpacity={legend.opacityOf(l.i)} strokeWidth={1.5} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" data-testid="candle-extra-line" />
      })}
      {marks.map((m, i) => {
        const x = place(m.t, fromSec, fromSec + rangeSec, false)
        const end = m.tEnd !== undefined && m.tEnd > m.t ? place(m.tEnd, fromSec, fromSec + rangeSec, false) : null
        const inside = m.t >= fromSec && m.t <= fromSec + rangeSec
        const colour = MARK_COLOUR[m.kind]
        return (
          <g key={`${m.t}-${i}`} data-testid="candle-mark" data-kind={m.kind}>
            <title>{m.text}</title>
            {end !== null && end > x && <rect x={x} width={end - x} y={0} height={100} fill={colour} fillOpacity={0.15} className="forced-color-adjust-none" />}
            {inside && <line x1={x} x2={x} y1={0} y2={100} stroke={colour} strokeWidth={1} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" />}
          </g>
        )
      })}
      {axis.frac !== null && <line x1={axis.frac * 100} x2={axis.frac * 100} y1={0} y2={100} className="stroke-fg-neutral-muted" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" data-testid="shared-cursor" />}
    </XYPlot>
    </YAxisContext.Provider>
    </div>
    {marks.length > 0 && <span className="sr-only">{t('dashboards.annotations.summary', { count: marks.length, latest: marks[marks.length - 1].text })}</span>}
    {allExtras.length > extras.length && <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="candlestick-lines-cut">{t('dashboards.panel.candleLinesCut', { shown: extras.length, count: allExtras.length })}</p>}
    {!look.includeAll && !fromRoles && result.frames.length > 1 && <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="candlestick-one-series">{t('dashboards.panel.candleOneSeries', { name: seriesField.name, count: result.frames.length - 1 })}</p>}
    </div>
    <DragBand selection={axis.selection} />
    {click.menu}
    </>
  )
}
