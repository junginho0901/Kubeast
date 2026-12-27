import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { formatValue, formattedText, tokenColor } from '../format'
import { fieldFor, seriesCustom, type PanelProps } from './common'
import { axisGroupsOf, belowIndex, customOf, thresholdBounds, thresholdsShownOf, tooltipOf, type Custom } from './timeseries'
import { formatTime } from '../zoneTime'
import { hiddenFrom, percentBands, stackPlanOf } from './seriesDraw'
import { extentOf, spread, xAscending, xySeries } from './xy'
import XYPlot from './XYPlot'
import XYNotes from './XYNotes'
import { PlotOverlayContext, YAxisContext, type YAxisLook } from './yAxisLook'
import BarValueLabels from './BarValueLabels'
import type { ProbePoint, ProbeText } from './plotProbe'
import { dotsPath, place } from './plotMath'
import { areaPath, bandPath, barBox, cutNonPositive, drawnSeries, drawnYs, runsOf, scaleMapper, shapedPath, smallestStep, stackBases, trendLookOf, yRangeOf, type BarValue } from './trendLook'
import { seriesLinkRow } from './dataLinks'
import { useClickMenu } from './useClickMenu'
import { useXYLegend } from './useXYLegend'
import { calcHeadOf, legendColsOf } from './legendCols'
import { legendLayoutOf } from './legendLayout'
import { useLegendNums } from './useLegendNums'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor, type ValueItems } from './valueItems'

// A trend panel: lines like a time series, but along another series' values (the one the panel's xField names, else the
// first) instead of time, ordered by that axis. With one series the axis is time. It draws what the queries gave; the
// two axes pair samples by their time, so no query is added.
export default function TrendPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <TrendBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <TrendBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function TrendBody({ panel, result, rowEnv, itemsFor, onVisible, onDirty }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('trend-plot-menu')
  const pairs = useMemo(() => xySeries(panel, result.frames), [panel, result.frames])
  const { xName, series, byTime } = pairs
  const xField = result.frames.length > 1 ? fieldFor(panel, result.frames[Math.max(0, result.frames.findIndex((f) => f.name === xName))], 0) : undefined
  const fields = useMemo(() => series.map((s) => fieldFor(panel, s.frame, result.frames.indexOf(s.frame))), [panel, series, result.frames])
  const legendOff = hiddenFrom(fields, 'legend')
  // the series an override's hideFrom leaves out of the drawing (viz) and out of the readouts (tooltip)
  const vizOff = hiddenFrom(fields, 'viz')
  const tipOff = hiddenFrom(fields, 'tooltip')
  const legend = useXYLegend(series.map((s, i) => ({ name: fields[i].name, labels: s.frame.labels })), onVisible, legendOff, vizOff)
  const layout = legendLayoutOf(panel)
  const seriesValues = useMemo(() => series.map((s) => ({ values: s.points.map((p) => p.y) })), [series])
  const legendNums = useLegendNums(seriesValues, layout.calcs)
  // a series the legend hides, or the panel settings hide from the drawing, is not drawn and the axes fit the others
  const shownSeries = series.filter((_, i) => !legend.gone.has(i))
  const xs = shownSeries.flatMap((s) => s.points.map((p) => p.x))
  const xe = extentOf(xs)
  // each series draws as the panel's draw settings say with the ones an override set for it on top (trendLook.ts holds what is read);
  // the first series' settings are the axis' (as the time series' first axis), and a series' transform and the stacking move what is drawn
  const customs = useMemo(() => fields.map((f) => seriesCustom(panel, f)), [panel, fields])
  const custom0: Custom = customs[0] ?? {}
  const plan = useMemo(() => stackPlanOf(fields, custom0.stacking), [fields, custom0.stacking])
  // as the time series, a series' transform is its override's (the panel's own default is not read)
  const drawn = useMemo(() => {
    const tops = drawnYs(series, fields.map((f) => f.over?.transform), plan, legend.gone)
    return drawnSeries(series, tops, stackBases(series, tops, plan, legend.gone))
  }, [series, fields, plan, legend.gone])
  const lookOf = (i: number) => trendLookOf(customs[i])
  const mode = plan[0]?.mode ?? 'none'
  // the thresholds the first series' field has, drawn as the time series' option asks; a first axis reaches them so a drawn line is never off the graph
  const shownThresholds = thresholdsShownOf(custom0)
  // the y axes the series need, by the time series' rule (axisGroupsOf): one for each unit and side, the first unit on the left and the next ones on the right
  // unless an override says otherwise; each is read on a scale of its own, and the first two have their words beside the plot
  const groups = useMemo(() => axisGroupsOf(fields, customOf(panel)), [fields, panel])
  const groupIdx = useMemo(() => fields.map((_, i) => Math.max(0, groups.findIndex((g) => g.members.includes(i)))), [fields, groups])
  const groupOf = (i: number) => groupIdx[i]
  // percentage steps are read against the field's min and max, and where it has none against those of all the series drawn (Grafana's standard options)
  const bands = useMemo(() => {
    if (shownThresholds === 'off') return []
    const all = spread(drawn.filter((_, i) => !legend.gone.has(i)).flatMap((s) => s.points.map((p) => p.y)))
    return percentBands(fields[0]?.thresholds, fields[0]?.min ?? null, fields[0]?.max ?? null, all)
  }, [shownThresholds, drawn, fields, legend.gone])
  const reach = useMemo(() => thresholdBounds(bands), [bands])
  const ranges = useMemo(() => groups.map((g, n) => {
    const c = g.custom
    const lead = fields[g.members[0]]
    const own = g.members.filter((i) => !legend.gone.has(i)).flatMap((i) => drawn[i].points.map((p) => p.y))
    return yRangeOf({
      values: own,
      hardMin: mode === 'percent' ? 0 : lead?.min,
      hardMax: mode === 'percent' ? 100 : lead?.max,
      softMin: n === 0 && reach ? (c.axisSoftMin === undefined ? reach.lo : Math.min(c.axisSoftMin, reach.lo)) : c.axisSoftMin,
      softMax: n === 0 && reach ? (c.axisSoftMax === undefined ? reach.hi : Math.max(c.axisSoftMax, reach.hi)) : c.axisSoftMax,
      centered: c.axisCenteredZero === true,
      log: c.scaleDistribution?.type === 'log',
    })
  }), [groups, fields, drawn, legend.gone, mode, reach])
  const maps = useMemo(() => groups.map((g) => scaleMapper(g.custom.scaleDistribution)), [groups])
  const pys = useMemo(() => ranges.map((r, g) => (v: number) => place(maps[g](v), maps[g](r.min), maps[g](r.max), true)), [ranges, maps])
  const logs = useMemo(() => groups.map((g) => g.custom.scaleDistribution?.type === 'log'), [groups])
  const ye = ranges[0]
  // the thresholds and the words of the first axis are the first group's
  const py = pys[0]
  const at = (v: number, unit: string | undefined, decimals: number | null | undefined) => formattedText(formatValue(v, unit, decimals))
  const g0 = groups[0]
  const g1 = groups[1]
  const axis: YAxisLook = {
    placement: g0.side === 'left' ? undefined : g0.side,
    label: g0.custom.axisLabel || undefined,
    width: typeof g0.custom.axisWidth === 'number' && g0.custom.axisWidth > 0 ? g0.custom.axisWidth : undefined,
    grid: g0.custom.axisGridShow === false ? false : undefined,
    border: g0.custom.axisBorderShow === true,
    colour: g0.custom.axisColorMode === 'series' && fields[g0.members[0]] ? tokenColor(fields[g0.members[0]].token) : undefined,
    second: g1 && ranges[1] ? {
      top: at(ranges[1].max, g1.unit, fields[g1.members[0]]?.decimals),
      bottom: at(ranges[1].min, g1.unit, fields[g1.members[0]]?.decimals),
      side: g1.side,
      label: g1.custom.axisLabel || undefined,
      width: typeof g1.custom.axisWidth === 'number' && g1.custom.axisWidth > 0 ? g1.custom.axisWidth : undefined,
      border: g1.custom.axisBorderShow === true,
      colour: g1.custom.axisColorMode === 'series' && fields[g1.members[0]] ? tokenColor(fields[g1.members[0]].token) : undefined,
    } : undefined,
  }
  // each series' console resources and data links, with its last point as its value
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const itemsOf = (i: number): ValueItems => {
    const last = series[i].points[series[i].points.length - 1]?.y ?? null
    return itemsFor(seriesLinkRow(fields[i].name, series[i].frame.labels, last === null ? '' : at(last, fields[i].unit, fields[i].decimals), last), series[i].frame.labels, links)
  }
  const legendItems = series.map((_, i) => itemsOf(i))
  // Grafana wants the x field to rise; the lines are drawn ordered by it either way, and the panel says when it did not
  const ascending = byTime || xAscending(result.frames.find((f) => f.name === xName) ?? result.frames[0])
  const xText = (v: number) => (byTime ? formatTime(v * 1000) : at(v, xField?.unit, xField?.decimals))
  // every point is readable under the pointer, and a click on one opens the menu of its series
  // the panel's tooltip mode: All reads every series at the point's place across, Single the point alone, Hidden none
  const tipMode = tooltipOf(panel).mode
  const read = (i: number, p: { x: number; y: number }) => t('dashboards.chart.pointRead', { name: fields[i].name, value: at(p.y, fields[i].unit, fields[i].decimals), at: xText(p.x) })
  // worked out for the point the pointer is on, not for every point drawn
  const describe = (p: ProbePoint): ProbeText => {
    const label = read(p.s, { x: p.vx, y: p.vy })
    if (tipMode !== 'multi') return { label }
    return { label, tip: series.flatMap((o, k) => { if (legend.gone.has(k) || tipOff.has(k)) return []; const q = o.points.find((r) => r.x === p.vx); return q ? [read(k, q)] : [] }).join('\n') }
  }
  // the pointer finds a point where it is drawn (stacked, transformed) and reads the series' own value there
  const px = (v: number) => place(v, xe.min, xe.max, false)
  const probePoints: ProbePoint[] = series.flatMap((s, i) => (legend.gone.has(i) || tipOff.has(i) ? [] : s.points.flatMap((p, k) => (logs[groupOf(i)] && drawn[i].points[k].y <= 0 ? [] : [{ s: i, x: px(p.x), y: pys[groupOf(i)](drawn[i].points[k].y), vx: p.x, vy: p.y }]))))
  // a series filled down to another one (an override's custom.fillBelowTo): the area between the two lines where both have a point
  const belowAreas = fields.flatMap((f, i) => {
    const j = f.fillBelowTo ? belowIndex(fields, f) : -1
    if (j < 0 || j === i || legend.gone.has(i) || legend.gone.has(j)) return []
    const lower = new Map(drawn[j].points.map((p) => [p.x, p.y]))
    const both = drawn[i].points.filter((p) => lower.has(p.x))
    return [{ i, d: bandPath(both.map((p) => ({ x: px(p.x), y: pys[groupOf(i)](p.y) })), both.map((p) => ({ x: px(p.x), y: pys[groupOf(j)](lower.get(p.x) as number) }))) }]
  })
  // each drawn series in plot units: its runs (a stacked point also knows where its band starts, `by`; on a log axis a value at or below zero is a hole), its bar step and floor
  const placed = useMemo(() => series.map((_, i) => {
    const g = groupIdx[i]
    const pyS = pys[g]
    const place0 = (v: number) => place(v, xe.min, xe.max, false)
    const runs = runsOf(logs[g] ? cutNonPositive(drawn[i].points) : drawn[i].points, trendLookOf(customs[i]).spanNulls, byTime).map((run) => run.map((p) => ({ x: place0(p.x), y: pyS(p.y), v: p.y, by: p.base === undefined ? undefined : pyS(p.base) })))
    const pts = runs.flat()
    return { runs, pts, step: smallestStep(pts.map((p) => p.x)), floor: pyS(Math.min(Math.max(0, ranges[g].min), ranges[g].max)) }
  }), [series, groupIdx, pys, logs, drawn, customs, byTime, xe.min, xe.max, ranges])
  // the value above each bar (custom.showValues), as the time series writes it: bars that are not stacked, the series' own value in its unit
  const barValues: BarValue[] = mode !== 'none' ? [] : series.flatMap((_, i) => {
    const look = lookOf(i)
    if (legend.gone.has(i) || !look.bars || !look.showValues) return []
    return placed[i].pts.map((p, k) => {
      const box = barBox(p.x, placed[i].step, look)
      return { key: `${i}-${k}`, centre: box.left + box.width / 2, top: p.y, width: box.width, text: at(p.v, fields[i].unit, fields[i].decimals), below: p.v < 0 }
    })
  })
  // the plot takes the room the notice leaves it: a notice written after a plot that is as high as its panel ran out of the panel and over what is below it
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="trend-body">
    <div className="min-h-0 flex-1">
    <YAxisContext.Provider value={axis}>
    <PlotOverlayContext.Provider value={barValues.length > 0 ? <BarValueLabels items={barValues} /> : null}>
    <XYPlot
      testId="trend-panel"
      pick={legend}
      onDirty={onDirty}
      legend={fields.map((f, i) => ({ name: f.name, token: f.token, labels: series[i].frame.labels, items: legendItems[i], cols: legendColsOf(legendNums[i] ?? [], f.unit, f.decimals) }))}
      heads={layout.calcs.map((c) => calcHeadOf(t, c))}
      layout={layout}
      off={legendOff}
      onPlotClick={series.length === 1 && !legend.gone.has(0) && !tipOff.has(0) && itemCount(legendItems[0]) > 0 ? (e) => click.show(e, () => itemsOf(0), fields[0].name) : undefined}
      probe={{ points: probePoints, describe, hideTip: tipMode === 'none', onPick: (e, p) => click.show(e, () => itemsOf(p.s), describe(p).label) }}
      label={t('dashboards.chart.trend', { count: series.length, x: byTime ? t('dashboards.chart.time') : xName })}
      yTop={at(ye.max, fields[0]?.unit, fields[0]?.decimals)}
      yBottom={at(ye.min, fields[0]?.unit, fields[0]?.decimals)}
      xLeft={byTime ? formatTime(xe.min * 1000) : at(xe.min, xField?.unit, xField?.decimals)}
      xRight={byTime ? formatTime(xe.max * 1000) : at(xe.max, xField?.unit, xField?.decimals)}
    >
      {(shownThresholds === 'area' || shownThresholds === 'line+area') && bands.map((b, k) => {
        const top = b.to === null ? 0 : py(b.to)
        const bottom = b.from === null ? 100 : py(b.from)
        return top < bottom ? <rect key={`ta${k}`} x={0} y={top} width={100} height={bottom - top} fill={tokenColor(b.token)} fillOpacity={0.12} data-testid="trend-threshold-area" className="forced-color-adjust-none" /> : null
      })}
      {(shownThresholds === 'line' || shownThresholds === 'line+area') && bands.map((b, k) => (
        b.from === null || !(b.from >= ye.min && b.from <= ye.max) ? null : <line key={`tl${k}`} x1={0} x2={100} y1={py(b.from)} y2={py(b.from)} stroke={tokenColor(b.token)} strokeWidth={1} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" data-testid="trend-threshold-line" className="forced-color-adjust-none" />
      ))}
      {belowAreas.map((a) => <path key={`fb${a.i}`} d={a.d} fill={tokenColor(fields[a.i].token)} fillOpacity={0.3} stroke="none" data-testid="trend-fill-below" className="forced-color-adjust-none" />)}
      {series.map((s, i) => {
        if (legend.gone.has(i)) return null
        const look = lookOf(i)
        // a stacked point also knows where its band starts (`by`); on a log axis a value at or below zero is a hole
        const { runs, pts, step, floor } = placed[i]
        const colour = tokenColor(fields[i].token)
        return (
          <g key={`${s.name}-${i}`} data-testid="trend-line" opacity={legend.opacityOf(i)} data-token={fields[i].token} data-points={pts.length}>
            {look.bars && pts.map((p, k) => {
              const box = barBox(p.x, step, look)
              // a stacked bar stands on the one under it, not on the floor
              const from = p.by ?? floor
              return <rect key={k} x={box.left} width={box.width} y={Math.min(p.y, from)} height={Math.abs(from - p.y)} fill={colour} fillOpacity={0.85} data-testid="trend-bar" className="forced-color-adjust-none" />
            })}
            {!look.bars && !look.pointsOnly && look.fill > 0 && <path d={runs.map((r) => (r.every((p) => p.by !== undefined) ? bandPath(r, r.map((p) => ({ x: p.x, y: p.by as number }))) : areaPath(r, look.shape))).join('')} fill={colour} fillOpacity={look.fill} stroke="none" data-testid="trend-fill" className="forced-color-adjust-none" />}
            {!look.bars && !look.pointsOnly && <path d={runs.map((r) => shapedPath(r, look.shape)).join('')} fill="none" stroke={colour} strokeWidth={look.width} strokeLinejoin="round" strokeLinecap={look.dotted ? 'round' : undefined} strokeDasharray={look.dash} vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" data-testid="trend-path" />}
            {(look.pointsOnly || look.dots) &&<path d={dotsPath(pts)} fill="none" stroke={colour} strokeWidth={look.pointSize} strokeLinecap="round" vectorEffect="non-scaling-stroke" className="forced-color-adjust-none" />}
          </g>
        )
      })}
    </XYPlot>
    </PlotOverlayContext.Provider>
    </YAxisContext.Provider>
    </div>
    <XYNotes pairs={pairs} />
    {!ascending && <p className="shrink-0 text-xs text-fg-neutral-muted" role="status" data-testid="trend-not-ascending">{t('dashboards.panel.trendNotAscending', { x: xName })}</p>}
    {click.menu}
    </div>
  )
}
