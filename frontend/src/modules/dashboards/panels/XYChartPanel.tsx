import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { formatField, formattedText, isPositionMode, tokenColor } from '../format'
import type { FieldConfig } from '../model'
import { drawOf, fieldFor, rangeOf, valueColouring, valueToken, type PanelProps } from './common'
import { tooltipOf } from './timeseries'
import { extentOf, sizeScale, xyLookFor, xySeries } from './xy'
import XYPlot from './XYPlot'
import XYMarks from './XYMarks'
import XYNotes from './XYNotes'
import type { ProbePoint, ProbeText } from './plotProbe'
import { niceTicks, place, thinTicks, xTicksOf, yTicksOf } from './plotMath'
import { axisLookOf, YAxisContext } from './yAxisLook'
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
  const legendNames = series.map((s) => ({ name: s.label ?? fieldFor(panel, s.frame, result.frames.indexOf(s.frame)).name, labels: s.frame.labels }))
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
  const fields = series.map((s) => {
    const field = fieldFor(panel, s.frame, result.frames.indexOf(s.frame))
    return s.label ? { ...field, name: s.label } : field
  })
  // a series the legend hides, or the panel settings hide from the drawing, is not drawn and the axes fit the others
  const shownSeries = series.filter((_, i) => !legend.gone.has(i))
  const xe = extentOf(shownSeries.flatMap((s) => s.points.map((p) => p.x)))
  const ye = extentOf(shownSeries.flatMap((s) => s.points.map((p) => p.y)),panel.fieldDefaults?.min, panel.fieldDefaults?.max)
  const text = (v: number, field: FieldConfig | undefined) => formattedText(formatField(v, field))
  // each series' console resources and data links, with its last point as its value
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const itemsOf = (i: number): ValueItems => {
    const last = series[i].points[series[i].points.length - 1]?.y ?? null
    return itemsFor(seriesLinkRow(fields[i].name, series[i].frame.labels, last === null ? '' : text(last, fields[i]), last), series[i].frame.labels, links)
  }
  const legendItems = series.map((_, i) => itemsOf(i))
  // every point is readable under the pointer, and a click on one opens the menu of its series
  const probePoints: ProbePoint[] = series.flatMap((s, i) => (looks[i].hideTooltip || looks[i].hideViz || legend.hidden.has(i) ? [] : s.points).map((p) => ({ s: i, x: place(p.x, xe.min, xe.max, false), y: place(p.y, ye.min, ye.max, true), vx: p.x, vy: p.y })))
  // worked out for the point the pointer is on, not for every point drawn
  const describe = (p: ProbePoint): ProbeText => ({ label: t('dashboards.chart.pointRead', { name: fields[p.s].name, value: text(p.vy, fields[p.s]), at: `${series[p.s].xName ?? xName} ${text(p.vx, xField)}` }) })
  // a point's size and colour follow the series the mapping names for them: the range is the one of all the values drawn
  const sizeValues = shownSeries.flatMap((s) => s.points.flatMap((p) => (p.size === undefined ? [] : [p.size])))
  const sizeOf = sizeValues.length > 0 ? sizeScale(panel, sizeValues) : undefined
  const panelColouring = valueColouring(panel, false)
  const tintOf = (i: number): ((v: number) => string) | undefined => {
    const frame = series[i].colorFrame
    if (!frame) return undefined
    const field = fieldFor(panel, frame, result.frames.indexOf(frame))
    // only a mode that runs along the value tints a point; with any other the point keeps its own series' colour
    const colouring = field.colouring ?? panelColouring
    if (colouring !== 'thresholds' && !(colouring && isPositionMode(colouring))) return undefined
    const { min, max } = rangeOf(field, frame.values)
    return (v) => valueToken(field, v, min, max, panelColouring)
  }
  // switch axes: ticks, grid lines and the y title, instead of the two ends
  const axesOn = drawOf(panel).axes === true
  const ticks = axesOn ? {
    y: yTicksOf(niceTicks(ye.min, ye.max), ye.min, ye.max, (v) => text(v, fields[0])),
    x: thinTicks(xTicksOf(niceTicks(xe.min, xe.max), xe.min, xe.max, (v) => text(v, xField))),
  } : undefined
  return (
    <>
    <div className="flex h-full min-h-0 flex-col gap-1">
    <div className="min-h-0 flex-1">
    <YAxisContext.Provider value={axesOn ? axisLookOf(panel) : undefined}>
    <XYPlot
      ticks={ticks}
      testId="xychart-panel"
      pick={legend}
      onDirty={onDirty}
      label={t('dashboards.chart.xy', { count: series.length, x: xName })}
      legend={fields.map((f, i) => ({ name: f.name, token: f.token, labels: series[i].frame.labels, items: legendItems[i], cols: legendColsOf(legendNums[i] ?? [], f) }))}
      heads={layout.calcs.map((c) => calcHeadOf(t, c))}
      layout={layout}
      off={legendOff}
      onPlotClick={series.length === 1 && !legend.hidden.has(0) && itemCount(legendItems[0]) > 0 ? (e) => click.show(e, () => itemsOf(0), fields[0].name) : undefined}
      probe={{ points: probePoints, describe, hideTip: tooltipOf(panel).mode === 'none', onPick: (e, p) => click.show(e, () => itemsOf(p.s), describe(p).label) }}
      yTop={text(ye.max, fields[0])}
      yBottom={text(ye.min, fields[0])}
      xLeft={text(xe.min, xField)}
      xRight={text(xe.max, xField)}
    >
      {series.map((s, i) => {
        if (legend.hidden.has(i)) return null
        const pts = s.points.map((p) => ({ x: place(p.x, xe.min, xe.max, false), y: place(p.y, ye.min, ye.max, true) }))
        const colour = tokenColor(fields[i].token)
        const look = looks[i]
        const tint = tintOf(i)
        const varied = look.points && s.points.some((p) => (sizeOf && p.size !== undefined) || (tint && p.tint !== undefined))
        // points of one size and colour are one path; a line stays one path in the series' colour
        const groups = new Map<string, { size: number; token: string; pts: typeof pts }>()
        if (varied) {
          s.points.forEach((p, k) => {
            const size = sizeOf && p.size !== undefined ? sizeOf(p.size) : look.size
            const token = tint && p.tint !== undefined ? tint(p.tint) : fields[i].token
            const key = `${size} ${token}`
            const group = groups.get(key) ?? { size, token, pts: [] }
            group.pts.push(pts[k])
            groups.set(key, group)
          })
        }
        return (
          <g key={`${s.name}-${i}`} data-testid="xychart-series" opacity={legend.opacityOf(i)} data-token={fields[i].token} data-points={pts.length}>
            {!look.hideViz && !varied && <XYMarks pts={pts} colour={colour} look={look} />}
            {!look.hideViz && varied && look.lines && <XYMarks pts={pts} colour={colour} look={{ ...look, points: false }} />}
            {!look.hideViz && [...groups.values()].map((g) => <XYMarks key={`${g.size} ${g.token}`} pts={g.pts} colour={tokenColor(g.token)} look={{ ...look, lines: false, size: g.size }} />)}
          </g>
        )
      })}
    </XYPlot>
    </YAxisContext.Provider>
    </div>
    <XYNotes pairs={pairs} />
    </div>
    {click.menu}
    </>
  )
}
