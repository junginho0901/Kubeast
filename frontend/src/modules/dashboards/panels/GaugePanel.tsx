import { displayValue, thresholdToken, tokenColor } from '../format'
import { useTranslation } from 'react-i18next'
import { fieldFor, optionsOf, valueColouring, valueToken, type PanelProps } from './common'
import { scaleSummary } from './summary'
import { bandsWithin, textSizes, thresholdBands } from './numberLook'
import { R, arcPath, arcPoint, angleOf as angleBy, barWidthOf, capOf, filledSegments, gaugeText, neutralStart, segmentArcs, segmentsOf, shapeOf } from './gauge'
import StatTileMenu from './StatTileMenu'
import WithValueLinks from './WithValueLinks'
import { Sparkline } from './StatPanel'
import { withGaps } from '../gaps'
import { itemCount, NO_VALUE_LINKS, type ItemsFor } from './valueItems'
import { seriesLinkRow } from './dataLinks'
import { useMemo, type CSSProperties, type ReactNode } from 'react'
import { useBox } from '../screenHooks'
import { dataSpan, gaugeFlagsOf, hiddenHover, nameTitle, scaleFill, seriesRange, tilesGrid, valueSet } from './valueOptions'
import ValuesCut from './ValuesCut'

// A gauge panel: each series reduced to one value, drawn on a 240° arc between the field's min and max, with the
// threshold steps as a band outside it (showThresholdMarkers). The arc is a picture beside the value written as text,
// which a screen reader reads with the series' name.

export default function GaugePanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <GaugeBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <GaugeBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

/** The least height of a tile that draws its sparkline (0 is a tile not measured yet). */
const SPARK_TILE_PX = 140

function GaugeTile({ style, token, title, children }: { style?: CSSProperties; token: string; title: string; children: (tall: boolean, box: { width: number; height: number }) => ReactNode }) {
  const [ref, box] = useBox<HTMLLIElement>()
  return (
    <li ref={ref} className="relative flex min-h-0 min-w-0 flex-col items-center justify-center" style={style} data-testid="gauge-value" data-token={token} title={title}>
      {children(box.height === 0 || box.height >= SPARK_TILE_PX, box)}
    </li>
  )
}

function GaugeBody({ panel, result, rowEnv, itemsFor }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const o = optionsOf(panel)
  const markers = o.showThresholdMarkers !== false
  const shape = shapeOf(o.shape)
  const angle = (v: number, min: number, max: number) => angleBy(v, min, max, shape)
  const width = barWidthOf(o.barWidthFactor)
  const cap = capOf(o.barShape)
  const { count: segments, spacing } = segmentsOf(o.segmentCount, o.segmentSpacing)
  const colouring = valueColouring(panel)
  const byThresholds = colouring === 'thresholds'
  const sizes = textSizes(panel)
  // effects.gradient: the filled arc changes colour at each threshold
  const gradient = (o.effects as { gradient?: unknown } | undefined)?.gradient === true
  const set = useMemo(() => valueSet(panel, result.frames), [panel, result.frames])
  // read once for the whole panel, not once for each gauge
  const span = useMemo(() => dataSpan(set.frames), [set.frames])
  const entries = set.entries
  const text = gaugeText(o.textMode, entries.length > 1)
  // the gauge's own docs: Horizontal stacks the gauges from top to bottom (Min height, with manual sizing, is each one's),
  // Vertical sets them from left to right (Min width is each one's, the panel scrolls sideways); auto fits as many as the box allows
  const { orient, minW, minH, sparkOn, thresholdLabels: labelsOn, neutral } = gaugeFlagsOf(o)
  const grid = orient === 'auto'
    ? tilesGrid('auto', entries.length, 120)
    : orient === 'horizontal'
      ? { gridTemplateColumns: 'minmax(0, 1fr)' }
      : { gridTemplateColumns: `repeat(${Math.max(1, entries.length)}, minmax(${minW}px, 1fr))` }
  return (
    <ValuesCut shown={entries.length} cut={set.cut}>
    <ul className="grid h-full min-h-0 gap-2 overflow-auto" style={grid} data-testid="gauge-panel">
      {entries.map(({ frame, value }, i) => {
        const field = fieldFor(panel, frame, i)
        const { min, max } = seriesRange(field, span)
        const shown = displayValue(value, field, panel.fieldDefaults?.noValue)
        const token = shown.token ?? valueToken(field, value, min, max, colouring)
        const state = shown.token ?? (byThresholds ? thresholdToken(value, field.thresholds, min, max) : undefined)
        const steps = field.thresholds?.steps ?? []
        const startOf = (s: { value?: number | null }, k: number) => k === 0 || s.value === null || s.value === undefined ? min : field.thresholds?.mode === 'percentage' ? min + ((max - min) * s.value) / 100 : s.value
        const bands = markers && steps.length > 0 ? steps.map((s, k) => {
          const start = startOf(s, k)
          const nextStep = steps[k + 1]
          const end = nextStep && nextStep.value !== null && nextStep.value !== undefined
            ? (field.thresholds?.mode === 'percentage' ? min + ((max - min) * nextStep.value) / 100 : nextStep.value)
            : max
          return { from: angle(start, min, max), to: angle(end, min, max), token: thresholdToken(start, field.thresholds, min, max) ?? s.color }
        }).filter((b) => b.to > b.from) : []
        const thresholdLabels = labelsOn ? steps.slice(1).map((s, k) => ({ at: angle(startOf(s, k + 1), min, max), text: displayValue(startOf(s, k + 1), field).text })) : []
        const hasValue = value !== null && Number.isFinite(value)
        const { fromMax, shownValue } = scaleFill(value, min, max)
        // a scale that ends at 0 or below is filled from its 0 end; a neutral value, where set, is the start anyway
        const hasNeutral = neutral !== null
        const startAngle = fromMax && !hasNeutral ? shape.to : neutralStart(o.neutral, min, max, shape)
        const endAngle = hasValue ? angle(value, min, max) : startAngle
        // Show labels writes the neutral value too, where the arc starts from one
        const neutralLabel = labelsOn && neutral !== null ? [{ at: startAngle, text: displayValue(neutral, field).text }] : []
        const labels = [...thresholdLabels, ...neutralLabel]
        // the filled part runs from the scale's start (or the neutral value) to the value, either way round
        const lo = Math.min(startAngle, endAngle)
        const hi = Math.max(startAngle, endAngle)
        const filled = hasValue ? filledSegments(shape.from, shape.to, segments, spacing, lo, hi) : []
        const share = (deg: number) => (deg - shape.from) / (shape.to - shape.from)
        const deg = (at: number) => shape.from + at * (shape.to - shape.from)
        const painted = gradient && (field.colouring ?? colouring) === 'thresholds' && !shown.token ? thresholdBands(field.thresholds, min, max) : []
        const arcs = painted.length > 1
          ? filled.flatMap(([a, b]) => bandsWithin(painted, share(a), share(b)).map((band) => ({ a: deg(band.from), b: deg(band.to), token: band.token })))
          : filled.map(([a, b]) => ({ a, b, token }))
        const full = segments > 1 ? segmentArcs(shape.from, shape.to, segments, spacing) : [[shape.from, shape.to] as [number, number]]
        // the gauge docs: the endpoint marker belongs to the rounded bar style (a flat or segmented arc has none)
        const dot = o.endpointMarker === 'point' && cap === 'round' && segments <= 1 && hasValue && endAngle !== startAngle ? arcPoint(endAngle, R, shape.cy) : null
        const name = field.name
        const hover = o.textMode === undefined || o.textMode === 'auto' ? '' : hiddenHover(name, shown.text, text.name, text.value)
        return (
          <GaugeTile key={`${name}-${i}`} style={minH ? { minHeight: minH } : undefined} token={token} title={hover || shown.text}>{(tall, box) => {
            // px of the written size in the picture's own units (the picture is 100 wide, scaled to its box)
            const scale = box.width > 0 && box.height > 0 ? Math.min(box.width / 100, box.height / (shape.cy + 26)) : 2
            const valueFont = sizes.value === undefined ? 14 : Math.min(28, sizes.value / scale)
            return <>
            <svg viewBox={shape.box} className={`relative max-h-64 w-full ${sparkOn && frame.values.length > 1 ? 'min-h-0 flex-1' : 'h-full'}`} aria-hidden data-shape={o.shape === 'circle' ? 'circle' : 'gauge'}>
              {full.map(([a, b], k) => <path key={k} d={arcPath(a, b, R, shape.cy)} fill="none" strokeWidth={width} strokeLinecap={segments > 1 ? 'butt' : cap} style={{ stroke: 'var(--color-slate-700)' }} />)}
              {bands.map((b, k) => <path key={k} d={arcPath(b.from, b.to, R + 7, shape.cy)} fill="none" strokeWidth={2.5} style={{ stroke: tokenColor(b.token) }} />)}
              {labels.map((l, k) => {
                const [x, y] = arcPoint(l.at, R + 13, shape.cy)
                return <text key={k} x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={5} style={{ fill: 'var(--color-slate-400)' }} data-testid="gauge-threshold-label">{l.text}</text>
              })}
              {arcs.map((arc, k) => (
                <path key={k} d={arcPath(arc.a, arc.b, R, shape.cy)} fill="none" strokeWidth={width} strokeLinecap={segments > 1 || painted.length > 1 ? 'butt' : cap} style={{ stroke: tokenColor(arc.token) }} data-testid="gauge-arc" />
              ))}
              {dot && <circle cx={dot[0]} cy={dot[1]} r={width / 2 + 1} style={{ fill: 'var(--color-ink)' }} data-testid="gauge-endpoint" />}
              {/* the value is drawn inside the box, so no margin moves it and the ring stays where its box puts it */}
              {text.value && <text x={50} y={shape.cy + (o.shape === 'circle' ? 0 : 4)} textAnchor="middle" dominantBaseline="central" fontSize={valueFont} fontWeight={600} style={{ fill: 'var(--color-ink)' }} data-testid="gauge-text">{shown.text}</text>}
            </svg>
            {/* the sparkline has its own strip under the arc and the name, so its line crosses neither; a flat tile has no room for it */}
            {sparkOn && tall && frame.values.length > 1 && <div className="relative order-last h-1/5 min-h-6 w-full shrink-0"><Sparkline values={withGaps([frame])[0].values} token={token} widthPx={120} className="absolute inset-0 h-full w-full" /></div>}
            {text.name && name !== '{}' && <span className="relative truncate text-xs text-fg-neutral-muted" title={nameTitle(name, hover, text.value)} style={sizes.title ? { fontSize: sizes.title } : undefined} data-testid="gauge-name">{name}</span>}
            {(() => {
              const menu = itemsFor(seriesLinkRow(name, frame.labels, shown.text, value), frame.labels, links)
              return itemCount(menu) > 0 ? <StatTileMenu name={name} value={shown.text} items={menu} /> : null
            })()}
            <span className="sr-only" data-testid="gauge-shown">{shown.text}</span>
            <span className="sr-only" data-testid="gauge-summary">{scaleSummary(t, field, hasNeutral ? value : shownValue, min, max, state)}</span>
          </>
          }}</GaugeTile>
        )
      })}
    </ul>
    </ValuesCut>
  )
}
