import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { displayParts, mapValue, thresholdToken, tokenColor } from '../format'
import StatTileMenu from './StatTileMenu'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor } from './valueItems'
import { seriesLinkRow } from './dataLinks'
import { useTranslation } from 'react-i18next'
import { calcOf, fieldFor, optionsOf, valueColouring, valueToken, type PanelProps } from './common'
import { statSummary } from './summary'
import { dataSpan, hiddenHover, nameTitle, orientationOf, seriesRange, statFlagsOf, tilesGrid, valueSet } from './valueOptions'
import ValuesCut from './ValuesCut'
import { colourOf, DEFAULT_STAT_THRESHOLDS, figureColour, usesWideLayout, isWideTile, percentChangeOf, percentChangeText, percentChangeToken, fittedPx, sparkPoints, statUnitPx, statValuePx, tintOf } from './statLayout'
import { withGaps } from '../gaps'
import { useBox, usePanelHeight } from '../screenHooks'

// A stat panel: each series reduced to one value by the panel's calc (reduceOptions), its name as textMode asks, and
// its state from the thresholds. The value grows with its box and its unit stays small beside it (statLayout); a
// colour mode `value` (the default, as Grafana's) colours the figure's text by the threshold state and the sparkline
// behind it is a faint area of the range read; `background` tints the box in one flat colour and keeps the text in ink.
// From 24px a coloured figure is large text to WCAG (3:1); one made smaller to show whole is two fifths ink (figureColour).
// Both are held in token-pairs.json for every colour mode.
export default function StatPanel(props: PanelProps) {
  // the grants the tile menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <StatBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <StatBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function StatBody({ panel, result, rowEnv, itemsFor }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const o = optionsOf(panel)
  const colorMode = typeof o.colorMode === 'string' ? o.colorMode : 'value'
  const graphMode = typeof o.graphMode === 'string' ? o.graphMode : 'area'
  const textMode = typeof o.textMode === 'string' ? o.textMode : 'auto'
  const colouring = valueColouring(panel)
  const byThresholds = colouring === 'thresholds'
  const set = useMemo(() => valueSet(panel, result.frames), [panel, result.frames])
  // read once for the whole panel, not once for each tile
  const span = useMemo(() => dataSpan(set.frames), [set.frames])
  const items = set.entries.map(({ frame, value }, i) => {
    const field = fieldFor(panel, frame, i)
    // the standard options' Min and Max: the field's own, else the smallest and largest value of all the series
    const { min, max } = seriesRange(field, span)
    // a string expression's text stands where its value would
    // (the field's value mappings go over it as they go over a value: a text, a range of none, a regex)
    const mappedText = frame.text !== undefined ? mapValue(frame.text, field.mappings) : undefined
    const shown = frame.text !== undefined ? { prefix: '', text: mappedText?.text ?? frame.text, suffix: '', token: mappedText?.token } : displayParts(value, field, panel.fieldDefaults?.noValue)
    // a panel that names no thresholds takes the default's base step, green, as Grafana's does
    const thresholds = field.thresholds?.steps?.length ? field.thresholds : DEFAULT_STAT_THRESHOLDS
    const state = shown.token ?? (byThresholds ? thresholdToken(value, thresholds, min, max) : undefined)
    return { frame, field, value, shown, state, token: shown.token ?? valueToken({ ...field, thresholds }, value, min, max, colouring) }
  })
  const showName = (n: number) => textMode === 'value_and_name' || textMode === 'name' || (textMode === 'auto' && (n > 1 || !panel.title))
  const showValue = textMode !== 'name' && textMode !== 'none'
  const flags = statFlagsOf(o)
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  return (
    <ValuesCut shown={items.length} cut={set.cut}>
    <ul className="grid h-full min-h-0 auto-rows-fr gap-2 overflow-auto" style={tilesGrid(orientationOf(o.orientation), items.length, items.length > 1 ? 120 : 80)} data-testid="stat-panel" data-calc={calcOf(panel)}>
      {items.map(({ frame, field, value, shown, state, token }, i) => (
        <StatTile
          key={`${field.name}-${i}`}
          name={showName(items.length) && field.name !== '{}' ? field.name : ''}
          hover={hiddenHover(field.name !== '{}' ? field.name : '', shown.prefix + shown.text + shown.suffix, textMode === 'auto' || showName(items.length), showValue)}
          shown={showValue ? shown : null}
          change={flags.percentChange && frame.text === undefined ? percentChangeOf(frame.values) : null}
          changeMode={o.percentChangeColorMode}
          wide={usesWideLayout(o.wideLayout, textMode)}
          alignLeft={flags.justify !== 'center' && items.length > 1}
          centered={flags.justify === 'center'}
          values={graphMode === 'area' ? withGaps([frame])[0].values : []}
          token={token}
          tinted={tintOf(colorMode) && !!token && token.startsWith('state-')}
          coloured={colourOf(colorMode) && !!token && token !== 'neutral'}
          summary={statSummary(t, field, frame.values, state, graphMode === 'area')}
          menu={(() => {
            const text = shown.prefix + shown.text + shown.suffix
            const menu = itemsFor(seriesLinkRow(field.name, frame.labels, text, value), frame.labels, links)
            return itemCount(menu) > 0 ? <StatTileMenu name={field.name} value={text} items={menu} /> : null
          })()}
        />
      ))}
    </ul>
    </ValuesCut>
  )
}

function StatTile({ name, hover, shown, change, changeMode, wide, alignLeft, centered, values, token, tinted, coloured, summary, menu }: {
  // the button over the whole tile where the value has links
  menu: ReactNode
  name: string
  // what the text mode leaves out, said on hover
  hover: string
  shown: { prefix: string; text: string; suffix: string } | null
  // the change over the range in percent (showPercentChange), none where it is off or the series cannot say one
  change: number | null
  changeMode: unknown
  // wideLayout (used with the text mode value and name): a wide, short tile sets the name beside the value
  wide: boolean
  // justifyMode auto with several tiles: the value stands at the left under its name; one tile, or centre, keeps it in the middle
  alignLeft: boolean
  // justifyMode center: the name is centred over the value
  centered: boolean
  values: (number | null)[]
  token: string
  tinted: boolean
  coloured: boolean
  summary: string
}) {
  const { t } = useTranslation()
  const [ref, box] = useBox<HTMLLIElement>()
  const spark = values.length > 1
  const chars = shown ? (shown.prefix + shown.text).length + (shown.suffix.length * 0.4) : 1
  const panelHeight = usePanelHeight(ref)
  const sideBySide = wide && !!name && isWideTile(box)
  const estimate = statValuePx(sideBySide ? { width: box.width / 2, height: box.height } : box, chars, panelHeight)
  const [fonts, setFonts] = useState(0)
  const fitFor = `${fonts}|${sideBySide}|${estimate}|${box.width}|${shown?.prefix}${shown?.text}${shown?.suffix}`
  const [fit, setFit] = useState({ for: '', px: 0 })
  const px = fit.for === fitFor ? fit.px : estimate
  const number = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = number.current
    const figure = el?.parentElement
    if (!el || !figure) return
    const over = Array.from(figure.children ?? [el]).reduce((n, c) => n + c.scrollWidth - c.clientWidth, 0)
    const next = fittedPx(px, figure.clientWidth + over, figure.clientWidth)
    if (next !== px) setFit({ for: fitFor, px: next })
  }, [px, fitFor])
  // a web font that arrives after the first draw changes the widths: measure again
  useEffect(() => { void document.fonts?.ready.then(() => setFonts((n) => n + 1)) }, [])
  const changeToken = change === null ? '' : percentChangeToken(change, changeMode, token)
  // the value sits in the middle of the tile, the sparkline behind its lower part
  return (
    <li
      ref={ref}
      className={`relative flex min-h-0 min-w-0 overflow-hidden rounded-xl px-2 pt-1 ${sideBySide ? 'flex-row items-center gap-2' : 'flex-col'}`}
      data-layout={sideBySide ? 'wide' : 'stacked'}
      style={tinted ? { background: `color-mix(in srgb, ${tokenColor(token)} 22%, transparent)` } : undefined}
      data-testid="stat-value"
      data-token={token}
      title={hover || undefined}
    >
      {spark && <Sparkline values={values} token={token} widthPx={box.width} />}
      {name && <span className={`relative truncate text-xs text-fg-neutral-muted ${centered && !sideBySide ? 'text-center' : ''}`} title={nameTitle(name, hover, shown !== null)} data-testid="stat-name">{name}</span>}
      <div className={`relative flex min-h-0 min-w-0 flex-1 items-center ${alignLeft ? 'justify-start' : 'justify-center'} ${change !== null ? 'flex-col' : ''}`}>
        {shown && (
          <span className="flex max-w-full items-baseline gap-0.5 whitespace-nowrap font-semibold tabular-nums leading-none text-fg-neutral" style={{ fontSize: px }} title={hover || shown.prefix + shown.text + shown.suffix} data-testid="stat-figure">
            {shown.prefix && <span style={{ fontSize: statUnitPx(px) }}>{shown.prefix}</span>}
            <span ref={number} className="max-w-full shrink-0 truncate" style={coloured ? { color: figureColour(tokenColor(token), px) } : undefined} data-testid="stat-number" title={hover || shown.prefix + shown.text + shown.suffix}>{shown.text}</span>
            {shown.suffix && <span className="min-w-0 truncate font-medium" style={{ fontSize: statUnitPx(px) }}>{shown.suffix}</span>}
          </span>
        )}
        {change !== null && (
          <span className="relative flex items-center gap-1 text-xs tabular-nums text-fg-neutral" data-testid="stat-change" data-direction={Math.round(change * 10) === 0 ? 'flat' : change > 0 ? 'up' : 'down'} data-token={changeToken} title={t('dashboards.chart.percentChange', { change: percentChangeText(change) })}>
            <span aria-hidden className="text-xs" style={{ color: tokenColor(changeToken) }}>{Math.round(change * 10) === 0 ? '–' : change > 0 ? '▲' : '▼'}</span>
            {percentChangeText(change)}
          </span>
        )}
      </div>
      {menu}
      <span className="sr-only" data-testid="stat-summary">{summary}</span>
    </li>
  )
}

const H = 30

export function Sparkline({ values, token, widthPx, className = 'absolute inset-x-0 bottom-0 h-[45%] min-h-4 w-full' }: { values: (number | null)[]; token: string; widthPx: number; className?: string }) {
  const real = sparkPoints(values, widthPx)
  if (real.length < 2) return null
  const lo = Math.min(...real.map((p) => p[1]))
  const hi = Math.max(...real.map((p) => p[1]))
  const span = hi - lo || 1
  const last = values.length - 1 || 1
  const xy = real.map(([i, v]) => `${((i / last) * 100).toFixed(2)},${(H - 2 - ((v - lo) / span) * (H - 6)).toFixed(2)}`)
  const color = tokenColor(token)
  // the line stops at a value that is not there, as the time series' does
  const parts: string[][] = []
  real.forEach(([i], n) => {
    if (n === 0 || values.slice(real[n - 1][0] + 1, i).some((v) => v === null)) parts.push([])
    parts[parts.length - 1].push(xy[n])
  })
  const x = (point: string) => point.slice(0, point.indexOf(','))
  return (
    <svg aria-hidden viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" className={`pointer-events-none ${className}`} data-testid="stat-sparkline">
      {parts.map((p, n) => (
        <g key={n}>
          <polygon points={`${x(p[0])},${H} ${p.join(' ')} ${x(p[p.length - 1])},${H}`} stroke="none" style={{ fill: `color-mix(in srgb, ${color} 12%, transparent)` }} />
          <polyline points={(p.length > 1 ? p : [p[0], p[0]]).join(' ')} fill="none" strokeWidth={1.5} strokeLinecap={p.length > 1 ? undefined : 'round'} vectorEffect="non-scaling-stroke" style={{ stroke: color }} />
        </g>
      ))}
    </svg>
  )
}
