import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { formatValue, formattedText, tokenColor } from '../format'
import { fieldFor, type PanelProps } from './common'
import { tooltipOf } from './timeseries'
import { extentOf, xyLookFor, xySeries } from './xy'
import XYPlot from './XYPlot'
import XYMarks from './XYMarks'
import XYNotes from './XYNotes'
import type { ProbePoint, ProbeText } from './plotProbe'
import { place } from './plotMath'
import { seriesLinkRow } from './dataLinks'
import { useClickMenu } from './useClickMenu'
import { useXYLegend } from './useXYLegend'
import { calcHeadOf, legendColsOf } from './legendCols'
import { legendLayoutOf } from './legendLayout'
import { useLegendNums } from './useLegendNums'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor, type ValueItems } from './valueItems'

// An XY chart panel: each series a set of points whose place across is the value of another series of the panel (the one
// the options name, else the first) at the same time and whose place up is its own, so two measures are read against each
// other. It draws what the queries gave and needs at least two series.
export default function XYChartPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <XYChartBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <XYChartBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function XYChartBody({ panel, result, rowEnv, itemsFor, onVisible, onDirty }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('xychart-plot-menu')
  const pairs = useMemo(() => xySeries(panel, result.frames), [panel, result.frames])
  const { xName, series, byTime } = pairs
  // each series' own draw options: the panel's custom field config with the overrides of that series on top
  const looks = series.map((s) => xyLookFor(panel, s.frame))
  const legendNames = series.map((s) => ({ name: fieldFor(panel, s.frame, result.frames.indexOf(s.frame)).name, labels: s.frame.labels }))
  const legendOff = new Set(looks.flatMap((l, i) => (l.hideLegend ? [i] : [])))
  const legend = useXYLegend(legendNames, onVisible, legendOff, new Set(looks.flatMap((l, i) => (l.hideViz ? [i] : []))))
  const layout = legendLayoutOf(panel)
  const seriesValues = useMemo(() => series.map((s) => ({ values: s.points.map((p) => p.y) })), [series])
  const legendNums = useLegendNums(seriesValues, layout.calcs)
  // along time there is no x series: of several clusters each gave one series alone
  if (result.frames.length < 2 || byTime) {
    return <p className="text-xs text-fg-neutral-muted" data-testid="xychart-needs-two">{t('dashboards.panel.xyNeedsTwo')}</p>
  }
  const xFrame = result.frames.find((f) => f.name === xName) ?? result.frames[0]
  const xField = fieldFor(panel, xFrame, 0)
  const fields = series.map((s) => fieldFor(panel, s.frame, result.frames.indexOf(s.frame)))
  // a series the legend hides, or the panel settings hide from the drawing, is not drawn and the axes fit the others
  const shownSeries = series.filter((_, i) => !legend.gone.has(i))
  const xe = extentOf(shownSeries.flatMap((s) => s.points.map((p) => p.x)))
  const ye = extentOf(shownSeries.flatMap((s) => s.points.map((p) => p.y)),panel.fieldDefaults?.min, panel.fieldDefaults?.max)
  const text = (v: number, unit?: string, decimals?: number | null) => formattedText(formatValue(v, unit, decimals))
  // each series' console resources and data links, with its last point as its value
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const itemsOf = (i: number): ValueItems => {
    const last = series[i].points[series[i].points.length - 1]?.y ?? null
    return itemsFor(seriesLinkRow(fields[i].name, series[i].frame.labels, last === null ? '' : text(last, fields[i].unit, fields[i].decimals), last), series[i].frame.labels, links)
  }
  const legendItems = series.map((_, i) => itemsOf(i))
  // every point is readable under the pointer, and a click on one opens the menu of its series
  const probePoints: ProbePoint[] = series.flatMap((s, i) => (looks[i].hideTooltip || looks[i].hideViz || legend.hidden.has(i) ? [] : s.points).map((p) => ({ s: i, x: place(p.x, xe.min, xe.max, false), y: place(p.y, ye.min, ye.max, true), vx: p.x, vy: p.y })))
  // worked out for the point the pointer is on, not for every point drawn
  const describe = (p: ProbePoint): ProbeText => ({ label: t('dashboards.chart.pointRead', { name: fields[p.s].name, value: text(p.vy, fields[p.s].unit, fields[p.s].decimals), at: `${xName} ${text(p.vx, xField.unit, xField.decimals)}` }) })
  return (
    <>
    <div className="flex h-full min-h-0 flex-col gap-1">
    <div className="min-h-0 flex-1">
    <XYPlot
      testId="xychart-panel"
      pick={legend}
      onDirty={onDirty}
      label={t('dashboards.chart.xy', { count: series.length, x: xName })}
      legend={fields.map((f, i) => ({ name: f.name, token: f.token, labels: series[i].frame.labels, items: legendItems[i], cols: legendColsOf(legendNums[i] ?? [], f.unit, f.decimals) }))}
      heads={layout.calcs.map((c) => calcHeadOf(t, c))}
      layout={layout}
      off={legendOff}
      onPlotClick={series.length === 1 && !legend.hidden.has(0) && itemCount(legendItems[0]) > 0 ? (e) => click.show(e, () => itemsOf(0), fields[0].name) : undefined}
      probe={{ points: probePoints, describe, hideTip: tooltipOf(panel).mode === 'none', onPick: (e, p) => click.show(e, () => itemsOf(p.s), describe(p).label) }}
      yTop={text(ye.max, fields[0]?.unit, fields[0]?.decimals)}
      yBottom={text(ye.min, fields[0]?.unit, fields[0]?.decimals)}
      xLeft={text(xe.min, xField.unit, xField.decimals)}
      xRight={text(xe.max, xField.unit, xField.decimals)}
    >
      {series.map((s, i) => {
        if (legend.hidden.has(i)) return null
        const pts = s.points.map((p) => ({ x: place(p.x, xe.min, xe.max, false), y: place(p.y, ye.min, ye.max, true) }))
        const colour = tokenColor(fields[i].token)
        return (
          <g key={`${s.name}-${i}`} data-testid="xychart-series" opacity={legend.opacityOf(i)} data-token={fields[i].token} data-points={pts.length}>
            {!looks[i].hideViz && <XYMarks pts={pts} colour={colour} look={looks[i]} />}
          </g>
        )
      })}
    </XYPlot>
    </div>
    <XYNotes pairs={pairs} />
    </div>
    {click.menu}
    </>
  )
}
