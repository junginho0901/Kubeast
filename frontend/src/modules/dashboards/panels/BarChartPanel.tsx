import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { displayValue, tokenColor } from '../format'
import { drawOf, optionsOf, valueColouring, valueToken, type PanelProps } from './common'
import { selectConfigOf, seriesLinkRow } from './dataLinks'
import StatTileMenu from './StatTileMenu'
import { useClickMenu } from './useClickMenu'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor, type ValueItems } from './valueItems'
import { labelPx, labelStride, shortTimeLabels } from './axisFit'
import { axisShare, logFloor, barLookOf, barModelOf, barRangeOf, barSpansOf, barWithout, catStrideOf, cutTick, cutTilted, lazyLines, orientationOf, strideWith, tickAxisPx, tipModeOf, tipRows, tipText, type BarSpan } from './distribution'
import LegendList from './LegendList'
import { calcHeadOf, legendColsOf } from './legendCols'
import { legendDrawn, legendLayoutOf } from './legendLayout'
import { hiddenFrom } from './seriesDraw'
import { useLegendNums } from './useLegendNums'
import { useXYLegend } from './useXYLegend'
import { labelsFit, textSizes } from './numberLook'
import ValuesCut from './ValuesCut'

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1 ? v : fallback)

// A bar chart panel as Grafana's: an x a category (the label xField names, else the series' name; xField "time" makes the
// moments the categories), a value series a query, side by side (groupWidth, barWidth) or stacked (stacking normal or
// percent), orientation (auto: by the panel's shape), showValue (auto writes the values up to twelve bars). One value
// series keeps a bar a series colour, the threshold step's when the panel colours by thresholds. Options it cannot draw
// are named under the bars.
export default function BarChartPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <BarChartBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <BarChartBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function BarChartBody({ panel, result, rowEnv, itemsFor, onVisible, onDirty }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const click = useClickMenu('barchart-bar-menu')
  const o = optionsOf(panel)
  // a ref the effect follows: the line saying values were left out wraps the body, so the element can be a new one
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | undefined>(undefined)
  useEffect(() => {
    const el = host
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [host])
  // worked out again only when the panel or its answer changes, not at each size the panel is resized to
  const full = useMemo(() => barModelOf(panel, result.frames), [panel, result.frames])
  // the legend: a click on a series name hides the others from the drawing; the stack and the axis are worked out again from the series left
  // the field each series' value columns are written in and its overrides are read from: that of its first cell
  const seriesFields = useMemo(() => full.series.map((_, k) => full.cells.find((row) => row[k] !== null)?.[k]?.field), [full])
  const legendOff = useMemo(() => hiddenFrom(seriesFields.map((f) => f ?? {}), 'legend'), [seriesFields])
  const vizOff = useMemo(() => hiddenFrom(seriesFields.map((f) => f ?? {}), 'viz'), [seriesFields])
  const legend = useXYLegend(full.series.map((s) => ({ name: s.name, labels: s.labels })), onVisible, legendOff, vizOff)
  const layout = legendLayoutOf(panel)
  const goneKey = [...legend.gone].join(',')
  const { model, kept, spans, min, max } = useMemo(() => {
    const gone = new Set(goneKey === '' ? [] : goneKey.split(',').map(Number))
    const { model: m, kept: k } = barWithout(full, gone)
    const s = barSpansOf(m)
    return { model: m, kept: k, spans: s, ...(k.length > 0 ? barRangeOf(m, s, barLookOf(panel)) : { min: 0, max: 1 }) }
  }, [full, goneKey, panel])
  const seriesValues = useMemo(() => full.series.map((_, k) => ({ values: full.cells.map((row) => row[k]?.value ?? null) })), [full])
  const legendNums = useLegendNums(seriesValues, layout.calcs)
  // a category's name is the value a click sets: only where the column is the category's own (the series name, or the xField label)
  const select = selectConfigOf(panel, rowEnv?.variableNames)
  const selectable = !!select && rowEnv?.choose !== undefined && !model.timeX && (select.column === 'name' || select.column === o.xField)
  const selected = select ? rowEnv?.current?.(select.variable) ?? [] : []
  const look = barLookOf(panel)
  // x tick labels: a long name is cut to "…" (xTickLabelMaxLength) and, in upright bars, only every few are written so each keeps xTickLabelSpacing px; the title and a screen reader keep the whole name
  const slotPx = size && model.xs.length > 0 ? size.width / model.xs.length : 0
  const catStride = catStrideOf(orientationOf(panel, model.xs.length, size) === 'vertical', look.tickSpacing, slotPx, look.tickRotation)
  // names of upright bars written at an angle: the axis is as high as the longest cut name needs (96 px at most), the whole name stays in the title and for a screen reader
  const tilted = orientationOf(panel, model.xs.length, size) === 'vertical' && !model.timeX && look.tickRotation !== 0
  const tiltedNames = tilted ? model.xs.map((n) => cutTilted(n, look.tickMax, look.tickRotation)) : []
  const tiltedPx = tilted ? tickAxisPx(tiltedNames, look.tickRotation) : 0
  const tiltedLabel = (name: string, x: number) => {
    const inner = (
      <>
        <span className="sr-only">{name}</span>
        {x % catStride === 0 && (
          <span aria-hidden className="absolute top-0 whitespace-nowrap text-fg-neutral-muted"
            style={look.tickRotation > 0 ? { left: '50%', transformOrigin: 'left top', transform: `rotate(${look.tickRotation}deg)` } : { right: '50%', transformOrigin: 'right top', transform: `rotate(${look.tickRotation}deg)` }}>{tiltedNames[x]}</span>
        )}
      </>
    )
    return selectable && select ? (
      <button type="button" className="relative block w-full focus-visible:outline-2 focus-visible:outline-(--ui-focus)" style={{ height: tiltedPx }} title={name} data-testid="barchart-select"
        aria-pressed={selected.length === 1 && selected[0] === name} aria-label={t('dashboards.links.rowSelect', { variable: select.variable, value: name })}
        onClick={() => rowEnv?.choose?.(select.variable, [name])}>{inner}</button>
    ) : <span className="relative block w-full" style={{ height: tiltedPx }} title={name} data-testid="barchart-tilted">{inner}</span>
  }
  const category = (name: string, wide: string, shown?: string, x = 0) => (tilted ? tiltedLabel(name, x) : selectable && select ? (
    <button type="button" className={`${wide} -my-1 min-h-6 truncate text-fg-neutral-muted hover:underline focus-visible:outline-2 focus-visible:outline-(--ui-focus)`} title={name} data-testid="barchart-select"
      aria-pressed={selected.length === 1 && selected[0] === name} aria-label={t('dashboards.links.rowSelect', { variable: select.variable, value: name })}
      onClick={() => rowEnv?.choose?.(select.variable, [name])}>{x % catStride === 0 ? cutTick(name, look.tickMax) : ''}</button>
  ) : shown === undefined ? <span className={`${wide} truncate text-fg-neutral-muted`} title={name}>{x % catStride === 0 ? cutTick(name, look.tickMax) : <span className="sr-only">{name}</span>}</span> : (
    <span className={`${wide} truncate text-fg-neutral-muted`} title={name}><span aria-hidden>{shown}</span><span className="sr-only">{name}</span></span>
  ))
  const orientation = orientationOf(panel, model.xs.length, size)
  const tipMode = tipModeOf(panel)
  // moments on x: written without the date they share, every few bars when a slot is narrower than a label, the whole moment in the title
  const momentTexts = useMemo(() => (model.timeX ? shortTimeLabels(model.xs) : model.xs), [model])
  const stride = model.timeX ? strideWith(labelStride(Math.max(0, ...momentTexts.map(labelPx)), size && model.xs.length > 0 ? size.width / model.xs.length : 0), look.tickSpacing, slotPx) : 1
  const moment = (x: number) => {
    const last = model.xs.length - 1
    const edge = x === 0 ? 'left-0' : x === last ? 'right-0' : 'left-1/2 -translate-x-1/2'
    return (
      <span className="relative block h-4 w-full" title={model.xs[x]} data-testid="barchart-moment">
        <span className="sr-only">{model.xs[x]}</span>
        {x % stride === 0 && (x !== last || last % stride === 0) && <span aria-hidden className={`absolute top-0 whitespace-nowrap text-fg-neutral-muted ${edge}`}>{momentTexts[x]}</span>}
      </span>
    )
  }
  const colouring = valueColouring(panel, false)
  const barWidth = num(o.barWidth, 0.97)
  const groupWidth = num(o.groupWidth, 0.7)
  const grouped = model.stacking === 'none' && model.series.length > 1
  const sizes = textSizes(panel)
  // autoValues width: "auto" writes the values where each x has room for them, not up to twelve bars
  const fitsValues = () => {
    const longest = Math.max(0, ...spans.map((row) => row.map((b) => textOf(b).text).join(' / ').length))
    return labelsFit(size, model.xs.length, longest, sizes.value, orientation === 'horizontal')
  }
  const autoShown = () => (drawOf(panel).autoValues === 'width' ? fitsValues() : model.xs.length * (grouped ? model.series.length : 1) <= 12)
  const showLegend = legendDrawn(layout, full.series.length - legendOff.size)
  const range = max - min
  // a log or symlog scale places a value by its logarithm; a log one with no minimum above 0 starts at the smallest value
  const floor = look.scale.type === 'log' && min <= 0 ? logFloor(spans.flat().flatMap((b) => [b.from, b.to]), look.scale.base) : min
  const along = (v: number) => (look.scale.type === 'linear' ? ((v - min) / range) * 100 : axisShare(look.scale, min, max, floor, v) * 100)
  const geometry = (b: BarSpan) => {
    const slot = grouped ? groupWidth / model.series.length : 1
    const across = slot * barWidth
    const start = grouped ? (1 - groupWidth) / 2 + b.s * slot + (slot - across) / 2 : (1 - barWidth) / 2
    const lo = Math.min(b.from, b.to)
    const hi = Math.max(b.from, b.to)
    const length = look.scale.type === 'linear' ? ((hi - lo) / range) * 100 : along(hi) - along(lo)
    // colorByField's colour stands before the bar's own mapping colour
    const token = b.cell.paint ?? textOf(b).token ?? (full.series.length === 1 ? valueToken(b.cell.field, b.cell.value, min, max, colouring) : model.series[b.s].token)
    return { across: across * 100, start: start * 100, offset: along(lo), length: Math.min(100, Math.max(0, length)), token }
  }
  const textOf = (b: BarSpan) => displayValue(b.cell.value, b.cell.field, panel.fieldDefaults?.noValue)
  const valueLine = (x: number) => spans[x].map((b) => textOf(b).text).join(' / ')
  const menuOf = (b: BarSpan) => itemsFor(seriesLinkRow(b.cell.field.name, b.cell.labels, textOf(b).text, b.cell.value), b.cell.labels, links)
  // with the moments on x and several series there are up to 60 x 200 bars: each opens its menu on a click (items worked out then), and the legend's ⋯ is the way by keyboard
  const lazy = model.timeX && model.series.length > 1
  // the last value each series of the moments on x has, which a legend entry's menu names as its value
  const legendItems = full.series.map((s, k) => {
    if (!s.labels) return undefined
    let last: { value: number | null; text: string } = { value: null, text: '' }
    for (let x = full.xs.length - 1; x >= 0; x--) {
      const cell = full.cells[x][k]
      if (cell && cell.value !== null && Number.isFinite(cell.value)) {
        last = { value: cell.value, text: displayValue(cell.value, cell.field, panel.fieldDefaults?.noValue).text }
        break
      }
    }
    return itemsFor(seriesLinkRow(s.name, s.labels, last.text, last.value), s.labels, links)
  })
  // an "all" tooltip lists every series of the category: made for that mode only, once a category
  const tipLines = lazyLines(tipMode, (x) => [model.xs[x], ...tipRows(panel, spans[x], (b) => b.cell.value).map((b) => `${model.series[b.s].name} · ${textOf(b).text}`)])
  const end = (b: BarSpan, up: string, down: string) => (model.stacking !== 'none' ? undefined : b.to < b.from ? down : up)
  const bar = (b: BarSpan, x: number, menu: ValueItems | null) => {
    const g = geometry(b)
    // a bar of no length stays one; only its (transparent) button reaches 8px along the bar's direction, inside the track, so it has a place to focus
    const room = g.length === 0 ? (orientation === 'vertical' ? { top: -8 } : { right: -8 }) : undefined
    // custom.fillOpacity thins the fill and custom.lineWidth outlines the bar in its own colour
    const colour = tokenColor(g.token)
    const paint = { background: look.fillOpacity !== null ? `color-mix(in srgb, ${colour} ${look.fillOpacity}%, transparent)` : colour, ...(look.lineWidth ? { border: `${look.lineWidth}px solid ${colour}` } : {}) }
    // barRadius: a share of the bar's thickness, which is the slot's share upright and about a row lying down
    const radius = Math.round(look.radius * (orientation === 'vertical' ? (slotPx * g.across) / 100 : (16 * g.across) / 100))
    const round = (whole: string | undefined) => (look.radius > 0 ? `${radius}px` : whole)
    const style = orientation === 'vertical'
      ? { left: `${g.start}%`, width: `${g.across}%`, bottom: `${g.offset}%`, height: `${g.length}%`, borderRadius: round(end(b, '4px 4px 0 0', '0 0 4px 4px')), ...paint }
      : { top: `${g.start}%`, height: `${g.across}%`, left: `${g.offset}%`, width: `${g.length}%`, borderRadius: round(end(b, '0 4px 4px 0', '4px 0 0 4px')), ...paint }
    const series = model.series.length > 1 ? `${model.series[b.s].name} · ` : ''
    const text = textOf(b).text
    const own = `${model.xs[x]} · ${series}${text}${model.stacking === 'percent' ? ` · ${(b.to - b.from).toFixed(1)}%` : ''}`
    const title = tipText(tipMode, own, tipLines(x))
    const clickable = lazy && itemCount(legendItems[kept[b.s]] ?? { chips: [], links: [] }) > 0
    // the bars of the other series are drawn dimmed while a legend entry is the focused one
    const dim = legend.opacityOf(kept[b.s])
    const shown = dim === 1 ? style : { ...style, opacity: dim }
    return (
      <span key={`${x}-${b.s}`} title={title ?? undefined} className="absolute block forced-color-adjust-none" style={clickable ? { ...shown, cursor: 'pointer' } : shown} data-testid="barchart-bar" data-token={g.token} data-percent={g.length.toFixed(1)}
        {...(clickable ? { onClick: (e: { clientX: number; clientY: number }) => click.show(e, () => menuOf(b), `${model.xs[x]} · ${series}${text}`), 'data-menu': 'bar' } : {})}>
        {menu && itemCount(menu) > 0 && <StatTileMenu name={`${model.xs[x]}${series ? ` · ${model.series[b.s].name}` : ''}`} value={text} items={menu} style={room} />}
      </span>
    )
  }
  const zero = min < 0 ? along(0) : null
  const track = (x: number, className: string) => {
    const menus = lazy ? null : spans[x].map(menuOf)
    // a track with a button in it is not hidden from a screen reader
    return (
    <span aria-hidden={menus?.some((m) => itemCount(m) > 0) ? undefined : true} className={`relative ${className} rounded-md bg-bg-neutral-weak forced-colors:border forced-colors:border-solid`}>
      {look.grid && [25, 50, 75].map((at) => (
        <span key={at} aria-hidden className="absolute bg-bg-neutral-solid-muted opacity-50" data-testid="barchart-grid" style={orientation === 'vertical' ? { left: 0, right: 0, height: 1, bottom: `${at}%` } : { top: 0, bottom: 0, width: 1, left: `${at}%` }} />
      ))}
      {zero !== null && <span className="absolute bg-bg-neutral-solid-muted" style={orientation === 'vertical' ? { left: 0, right: 0, height: 1, bottom: `${zero}%` } : { top: 0, bottom: 0, width: 1, left: `${zero}%` }} />}
      {spans[x].map((b, k) => bar(b, x, menus ? menus[k] : null))}
    </span>
    )
  }
  const showValue = o.showValue === 'always' || (o.showValue !== 'never' && autoShown())
  const value = (x: number) => (showValue ? <span className="font-mono text-fg-neutral" style={sizes.value ? { fontSize: sizes.value } : undefined}>{valueLine(x)}</span> : <span className="sr-only">{valueLine(x)}</span>)
  // the value axis' title, beside upright bars or under lying ones
  const title = look.axisLabel !== '' && look.axisPlacement !== 'hidden' ? (
    <span className={`shrink-0 truncate text-center text-xs text-fg-neutral-muted ${orientation === 'vertical' ? '[writing-mode:vertical-rl] rotate-180' : ''} ${orientation === 'vertical' && look.axisPlacement === 'right' ? 'order-last' : ''}`}
      style={orientation === 'vertical' && look.axisWidth ? { width: look.axisWidth } : undefined} title={look.axisLabel} data-testid="barchart-axis-title">{look.axisLabel}</span>
  ) : null
  // a log or symlog axis has no tick numbers, so the bar lengths are said to be no plain ratio of the values
  const notes = look.scale.type === 'linear' ? model.notes : [...model.notes, { key: 'logLength', option: look.scale.type }]
  const bars = orientation === 'horizontal' ? (
    <ul className="flex min-h-0 flex-1 flex-col justify-center gap-1.5 overflow-auto">
      {model.xs.map((name, x) => (
        <li key={`${name}-${x}`} style={sizes.title ? { fontSize: sizes.title } : undefined} className={`grid min-w-0 grid-cols-[minmax(0,30%)_1fr_auto] items-center gap-2 text-xs${look.fullHighlight && model.stacking === 'none' ? ' rounded-md hover:bg-bg-neutral-weak/40' : ''}`} data-testid="barchart-group">
          {category(name, 'text-left', model.timeX ? momentTexts[x] : undefined)}
          {track(x, 'block w-full')}
          {value(x)}
        </li>
      ))}
    </ul>
  ) : (
    <ul className="flex min-h-0 flex-1 items-stretch gap-1.5 overflow-auto">
      {model.xs.map((name, x) => (
        <li key={`${name}-${x}`} style={sizes.title ? { fontSize: sizes.title } : undefined} className={`flex min-w-6 flex-1 flex-col items-center gap-1 text-xs${look.fullHighlight && model.stacking === 'none' ? ' rounded-md hover:bg-bg-neutral-weak/40' : ''}`} data-testid="barchart-group">
          {value(x)}
          {track(x, 'block min-h-0 w-full flex-1')}
          {model.timeX ? moment(x) : category(name, 'w-full text-center', undefined, x)}
        </li>
      ))}
    </ul>
  )
  return (
    <ValuesCut shown={model.xs.length} cut={model.cut ?? 0}>
    <div ref={setHost} className="flex h-full min-h-0 flex-col gap-1" data-testid="barchart-panel" data-orientation={orientation} data-stacking={model.stacking}>
      <div className={`flex min-h-0 flex-1 gap-1 ${showLegend && layout.right ? 'flex-row' : 'flex-col'}`}>
      {title ? (
        <div className={`flex min-h-0 min-w-0 flex-1 gap-1 ${orientation === 'vertical' ? 'flex-row' : 'flex-col'}`}>
          {orientation === 'vertical' && title}
          {bars}
          {orientation === 'horizontal' && title}
        </div>
      ) : bars}
      {showLegend && (
        <LegendList
          entries={full.series.map((s, k) => ({ name: s.name, token: s.token, labels: s.labels, items: legendItems[k], cols: legendColsOf(legendNums[k] ?? [], seriesFields[k]) }))}
          off={legendOff}
          pick={legend}
          layout={layout}
          heads={layout.calcs.map((c) => calcHeadOf(t, c))}
          prefix="barchart"
          menuTestId="barchart-row-menu"
          onDirty={onDirty}
        />
      )}
      </div>
      {notes.length > 0 && (
        <p className="text-xs text-fg-neutral-muted" data-testid="barchart-notes">
          {notes.map((n) => t(`dashboards.chart.barNote.${n.key}`, { option: n.option })).join(' ')}
        </p>
      )}
      {click.menu}
      <span className="sr-only" data-testid="barchart-summary">{t('dashboards.chart.bars', { count: model.xs.length, min, max })}</span>
    </div>
    </ValuesCut>
  )
}
