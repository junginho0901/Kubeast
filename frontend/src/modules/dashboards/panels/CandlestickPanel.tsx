import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { formatValue, formattedText, tokenColor } from '../format'
import { fieldFor, type PanelProps } from './common'
import { formatTime } from '../zoneTime'
import { hiddenFrom } from './seriesDraw'
import { candleLook, candleSlots, candlesOf, cutSpanSec, directionOf, extentOf, isUp, spread } from './xy'
import XYPlot from './XYPlot'
import { place } from './plotMath'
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

function CandlestickBody({ panel, result, fromMs, toMs, rowEnv, itemsFor, syncKey, onZoom, onVisible, onDirty }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('candlestick-candle-menu')
  const axis = useTimeAxisPointer({ syncKey, fromMs, toMs, onZoom })
  const look = candleLook(panel)
  const { candles: allCandles, fromRoles, folded } = useMemo(() => candlesOf(panel, result.frames, fromMs, toMs), [panel, result.frames, fromMs, toMs])
  const field = fieldFor(panel, result.frames[0] ?? { refId: 'A', name: '', labels: {}, times: [], values: [] }, 0)
  const series = candleFrame(panel, result.frames, fromRoles)
  const seriesField = series ? fieldFor(panel, series, Math.max(0, result.frames.indexOf(series))) : field
  // the legend's one entry is the candles' series: hidden, no candle or volume bar is drawn
  const legendOff = hiddenFrom([seriesField], 'legend')
  // hideFrom.viz leaves the candles out of the drawing, hideFrom.tooltip leaves out the title that reads each candle
  const vizOff = hiddenFrom([seriesField], 'viz')
  const tipOff = hiddenFrom([seriesField], 'tooltip').has(0)
  const legend = useXYLegend([{ name: seriesField.name, labels: series?.labels }], onVisible, legendOff, vizOff)
  const layout = legendLayoutOf(panel)
  const seriesValues = useMemo(() => [{ values: series?.values ?? [] }], [series])
  const legendNums = useLegendNums(seriesValues, layout.calcs)
  const candles = legend.gone.has(0) ? [] : allCandles
  const fieldColour = tokenColor(seriesField.token)
  const showVolume = look.mode !== 'candles' && candles.some((c) => c.volume !== undefined)
  const showCandles = look.mode !== 'volume'
  const prices = showCandles ? candles.flatMap((c) => [c.high, c.low]) : []
  const pe = extentOf(prices, panel.fieldDefaults?.min, panel.fieldDefaults?.max)
  const vmax = Math.max(1, spread(candles.map((c) => c.volume ?? 0)).max)
  const top = showVolume && showCandles ? 100 - VOLUME - 2 : 100
  // on the time axis the drag and the shared cursor read, not in the order they came
  const slots = candleSlots(candles, cutSpanSec(fromRoles, result.frames[0], fromMs, toMs), fromMs, toMs, folded === true)
  const text = (v: number) => formattedText(formatValue(v, field.unit, field.decimals))
  const py = (v: number) => (place(v, pe.min, pe.max, true) * top) / 100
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
    <XYPlot
      testId="candlestick-panel"
      pick={legend}
      onDirty={onDirty}
      legend={[{ name: seriesField.name, token: seriesField.token, labels: series?.labels, items: clickable ? legendItems : undefined, cols: legendColsOf(legendNums[0] ?? [], seriesField.unit, seriesField.decimals) }]}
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
            {!tipOff && <title>{t(c.volume !== undefined ? 'dashboards.chart.candleTitleVolume' : 'dashboards.chart.candleTitle', { time: formatTime(c.t * 1000), open: text(c.open), high: text(c.high), low: text(c.low), close: text(c.close), volume: c.volume })}</title>}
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
      {axis.frac !== null && <line x1={axis.frac * 100} x2={axis.frac * 100} y1={0} y2={100} className="stroke-fg-neutral-muted" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" data-testid="shared-cursor" />}
    </XYPlot>
    </div>
    {!fromRoles && result.frames.length > 1 && <p className="shrink-0 text-xs text-fg-neutral-muted" data-testid="candlestick-one-series">{t('dashboards.panel.candleOneSeries', { name: seriesField.name, count: result.frames.length - 1 })}</p>}
    </div>
    <DragBand selection={axis.selection} />
    {click.menu}
    </>
  )
}
