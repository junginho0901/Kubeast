import { displayValue, thresholdToken, tokenColor } from '../format'
import { useTranslation } from 'react-i18next'
import { fieldFor, optionsOf, valueColouring, valueToken, type PanelProps } from './common'
import { scaleSummary } from './summary'
import StatTileMenu from './StatTileMenu'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor } from './valueItems'
import { seriesLinkRow } from './dataLinks'
import { useMemo } from 'react'
import { barGaugeFlagsOf, dataSpan, hiddenHover, nameTitle, scaleFill, seriesRange, valueSet } from './valueOptions'
import ValuesCut from './ValuesCut'
import { barLayout, legendOf } from './barGauge'
import LegendList from './LegendList'
import { legendLayoutOf } from './legendLayout'
import { bandPaint, textSizes, thresholdBands } from './numberLook'
import { figureColour } from './statLayout'

// A bar gauge panel: one bar a series, its length the reduced value between the field's min and max, its colour the
// threshold step's or the series'. Each row writes its name and value; the bar is the picture beside them. It draws
// bars of one colour, basic or cut into cells (displayMode lcd), horizontal or vertical (orientation), with the name
// at the left, the top or not at all (namePlacement), the value written or not (valueMode), the unfilled track or not
// (showUnfilled) and a legend of the series' names (legend.showLegend).
export default function BarGaugePanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <BarGaugeBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <BarGaugeBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function BarGaugeBody({ panel, result, rowEnv, itemsFor }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const colouring = valueColouring(panel)
  const byThresholds = colouring === 'thresholds'
  const o = optionsOf(panel)
  // lcd is a bar cut into cells; gradient changes colour at each threshold, with no blend (DESIGN.md)
  const lcd = o.displayMode === 'lcd'
  const gradient = o.displayMode === 'gradient'
  const sizes = textSizes(panel)
  const placed = barLayout(o.orientation, o.namePlacement)
  const vertical = placed.vertical
  // Text mode (value, name, both or none) goes with Name placement and Value display: each can hide what the other shows
  const nameShown = placed.name !== 'hidden' && o.textMode !== 'value' && o.textMode !== 'none'
  const layout = { ...placed, name: nameShown ? placed.name : ('hidden' as const) }
  const { unfilled, valueHidden, minH, maxH, minW } = barGaugeFlagsOf(o)
  const showValue = !valueHidden && o.textMode !== 'name' && o.textMode !== 'none'
  const manual = o.sizing === 'manual'
  const legend = legendOf(o.legend)
  const rich = legendLayoutOf(panel)
  const written = (o.legend ?? {}) as { values?: unknown }
  const legendValues = Array.isArray(written.values) ? (written.values as unknown[]) : []
  const set = useMemo(() => valueSet(panel, result.frames), [panel, result.frames])
  // read once for the whole panel, not once for each bar
  const span = useMemo(() => dataSpan(set.frames), [set.frames])
  const rows = set.entries.map(({ frame, value }, i) => {
    const field = fieldFor(panel, frame, i)
    const { min, max } = seriesRange(field, span)
    const shown = displayValue(value, field, panel.fieldDefaults?.noValue)
    const token = shown.token ?? valueToken(field, value, min, max, colouring)
    const state = shown.token ?? (byThresholds ? thresholdToken(value, field.thresholds, min, max) : undefined)
    const { percent: pct, fromMax, shownValue } = scaleFill(value, min, max)
    const bands = gradient && (field.colouring ?? colouring) === 'thresholds' && !shown.token ? thresholdBands(field.thresholds, min, max) : []
    return { key: `${field.name}-${i}`, field, value, labels: frame.labels, shown, token, state, pct, fromMax, shownValue, min, max, bands }
  })
  // only the value's end is rounded: the length stays the value's, and a value of 0 draws nothing
  const fill = (token: string, pct: number, fromMax: boolean, bands: ReturnType<typeof thresholdBands>) => {
    // the part of the scale the bar covers: from the 0 end, or back from the max
    const painted = bandPaint(bands, fromMax ? 1 - pct / 100 : 0, fromMax ? 1 : pct / 100, vertical ? 'top' : 'right')
    const colour = lcd ? `repeating-linear-gradient(${vertical ? '0deg' : '90deg'}, ${tokenColor(token)} 0 6px, transparent 6px 8px)` : painted ?? tokenColor(token)
    const borderRadius = lcd ? undefined : vertical ? (fromMax ? '0 0 6px 6px' : '6px 6px 0 0') : (fromMax ? '6px 0 0 6px' : '0 6px 6px 0')
    return vertical ? { height: `${pct}%`, width: '100%', background: colour, borderRadius } : { width: `${pct}%`, height: '100%', background: colour, borderRadius }
  }
  const track = `relative overflow-hidden rounded-md forced-colors:border forced-colors:border-solid ${unfilled ? 'bg-bg-neutral-weak' : 'bg-transparent'}`
  const rowClass = vertical
    ? 'relative flex min-h-0 min-w-0 flex-1 flex-col items-center gap-1 text-xs'
    : layout.name === 'top'
      ? `relative grid min-w-0 ${manual ? '' : 'max-h-10 min-h-4'} flex-1 grid-cols-[minmax(1rem,1fr)_auto] items-center gap-x-2 text-xs`
      : `relative grid min-w-0 ${manual ? '' : 'max-h-10 min-h-4'} flex-1 items-center gap-2 text-xs ${layout.name === 'hidden' ? 'grid-cols-[minmax(1rem,1fr)_auto]' : 'grid-cols-[minmax(0,45%)_minmax(1rem,1fr)_auto]'}`
  const list = (
    <ul className={`flex min-h-0 flex-1 gap-1.5 overflow-auto ${vertical ? 'flex-row items-stretch' : 'flex-col justify-center'}`} data-testid="bargauge-panel">
      {rows.map((r) => {
        const hover = hiddenHover(r.field.name, r.shown.text, nameShown, showValue)
        const name = layout.name === 'hidden' ? null : <span className={`truncate text-fg-neutral-muted ${layout.name === 'top' ? 'col-span-2' : ''}`} title={nameTitle(r.field.name, hover, showValue)} style={sizes.title ? { fontSize: sizes.title } : undefined}>{r.field.name}</span>
        const menu = itemsFor(seriesLinkRow(r.field.name, r.labels, r.shown.text, r.value), r.labels, links)
        // valueMode color: the number in the value's colour; a larger written size lets the row grow to hold it
        const valueStyle = { ...(o.valueMode === 'color' && r.token !== 'neutral' ? { color: figureColour(tokenColor(r.token), sizes.value ?? 12) } : {}), ...(sizes.value ? { fontSize: sizes.value } : {}) }
        const tall = sizes.value || sizes.title ? Math.round(Math.max(sizes.value ?? 0, sizes.title ?? 0) * 1.6) : 0
        return (
          <li key={r.key} className={rowClass} style={vertical ? { minWidth: minW } : manual ? { maxHeight: maxH, minHeight: minH } : tall ? { maxHeight: Math.max(40, tall), minHeight: tall } : undefined} data-testid="bargauge-row" data-token={r.token} data-percent={r.pct.toFixed(1)} title={hover || undefined}>
            {vertical && showValue && <span className="font-mono text-fg-neutral" style={valueStyle}>{r.shown.text}</span>}
            {!vertical && name}
            <span aria-hidden className={`${track} ${vertical ? 'w-full flex-1' : 'h-full max-h-8 min-h-3'}`}>
              <span className={`absolute forced-color-adjust-none ${vertical ? (r.fromMax ? 'left-0 top-0' : 'bottom-0 left-0') : (r.fromMax ? 'right-0 top-0' : 'left-0 top-0')}`} style={fill(r.token, r.pct, r.fromMax, r.bands)} data-mode={lcd ? 'lcd' : 'basic'} />
            </span>
            {!vertical && showValue && <span className="font-mono text-fg-neutral" style={valueStyle}>{r.shown.text}</span>}
            {vertical && name}
            {itemCount(menu) > 0 ? <StatTileMenu name={r.field.name} value={r.shown.text} items={menu} /> : null}
            <span className="sr-only" data-testid="bargauge-summary">{scaleSummary(t, r.field, r.shownValue, r.min, r.max, r.state)}</span>
          </li>
        )
      })}
    </ul>
  )
  if (!legend.show) return <ValuesCut shown={rows.length} cut={set.cut}><div className="flex h-full min-h-0 flex-col">{list}</div></ValuesCut>
  const right = legend.placement === 'right'
  // a table, values beside the names, a width, a row limit or wrapping: the shared legend draws them
  if (rich.table || legendValues.length > 0 || rich.width !== null || rich.limit !== null || rich.wrap) {
    const total = rows.reduce((a, r) => a + Math.abs(r.value ?? 0), 0)
    const heads = ['value', 'percent'].filter((v) => legendValues.includes(v))
    return (
      <ValuesCut shown={rows.length} cut={set.cut}>
      <div className={`flex h-full min-h-0 gap-2 ${right ? 'flex-row' : 'flex-col'}`} data-testid="bargauge-with-legend">
        {list}
        <LegendList
          entries={rows.map((r) => ({
            name: r.field.name, token: r.token, labels: r.labels,
            cols: heads.map((v) => (v === 'value' ? { text: r.shown.text, num: r.value } : { text: total > 0 && r.value !== null ? `${((Math.abs(r.value) / total) * 100).toFixed(1)}%` : '', num: r.value })),
          }))}
          layout={{ ...rich, right, calcs: [] }}
          heads={heads.map((v) => t(`dashboards.chart.legendHead.${v}`))}
          prefix="bargauge"
          menuTestId="bargauge-row-menu"
          listClass={right ? '' : 'max-h-[40%]'}
        />
      </div>
      </ValuesCut>
    )
  }
  return (
    <ValuesCut shown={rows.length} cut={set.cut}>
    <div className={`flex h-full min-h-0 gap-2 ${right ? 'flex-row' : 'flex-col'}`} data-testid="bargauge-with-legend">
      {list}
      <ul className={`flex shrink-0 gap-x-3 gap-y-0.5 overflow-auto text-xs text-fg-neutral-muted ${right ? 'max-w-[40%] flex-col' : 'flex-row flex-wrap'}`} data-testid="bargauge-legend" aria-label={t('dashboards.chart.legendLabel')}>
        {rows.map((r) => (
          <li key={r.key} className="flex min-w-0 items-center gap-1" data-testid="bargauge-legend-row">
            <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: tokenColor(r.token) }} />
            <span className="truncate" title={r.field.name}>{r.field.name}</span>
          </li>
        ))}
      </ul>
    </div>
    </ValuesCut>
  )
}
