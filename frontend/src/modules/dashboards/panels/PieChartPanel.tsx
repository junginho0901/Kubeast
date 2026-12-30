import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { displayValue, tokenColor } from '../format'
import { optionsOf, type PanelProps } from './common'
import { selectConfigOf, seriesLinkRow } from './dataLinks'
import { followRowLink, oneClickOf } from './oneClick'
import { ValueMenu, type Anchor } from './ValueMenu'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor } from './valueItems'
import { PIE_LABEL_MIN_TURN, pieLabelFont, pieLabelPlan, pieLabelsFit, lazyLines, pieCutOf, pieLabelsKept,pieLabelsOf, pieLegendValuesOf, pieTotalOf, slicesOf, slicesWithout, tipModeOf, tipRows, tipText, type Slice } from './distribution'
import LegendList from './LegendList'
import { legendDrawn, legendLayoutOf } from './legendLayout'
import { hiddenFrom } from './seriesDraw'
import { useXYLegend } from './useXYLegend'
import ValuesCut from './ValuesCut'

const R = 40
const HOLE = R * 0.55
const NAME_MAX = 14

function arc(from: number, to: number, inner: number): string {
  const point = (turn: number, r: number) => `${(50 + r * Math.sin(turn * 2 * Math.PI)).toFixed(3)} ${(50 - r * Math.cos(turn * 2 * Math.PI)).toFixed(3)}`
  const large = to - from > 0.5 ? 1 : 0
  // a whole circle is two half arcs: one arc cannot start and end on the same point
  if (to - from >= 0.9999) {
    const ring = `M 50 ${50 - R} A ${R} ${R} 0 1 1 50 ${50 + R} A ${R} ${R} 0 1 1 50 ${50 - R}`
    return inner > 0 ? `${ring} M 50 ${50 - inner} A ${inner} ${inner} 0 1 0 50 ${50 + inner} A ${inner} ${inner} 0 1 0 50 ${50 - inner}` : `${ring} Z`
  }
  if (inner > 0) return `M ${point(from, R)} A ${R} ${R} 0 ${large} 1 ${point(to, R)} L ${point(to, inner)} A ${inner} ${inner} 0 ${large} 0 ${point(from, inner)} Z`
  return `M 50 50 L ${point(from, R)} A ${R} ${R} 0 ${large} 1 ${point(to, R)} Z`
}

// A pie chart panel: a slice a series with a positive value (reduced by reduceOptions, ordered by `sort`), pieType pie
// or donut. displayLabels (name, value, percent) are written on each slice that spans at least 0.3 radians, as Grafana
// does; with the legend hidden and none chosen, the name and share. The text is the ink colour with a halo of the page
// colour, so it reads on every slice colour in every colour mode (the pair "ink on the page"); slices too narrow for text
// are written under the chart when no legend names them. The legend beside the pie writes the names, and legend.values.
export default function PieChartPanel(props: PanelProps) {
  // the grants the menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <PieBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <PieBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function PieBody({ panel, result, rowEnv, itemsFor, onVisible, onDirty }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  // the menu a click on a slice opens (where a click does not set a variable)
  const [sliceMenu, setSliceMenu] = useState<{ slice: number; anchor: Anchor } | null>(null)
  const o = optionsOf(panel)
  const [drawing, setDrawing] = useState<SVGSVGElement | null>(null)
  const [px, setPx] = useState(0)
  const allSlices = useMemo(() => slicesOf(panel, result.frames), [panel, result.frames])
  // the legend: a click on a name hides the other slices from the drawing, and the shares are of the slices left
  const legendOff = useMemo(() => hiddenFrom(allSlices.map((s) => s.field), 'legend'), [allSlices])
  const vizOff = useMemo(() => hiddenFrom(allSlices.map((s) => s.field), 'viz'), [allSlices])
  const legend = useXYLegend(allSlices.map((s) => ({ name: s.name, labels: s.labels })), onVisible, legendOff, vizOff)
  // a pie's legend values are Value and Percent (legend.values), as Grafana's: no calculation columns
  const layout = { ...legendLayoutOf(panel, true), calcs: [] }
  const select = selectConfigOf(panel, rowEnv?.variableNames)
  const selected = select ? rowEnv?.current?.(select.variable) ?? [] : []
  const valueOf = (s: Slice): string | undefined => (select ? (select.column === 'name' ? s.name : s.labels[select.column]) : undefined)
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const allItems = allSlices.map((s) => itemsFor(seriesLinkRow(s.name, s.labels, displayValue(s.value, s.field).text, s.value), s.labels, links))
  const goneKey = [...legend.gone].join(',')
  const { slices, kept: shownAt } = useMemo(() => slicesWithout(allSlices, new Set(goneKey === '' ? [] : goneKey.split(',').map(Number))), [allSlices, goneKey])
  const sliceItems = shownAt.map((k) => allItems[k])
  const hasFrames = allSlices.length > 0
  useEffect(() => {
    const el = drawing
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setPx(Math.floor(Math.min(entry.contentRect.width, entry.contentRect.height))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [drawing, hasFrames])
  const donut = o.pieType === 'donut'
  const tipMode = tipModeOf(panel)
  // an "all" tooltip lists every slice: made for that mode only, once
  const sliceLines = lazyLines(tipMode, () => tipRows(panel, slices, (s) => s.value).map((s) => `${s.name} · ${displayValue(s.value, s.field).text} · ${s.percent.toFixed(1)}%`))
  const labels = pieLabelsOf(panel)
  const legendValues = pieLegendValuesOf(panel)
  const showLegend = legendDrawn(layout, allSlices.length - legendOff.size)
  if (allSlices.length === 0) return <p className="text-xs text-fg-neutral-muted" data-testid="piechart-empty">{t('dashboards.chart.pieNone')}</p>
  const written = labels.name || labels.value || labels.percent
  const parts = (s: Slice): string[] => [
    ...(labels.name ? [s.name.length > NAME_MAX ? `${s.name.slice(0, NAME_MAX - 1)}…` : s.name] : []),
    ...(labels.value ? [displayValue(s.value, s.field).text] : []),
    ...(labels.percent ? [`${s.percent.toFixed(1)}%`] : []),
  ]
  const legendCovers = showLegend && (!labels.value || legendValues.value) && (!labels.percent || legendValues.percent)
  const plan = pieLabelPlan(slices, written, pieLabelsFit(px), showLegend, legendCovers)
  const radius = donut ? (R + HOLE) / 2 : R * 0.65
  const fontSize = pieLabelFont(px)
  const showTotal = pieTotalOf(panel)
  const spot = (s: Slice) => {
    const mid = (s.from + s.to) / 2
    const lines = parts(s)
    return { x: 50 + radius * Math.sin(mid * 2 * Math.PI), y: 50 - radius * Math.cos(mid * 2 * Math.PI) - ((lines.length - 1) * fontSize * 0.57), lines }
  }
  // a label that would cover a neighbour's is left off the slice: the legend names it, else it is written under the pie
  const kept = new Set(pieLabelsKept(plan.onSlice.map((s) => {
    const { x, y, lines } = spot(s)
    return { x, y, w: Math.max(...lines.map((l) => l.length)) * fontSize * 0.55, h: lines.length * fontSize * 1.15 }
  })))
  const onSlice = plan.onSlice.filter((_, i) => kept.has(i))
  const wide = legendCovers ? plan.below : [...plan.below, ...plan.onSlice.filter((_, i) => !kept.has(i))]
  // a slice an override leaves out of the legend is named there by no one: a narrow one is written under the pie as the legend's absence asks
  const narrow = written ? [...wide, ...slices.filter((s, i) => legendOff.has(shownAt[i]) && s.to - s.from < PIE_LABEL_MIN_TURN && !onSlice.includes(s) && !wide.includes(s))] : wide
  return (
    <ValuesCut shown={allSlices.length} cut={pieCutOf(panel, result.frames)}>
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="piechart-panel" data-slices={slices.length}>
      <div className={`flex min-h-0 flex-1 gap-3 ${showLegend && !layout.right ? 'flex-col' : 'items-center'}`}>
        <svg ref={setDrawing} viewBox="0 0 100 100" className="h-full max-h-full min-h-0 min-w-0 flex-1" role="img" aria-label={t('dashboards.chart.pie', { count: slices.length })}>
          {slices.map((s, i) => (
            <path key={`${s.name}-${i}`} d={arc(s.from, s.to, donut ? HOLE : 0)} fillRule="evenodd" strokeWidth={0.6} opacity={legend.opacityOf(shownAt[i])} style={{ fill: tokenColor(s.token), stroke: 'var(--color-slate-800)' }} data-testid="piechart-slice" data-token={s.token} data-percent={s.percent.toFixed(1)}
              {...(rowEnv?.choose && select && valueOf(s) ? { onClick: () => rowEnv.choose?.(select.variable, [valueOf(s) as string]), style: { fill: tokenColor(s.token), stroke: 'var(--color-slate-800)', cursor: 'pointer' } }
                : itemCount(sliceItems[i]) > 0 ? { onClick: (e: { clientX: number; clientY: number }) => { const one = rowEnv?.navigate ? oneClickOf(sliceItems[i]) : null; if (one && rowEnv?.navigate) followRowLink(one, rowEnv.navigate); else setSliceMenu({ slice: i, anchor: { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY } }) }, style: { fill: tokenColor(s.token), stroke: 'var(--color-slate-800)', cursor: 'pointer' }, 'data-menu': 'slice' } : {})}>
              {tipMode !== 'none' && <title>{tipText(tipMode, `${s.name} · ${displayValue(s.value, s.field).text} · ${s.percent.toFixed(1)}%`, sliceLines(0))}</title>}
            </path>
          ))}
          {showTotal && slices.length > 0 && (
            <text x={50} y={50} textAnchor="middle" dominantBaseline="central" fontSize={fontSize * 1.5} style={{ fill: 'var(--color-ink)' }} data-testid="piechart-total">
              {displayValue(slices.reduce((a, s) => a + s.value, 0), slices[0].field).text}
            </text>
          )}
          {onSlice.map((s, i) => {
            const { x, y, lines } = spot(s)
            return (
              <text key={`${s.name}-${i}`} x={x} y={y} textAnchor="middle" fontSize={fontSize} strokeWidth={fontSize / 3} strokeLinejoin="round" style={{ fill: 'var(--color-ink)', stroke: 'var(--color-slate-900)', paintOrder: 'stroke' }} aria-hidden data-testid="piechart-slice-label">
                {lines.map((line, k) => <tspan key={k} x={x} dy={k === 0 ? 0 : fontSize * 1.14}>{line}</tspan>)}
              </text>
            )
          })}
        </svg>
        {showLegend && (
          <LegendList
            entries={allSlices.map((s, k) => ({
              name: s.name,
              token: s.token,
              labels: s.labels,
              items: allItems[k],
              cols: [
                ...(legendValues.value ? [{ text: displayValue(s.value, s.field).text, num: s.value }] : []),
                // the share is of the slices drawn: a slice that is not drawn has none, so the column adds up to 100
                ...(legendValues.percent ? [shownAt.indexOf(k) < 0 ? { text: '', num: null } : { text: `${slices[shownAt.indexOf(k)].percent.toFixed(1)}%`, num: slices[shownAt.indexOf(k)].percent }] : []),
              ],
              nameNode: rowEnv?.choose && select && valueOf(s) ? (
                <button type="button" className="-my-0.5 min-h-6 min-w-0 truncate text-left text-fg-neutral-muted hover:underline focus-visible:outline-2 focus-visible:outline-(--ui-focus)" title={s.name} data-testid="piechart-select"
                  aria-pressed={selected.length === 1 && selected[0] === valueOf(s)} aria-label={t('dashboards.links.rowSelect', { variable: select.variable, value: valueOf(s) as string })}
                  onClick={() => rowEnv.choose?.(select.variable, [valueOf(s) as string])}>{s.name}</button>
              ) : undefined,
            }))}
            off={legendOff}
            pick={legend}
            layout={layout}
            heads={[...(legendValues.value ? [t('dashboards.chart.legendHead.value')] : []), ...(legendValues.percent ? [t('dashboards.chart.legendHead.percent')] : [])]}
            inline={!layout.table}
            prefix="piechart"
            menuTestId="piechart-row-menu"
            listClass={layout.right ? 'max-w-full' : 'max-h-[30%]'}
            onDirty={onDirty}
          />
        )}
      </div>
      {sliceMenu && (
        <ValueMenu
          items={sliceItems[sliceMenu.slice]}
          anchor={sliceMenu.anchor}
          header={`${slices[sliceMenu.slice].name} · ${displayValue(slices[sliceMenu.slice].value, slices[sliceMenu.slice].field).text}`}
          onClose={() => setSliceMenu(null)}
          listTestId="piechart-slice-menu"
        />
      )}
      {narrow.length > 0 && (
        <p className="text-xs text-fg-neutral-muted" data-testid="piechart-narrow">{narrow.map((s) => parts(s).join(' ')).join(' · ')}</p>
      )}
    </div>
    </ValuesCut>
  )
}
