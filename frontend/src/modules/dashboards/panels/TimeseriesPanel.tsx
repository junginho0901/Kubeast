import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import '../dashboards.css'

import { alignFrames } from '../queries'
import { joinRows, withGaps } from '../gaps'
import { clickOrDouble, panByAxis, pickedRange, zoomedOut } from '../zoom'
import { formatField, formattedText, isPositionMode, reduce, tokenColor } from '../format'
import { isDateUnit, type At } from '@/utils/valueFormat'
import { formatTime } from '../zoneTime'
import { resolveColor, useForcedColors } from '../screenHooks'
import HoverCard from '@/components/ui/HoverCard'
import { widthBesideSplit } from '@/components/ui/anchored'
import { LayerContext } from '@/hooks/menuLayer'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { useColorMode } from '@/utils/colorMode'
import { hitExemplar, otherLabels, type ExemplarPoint } from '../exemplars'
import { drawOf, fieldFor, mergedCustom, optionsOf, seriesByToken, seriesText, type PanelProps } from './common'
import { customOf, drawExemplars, zonesOf, pointedSeriesOf, scaleOfSeries, legendCursorColumn, legendFitsRight, legendOf, legendValueAt, legendValueChars, plotClick, plotOptions, thresholdLead, tooltipOf, type ClickSnap, type ExemplarLayer } from './timeseries'
import { bridgeGaps, capReadout, cursorMetaOf, decimate, hiddenFrom, nearbyRows, pinTooltip, publishCursor, readoutTotal, releaseTooltip, sharedRows, stackedOrder, stackData, stackModeOf, stackPlanOf, thresholdBands, type StackMode, TOOLTIP_MAX_ROWS, tooltipRows, transformValues } from './seriesDraw'
import { seriesSummary } from './summary'
import { drawBands, NO_BANDS } from '../ai/analysis/bands'
import { AnalysisBandsNote } from '../ai/analysis/AnalysisLayer'
import GrafanaMarkNotes from './GrafanaMarkNotes'
import { drawMarks, grafanaMarksNear, type AnnotationMark, type MarkColours } from '../annotations'

import { ValueMenu, ValueMenuButton, type Anchor } from './ValueMenu'
import { seriesLinkRow } from './dataLinks'
import { ariaSortOf, initialSort, nextSort, sortedRows, type LegendSort, type SortKey } from './legendSort'
import { legendLayoutOf, legendMatchesLabels, limitRows } from './legendLayout'
import { useLegendNums } from './useLegendNums'
import { ALL_SHOWN, canInvert, hiddenOf, LEGEND_SEARCH_FROM, legendCount, legendInvert, legendNameClick, legendSortedTold, legendToggle, legendVisibleTold, seriesKeys, type LegendPick } from './legendClick'
import LegendSetButtons from './LegendSetButtons'
import { anchorOnScreen, placeTip } from './pointerMath'
import { stepOfTimes } from './valueNav'
import { followRowLink, oneClickOf } from './oneClick'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor, type ValueItems } from './valueItems'

const NO_MARKS: AnnotationMark[] = []

// what a click on the plot will do, decided at the click: the tooltip to pin, the menu to open, the link to follow
interface PinTarget { t: number; top: number | null; series: number | null }
interface ClickPlan {
  pin: PinTarget | null
  menu: { series: number; at: number; items: ValueItems; header: string } | null
  one: ReturnType<typeof oneClickOf>
}
const NO_PLAN: ClickPlan = { pin: null, menu: null, one: null }
import SeriesTable from './SeriesTable'
import type { Thresholds } from '../model'
import ExemplarTable from './ExemplarTable'
import { useCursorMetaTick } from './useCursorMetaTick'

// A time series panel drawn by uPlot. uPlot draws on a canvas, which a screen reader does not read, so the panel
// also says what it shows in words (a summary, and the values as a table from the panel menu), and
// the keyboard moves the cursor along the time axis with the values shown beside it. Its colours are the theme's
// tokens as the colour mode resolves them, the system's colours under forced colours with a dash per series to tell
// them apart, and uPlot has no animation to turn off (its README: "No transitions or animations").
// Its exemplars are one layer on the same canvas, drawn after the series (no element per point): the pointer finds the
// point under it by position, the [ and ] keys step through them, one box says the point's series, value, time and
// trace, and a click or Enter opens that trace (openTrace); the table view lists them with a button each.

export default function TimeseriesPanel(props: PanelProps) {
  // the grants the menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <TimeseriesBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <TimeseriesBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function TimeseriesBody({ panel, title, result, fromMs, toMs, timezone, syncKey, tableView, exemplars, openTrace, onZoom, annotations, analysisBands, rowEnv, onVisible, onDirty, onViewer, itemsFor }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const forced = useForcedColors()
  // the canvas holds resolved colours: a change of mode, here or in another tab, draws it again
  const colorMode = useColorMode()
  const plotHost = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  // the size the plot was last given, so a resize goes in with setSize and never builds the plot again
  const sizeNow = useRef(size)
  sizeNow.current = size
  const sized = size.width > 0 && size.height > 0
  const planted = useRef({ width: 0, height: 0 })
  // what the pointer's height is read for, set each render: a tooltip of one series (its pick), a link under the pointer (the pointer is a
  // link there) and a tooltip too long to list (the rows nearest the height). What is not read is no state, so a pointer moving up and
  // down on the same series draws nothing again; the pointed series is also kept as a ref the bold row reads
  const reads = useRef({ single: false, links: false, near: false, items: [] as ValueItems[], plotSeries: [] as (number | null)[][], hidden: new Set<number>(), mode: 'none' as StackMode })
  const pointedRef = useRef<number | null>(null)
  // whether the pointer is over this plot (the cursor of a shared one is another graph's), and the series' labels and units the cursor hook reads
  const hoverRef = useRef(false)
  const framesRef = useRef<{ labels?: Record<string, string> }[]>([])
  const fieldsRef = useRef<{ unit?: string }[]>([])
  // where and when the axes write a date, read at each drawing: a time from now moves while the chart stays
  const atRef = useRef<At>({})
  const [pointedOne, setPointedOne] = useState<number | null>(null)
  const [linkHover, setLinkHover] = useState(false)
  // the pointer's states are set only to a new value: React calls the component once more for a state set to the value it holds
  // right after a change, so every cursor move that changed nothing would still draw the panel once
  const held = useRef<{ idx: number | null; one: number | null; link: boolean; top: number | null }>({ idx: null, one: null, link: false, top: null })
  const putIdx = (i: number | null) => { if (held.current.idx !== i) { held.current.idx = i; setIdx(i) } }
  const putOne = (k: number | null) => { if (held.current.one !== k) { held.current.one = k; setPointedOne(k) } }
  const putLink = (on: boolean) => { if (held.current.link !== on) { held.current.link = on; setLinkHover(on) } }
  const putTop = (v: number | null) => { if (held.current.top !== v) { held.current.top = v; setCursorTop(v) } }
  // the width of the row that holds the plot and the legend (0 until measured, then a right legend stays where it is)
  const bodyHost = useRef<HTMLDivElement>(null)
  const [bodyWidth, setBodyWidth] = useState(0)
  // the series the viewer chose to show, held by name and labels so a refreshed answer keeps them (legendClick.ts)
  const [pick, setPick] = useState<LegendPick>(ALL_SHOWN)
  // the legend's search: it filters the legend's rows and leaves the plot as it is
  const [legendQuery, setLegendQuery] = useState('')
  // "Show all" past the legend's Limit
  const [legendAll, setLegendAll] = useState(false)
  // the legend entry under the pointer or the keys' focus: the plot dims the other series
  const [focused, setFocused] = useState<number | null>(null)
  // the legend's order after a click on a head; undefined until the first click, when the options' own order (if any) stands
  const [clicked, setClicked] = useState<LegendSort | null | undefined>(undefined)
  const [idx, setIdx] = useState<number | null>(null)
  // the y value under the pointer, which a tooltip of one series picks its series by
  const [cursorTop, setCursorTop] = useState<number | null>(null)
  const [keyboard, setKeyboard] = useState(false)
  // whether the cursor is the keys' (a shared cursor is another graph's)
  const keysRef = useRef(false)
  // the tooltip pinned where it was (its sample and y), a pointer over the plot, and the range the plot shows for the time axis moves
  const [pinned, setPinned] = useState<{ t: number; top: number | null; series: number | null } | null>(null)
  const [hovered, setHovered] = useState(false)
  const pinKey = useRef(Symbol('tooltip-pin'))
  // the tooltip box (placed on the window with position: fixed, by hand and not by a render), the last pointer place, and where a pinned
  // box was pinned, measured from the top left of the plot's host so a scroll or a resize moves it with the graph
  const tipBox = useRef<HTMLDivElement>(null)
  const pointerAt = useRef<{ x: number; y: number } | null>(null)
  const pinRel = useRef<{ x: number; y: number } | null>(null)
  const rangeNow = useRef({ fromMs, toMs })
  rangeNow.current = { fromMs, toMs }
  const pinAt = useRef<(keep: boolean, target: PinTarget | null) => void>(() => {})
  // the exemplar the pointer or the keys are on
  const [active, setActive] = useState<number | null>(null)
  // the menu a click on the plot opens: the series under the pointer, and where the pointer was
  const [pointMenu, setPointMenu] = useState<{ series: number; at: number; anchor: Anchor; items: ValueItems; header: string } | null>(null)
  const summaryId = useId()
  const custom = customOf(panel)
  const zones = zonesOf(panel, timezone)
  // a time of this panel's data as its axis writes it (a panel may draw in a zone of its own)
  const atTime = (ms: number) => formatTime(ms, zones.main ?? '')
  const legend = legendOf(panel)
  const frames = result.frames
  // worked out when the answer or the calculations change, not at each cell the pointer crosses (useLegendNums)
  const legendNums = useLegendNums(frames, legend.calcs)
  const fields = useMemo(() => {
    // the values of every series, which a scheme that runs along the value reads its range from (only then)
    const pool = isPositionMode(panel.fieldDefaults?.color?.mode) ? frames.flatMap((f) => f.values) : undefined
    return frames.map((f, i) => {
      const field = fieldFor(panel, f, i)
      // a continuous colour scheme with seriesBy colours the series by where its last (min, max) value falls among all series; a colour an override fixed stays
      const by = field.pinned ? undefined : seriesByToken(panel, f, field, pool)
      return by ? { ...field, token: by } : field
    })
  }, [frames, panel])
  const keys = useMemo(() => seriesKeys(frames.map((fr, i) => ({ name: fields[i]?.name ?? '', labels: fr.labels }))), [frames, fields])
  const hidden = useMemo(() => hiddenOf(pick, keys), [pick, keys])
  // the frames with their holes written in, on one time axis: what is drawn and pointed at (gaps.ts)
  const gapped = useMemo(() => withGaps(frames, fields.map((f) => {
    const limit = mergedCustom(customOf(panel), f.over).insertNulls
    return typeof limit === 'number' && limit > 0 ? limit / 1000 : undefined
  })), [frames, fields, panel])
  const aligned = useMemo(() => alignFrames(gapped), [gapped])
  const tokens = fields.map((f) => f.token).join(',')
  // each series stacks by its own mode and group where an override sets them; stackMode is what the pointer's reading sees
  const panelStack = stackModeOf(custom.stacking?.mode)
  const plan = useMemo(() => stackPlanOf(fields, custom.stacking), [fields, custom.stacking])
  const planKey = plan.map((p) => `${p.mode}:${p.group}:${p.negative ? '-' : '+'}`).join('|')
  const stackMode = plan.every((p) => p.mode === 'none') ? 'none' : panelStack === 'none' ? 'normal' : panelStack
  // the series an override's hideFrom leaves out of the drawing and out of the tooltip; those the legend hid are left out of the drawing too
  const vizOff = useMemo(() => hiddenFrom(fields, 'viz'), [fields])
  const tipOff = useMemo(() => hiddenFrom(fields, 'tooltip'), [fields])
  // the series an override's hideFrom.legend leaves out of the legend (they stay drawn) and the rows the legend lists
  const legendOff = useMemo(() => hiddenFrom(fields, 'legend'), [fields])
  const listed = useMemo(() => fields.map((_, i) => i).filter((i) => !legendOff.has(i)), [fields, legendOff])
  const drawHidden = useMemo(() => new Set([...hidden, ...vizOff]), [hidden, vizOff])
  // a number in spanNulls is the longest hole (ms) the line joins; the values the legend and tooltip say stay the read ones
  const nullGap = typeof custom.spanNulls === 'number' ? custom.spanNulls : 0
  const joined = useMemo(() => joinRows(aligned.times, aligned.series, gapped, plan.map((p) => p.mode !== 'none')), [aligned, gapped, plan])
  const plotSeries = useMemo(() => {
    const bridged = nullGap > 0 ? joined.map((row) => bridgeGaps(aligned.times, row, nullGap / 1000)) : joined
    const base = bridged.map((row, k) => transformValues(row, fields[k]?.over?.transform))
    return stackData(base, panelStack, drawHidden, plan)
  }, [aligned, joined, nullGap, panelStack, drawHidden, plan, fields])
  // what uPlot draws: the series cut to a min and max a pixel column where they hold more than two samples a pixel (kept while
  // the data and the width stand); the legend, tooltip and keys read the full data, a drawn point's own sample through `drawn.index`
  // a series drawn as points is not cut: the points inside a column would be lost
  const dotted = fields.some((f) => { const c = mergedCustom(custom, f.over); return c.drawStyle === 'points' || c.showPoints === 'always' })
  const drawn = useMemo(() => decimate(aligned.times, plotSeries, dotted ? 0 : size.width), [aligned.times, plotSeries, size.width, dotted])
  const drawTimes = drawn ? drawn.times : aligned.times
  const drawSeries = drawn ? drawn.series : plotSeries
  // everything that follows the cursor works in the drawing's own point numbers; a series' value at one is the sample the point shows
  const valueAt = (i: number, at: number): number | null => aligned.series[i]?.[drawn ? drawn.index[i][at] : at] ?? null
  framesRef.current = frames
  fieldsRef.current = fields
  atRef.current = { zone: panel.fieldDefaults?.zone, nowMs: panel.fieldDefaults?.nowMs }
  const showPartial = optionsOf(panel).showPartialData !== false
  const { at: leadAt, shown: thresholdsShown } = thresholdLead(fields, custom)
  const lead = fields[leadAt]
  const percentOfData = lead?.thresholds?.mode === 'percentage' && (lead?.min == null || lead?.max == null)
  const thresholdKey = `${leadAt}|${thresholdsShown}|${JSON.stringify(lead?.thresholds ?? null)}|${lead?.min ?? ''}|${lead?.max ?? ''}`
  const points = useMemo(() => exemplars?.points ?? [], [exemplars])
  // what the canvas hooks read when they run: the points, their colours and the active one
  const layer = useRef<ExemplarLayer & { points: ExemplarPoint[] }>({ points: [], fill: '', ring: '', activeRing: '', active: null })
  // the dashboard's annotations and their colours, which the draw hook reads; a change of them draws the plot again
  const marks = useRef<{ list: AnnotationMark[]; colours: MarkColours }>({ list: [], colours: { rollout: '', warning: '', event: '', query: '', note: '' } })
  const markList = annotations ?? NO_MARKS
  marks.current.list = markList
  // the analysis bands and their colour, the same way
  const bandList = analysisBands ?? NO_BANDS
  const bands = useRef<{ list: typeof bandList; colour: string }>({ list: [], colour: '' })
  bands.current.list = bandList
  const opener = useRef(openTrace)
  opener.current = openTrace
  // what a click on the plot does (set each render, from what the panel holds then)
  const prepareClick = useRef<(u: uPlot, snap: ClickSnap) => ClickPlan>(() => NO_PLAN)
  const doClick = useRef<(e: MouseEvent, plan: ClickPlan) => boolean>(() => false)
  // the drag on the time axis gives its span to the view, whichever render made the plot
  const zoomer = useRef(onZoom)
  zoomer.current = onZoom
  const zoomable = !!onZoom
  // whether the keys moved to the active exemplar: the pointer leaving the plot, or moving off the points, then keeps it
  const keyboardOn = useRef(false)

  useEffect(() => {
    const el = plotHost.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [tableView])

  useEffect(() => {
    const el = bodyHost.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setBodyWidth(Math.floor(entry.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [tableView])

  useCursorMetaTick(syncKey, tooltipOf(panel).sharedMode === 'filtered', () => hoverRef.current)

  // made again when what is drawn changes shape (series, colours, size); a new answer only goes in with setData below,
  // so a refresh does not draw the panel from nothing
  useEffect(() => {
    const el = plotHost.current
    if (!el || tableView || !sized || fields.length === 0) return
    const { width, height } = sizeNow.current
    planted.current = { width, height }
    const colors = fields.map((f) => resolveColor(forced ? 'CanvasText' : tokenColor(f.token), el))
    const fills = fields.map((f) => {
      const opacity = mergedCustom(custom, f.over).fillOpacity
      return opacity ? resolveColor(`color-mix(in srgb, ${tokenColor(f.token)} ${Math.min(100, opacity)}%, transparent)`, el) : undefined
    })
    layer.current.fill = resolveColor(forced ? 'CanvasText' : 'var(--color-ink)', el)
    layer.current.ring = resolveColor(forced ? 'Canvas' : 'var(--color-slate-800)', el)
    layer.current.activeRing = resolveColor(forced ? 'Highlight' : 'var(--color-primary-400)', el)
    const annotationColours = new Map<string, string>()
    marks.current.colours = {
      rollout: resolveColor(forced ? 'Highlight' : tokenColor('state-info'), el),
      warning: resolveColor(forced ? 'CanvasText' : tokenColor('state-warn'), el),
      event: resolveColor(forced ? 'GrayText' : 'var(--color-slate-400)', el),
      query: resolveColor(forced ? 'Highlight' : 'var(--color-primary-400)', el),
      note: resolveColor(forced ? 'CanvasText' : tokenColor('state-ok'), el),
      // resolved when a mark of that token is first drawn, then kept: a draw asks the page nothing again
      of: (token) => annotationColours.get(token) ?? annotationColours.set(token, resolveColor(forced ? 'CanvasText' : tokenColor(token), el)).get(token) as string,
    }
    bands.current.colour = resolveColor(forced ? 'Highlight' : tokenColor('state-warn'), el)
    const opts = plotOptions({
      at: () => atRef.current,
      width, height, fields, colors, fills, custom, hidden: new Set(), forced,
      axis: resolveColor(forced ? 'CanvasText' : 'var(--color-slate-400)', el),
      grid: resolveColor(forced ? 'GrayText' : 'var(--color-hairline)', el),
      fromSec: fromMs / 1000, toSec: toMs / 1000, timezone: zones.main, extraZones: zones.extra, hoverProximity: tooltipOf(panel).hoverProximity, syncKey,
      onCursor: (i, _y, u) => {
        putIdx(i)
        const r = reads.current
        // a cursor that is another graph's (shared) points at no series here
        const k = u && !(syncKey && !hoverRef.current && !keysRef.current) ? pointedSeriesOf(u, i, r.plotSeries, r.hidden, r.mode) : null
        pointedRef.current = k
        // the bold row of an open tooltip follows the pointer with no render of the panel
        plotHost.current?.querySelectorAll?.('[data-series]').forEach((row) => {
          const on = row.getAttribute('data-series') === String(k)
          row.classList.toggle('font-semibold', on)
          if (on) row.setAttribute('data-pointed', 'true')
          else row.removeAttribute('data-pointed')
        })
        putOne(r.single ? k : null)
        putLink(r.links && k !== null && itemCount(r.items[k] ?? { chips: [], links: [] }) > 0)
        putTop(r.near && u && (u.cursor.top ?? -1) >= 0 ? (u.cursor.top as number) : null)
        if (syncKey && hoverRef.current) publishCursor(syncKey, k === null ? null : { labels: framesRef.current[k]?.labels ?? {}, unit: fieldsRef.current[k]?.unit })
      },
      stack: panelStack,
      plan,
      partial: showPartial,
      mappedAxis: drawOf(panel).axisText === 'mapped',
      colourOf: (token) => resolveColor(tokenColor(token), el),
      colouring: panel.fieldDefaults?.color?.mode,
      thresholdLayer: thresholdsShown === 'off' ? undefined : {
        shown: thresholdsShown,
        member: leadAt,
        solid: drawOf(panel).thresholdLine === 'solid',
        // percentage steps with no min or max on the field are read against the data drawn (the plot asks `percentBands` for them)
        ...(percentOfData ? { bands: [], auto: { thresholds: lead.thresholds as Thresholds, min: lead?.min ?? null, max: lead?.max ?? null } } : { bands: thresholdBands(lead?.thresholds, lead?.min ?? null, lead?.max ?? null) }),
        colour: (token) => resolveColor(forced ? 'CanvasText' : tokenColor(token), el),
      },
      onPointer: (u) => {
        const pts = layer.current.points
        if (pts.length === 0) return
        const yMin = u.scales.y?.min ?? -Infinity
        const yMax = u.scales.y?.max ?? Infinity
        const hit = hitExemplar(pts, { left: u.cursor.left ?? -1, top: u.cursor.top ?? -1 }, {
          x: (s) => u.valToPos(s, 'x'), y: (v) => u.valToPos(Math.min(yMax, Math.max(yMin, v)), 'y'), t: (left) => u.posToVal(left, 'x'),
        })
        setActive((was) => (hit !== null ? hit : keyboardOn.current ? was : null))
      },
      onDraw: (u) => { drawBands(u, bands.current.list, bands.current.colour, uPlot.pxRatio); drawMarks(u, marks.current.list, marks.current.colours, uPlot.pxRatio); drawExemplars(u, layer.current, uPlot.pxRatio) },
      ...(zoomable ? { onSelect: (a: number, b: number) => { const r = pickedRange(a, b); if (r) zoomer.current?.(r.fromMs, r.toMs) } } : {}),
    })
    const u = new uPlot(opts, [drawTimes, ...drawSeries] as uPlot.AlignedData, el)
    // a click that was the end of a drag (the time axis zoom) opens nothing
    let down: { x: number; y: number } | null = null
    const press = (e: MouseEvent) => { down = { x: e.clientX, y: e.clientY } }
    // what the click was about is taken when it happens: its action may wait for a second click, and the pointer moves meanwhile
    let snap: ClickSnap = { down: null, idx: null, top: -1, trace: undefined }
    // and what it does is worked out then too (the series, its value and time, its links, the sample to pin), from the data of that moment:
    // a refresh while it waits moves the data and the series under the numbers
    let clicked: ClickPlan = NO_PLAN
    const click = plotClick({
      down: () => snap.down,
      trace: () => snap.trace,
      openTrace: () => opener.current ?? undefined,
      // a click that opens no menu pins the tooltip where it was (or lets go of it)
      point: (e) => { if (!doClick.current(e, clicked)) pinAt.current(e.ctrlKey || e.metaKey, clicked.pin) },
    })
    // where the time range can be changed a click waits for a second one: a double click zooms out and opens nothing
    const gate = clickOrDouble<MouseEvent>(click, () => !!zoomer.current)
    const onClick = (e: MouseEvent) => {
      pointerAt.current = { x: e.clientX, y: e.clientY }
      snap = { down, idx: u.cursor.idx ?? null, top: u.cursor.top ?? -1, trace: (layer.current.active === null ? undefined : layer.current.points[layer.current.active])?.traceId }
      clicked = prepareClick.current(u, snap)
      gate.click(e)
    }
    const double = () => {
      if (!gate.double() || !zoomer.current) return
      const r = zoomedOut(rangeNow.current)
      zoomer.current(r.fromMs, r.toMs)
    }
    u.over.addEventListener('mousedown', press)
    u.over.addEventListener('click', onClick)
    u.over.addEventListener('dblclick', double)
    // dragging the time axis moves the range
    const axisEl = zoomable ? (u as { root?: HTMLElement }).root?.querySelector('.u-axis') : null
    const unpan = axisEl
      ? panByAxis(axisEl as HTMLElement, { range: () => rangeNow.current, width: () => u.bbox.width / uPlot.pxRatio, now: () => Date.now(), done: (r) => zoomer.current?.(r.fromMs, r.toMs) })
      : null
    plot.current = u
    return () => {
      gate.cancel()
      unpan?.()
      u.over.removeEventListener('mousedown', press)
      u.over.removeEventListener('click', onClick)
      u.over.removeEventListener('dblclick', double)
      u.destroy()
      plot.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new answer goes in through setData below
  }, [tableView, sized, fields.length, tokens, forced, colorMode, zones.main, syncKey, zoomable, custom.drawStyle, custom.fillOpacity, custom.lineInterpolation, custom.lineWidth, custom.showPoints, custom.spanNulls === true, custom.scaleDistribution?.type, custom.scaleDistribution?.log, custom.scaleDistribution?.linearThreshold, custom.axisWidth, custom.axisGridShow, custom.axisBorderShow, custom.axisColorMode, custom.barWidthFactor, custom.axisSoftMin, custom.axisSoftMax, custom.axisPlacement, custom.pointSize, custom.lineStyle?.fill, custom.axisLabel, custom.barAlignment, custom.axisCenteredZero, custom.showValues, showPartial, panelStack, planKey, thresholdKey, drawOf(panel).thresholdLine, drawOf(panel).axisText, custom.gradientMode, JSON.stringify(custom.lineStyle?.dash ?? null), JSON.stringify(panel.fieldDefaults?.mappings ?? null), zones.extra.join(','), tooltipOf(panel).hoverProximity, fields.map((f) => `${f.fillBelowTo ?? ''}${f.colouring ?? ''}${f.pinned ?? ''}${JSON.stringify(f.over ?? null)}`).join('|'), panel.fieldDefaults?.color?.mode])

  useEffect(() => {
    const u = plot.current
    if (!u || !sized || (planted.current.width === size.width && planted.current.height === size.height)) return
    planted.current = { width: size.width, height: size.height }
    u.setSize({ width: size.width, height: size.height })
  }, [size.width, size.height, sized])

  useEffect(() => {
    const u = plot.current
    if (!u) return
    u.setScale('x', { min: fromMs / 1000, max: toMs / 1000 })
    u.setData([drawTimes, ...drawSeries] as uPlot.AlignedData)
  }, [drawTimes, drawSeries, fromMs, toMs])

  useEffect(() => { plot.current?.redraw(false) }, [markList, bandList])
  // the axes' texts are uPlot's own: they are written again when the moment they count from moves
  const nowMs = panel.fieldDefaults?.nowMs
  useEffect(() => { if (nowMs !== undefined) plot.current?.redraw(false, true) }, [nowMs])

  useEffect(() => {
    const u = plot.current
    if (!u) return
    fields.forEach((_, i) => u.setSeries(i + 1, { show: !drawHidden.has(i) }))
  }, [drawHidden, fields])

  useEffect(() => {
    const u = plot.current
    if (!u) return
    u.setSeries(focused !== null && focused < fields.length && !drawHidden.has(focused) ? focused + 1 : null, { focus: true }, false)
  }, [focused, drawHidden, fields])

  // the floating chat is told how many series are shown (counts only), and nothing once the panel is gone; a series an override hides from the drawing is not shown
  useEffect(() => { onVisible?.(legendVisibleTold(drawHidden, fields.length)) }, [drawHidden, fields.length, onVisible])
  useEffect(() => () => onVisible?.(undefined), [onVisible])
  // a legend search or a sort the viewer chose is theirs: told to the frame, which then keeps this drawing when the panel is far away
  const legendTouched = legendQuery !== '' || clicked !== undefined
  useEffect(() => { onDirty?.(legendTouched) }, [legendTouched, onDirty])
  useEffect(() => () => onDirty?.(false), [onDirty])
  // what the viewer changed (a pinned tooltip's time, the legend's order) is told to the chat as state only
  const pinnedIso = pinned && Number.isFinite(pinned.t) ? new Date(pinned.t * 1000).toISOString() : undefined
  const sortedTold = legendSortedTold(clicked, legend.calcs)
  useEffect(() => { onViewer?.(pinnedIso || sortedTold ? { ...(pinnedIso ? { tooltip_pinned_at: pinnedIso } : {}), ...(sortedTold ? { legend_sorted: sortedTold } : {}) } : undefined) }, [pinnedIso, sortedTold, onViewer])
  useEffect(() => () => onViewer?.(undefined), [onViewer])

  // a new set of points or another active one: the layer is drawn again over the same series (uPlot's redraw without
  // rebuilding paths or axes)
  const activeShown = active !== null && active < points.length ? active : null
  useEffect(() => {
    layer.current.points = points
    layer.current.active = activeShown
    plot.current?.redraw(false, false)
  }, [points, activeShown])

  // a click on the plot that opens no menu pins the tooltip (one at a time on the page, unless Ctrl or Cmd is held); the next click, Esc or a press outside lets go
  // where the tooltip hangs from, on the window: the pointer's place; for a cursor that has none (the keys', another graph's) that sample's x on the top of this graph
  const anchorNow = (): { x: number; y: number } | null => {
    if (hoverRef.current && pointerAt.current) return pointerAt.current
    const u = plot.current
    const i = held.current.idx
    if (u && i !== null && drawTimes[i] !== undefined) {
      const box = rectOf(u.over)
      const x = u.valToPos(drawTimes[i], 'x')
      if (box && Number.isFinite(x)) return { x: box.left + x, y: box.top }
    }
    if (pointerAt.current) return pointerAt.current
    const host = rectOf(plotHost.current)
    return host ? { x: host.right, y: host.top } : null
  }
  const onPage = useContext(LayerContext) === null
  const place = () => {
    const box = tipBox.current
    // no box: nothing is measured (a panel with no tooltip open does not ask the layout on each drawing)
    if (!box || typeof box.offsetWidth !== 'number') return
    const rect = rectOf(plotHost.current)
    if (!rect) return
    const from = pinRel.current ? { x: rect.left + pinRel.current.x, y: rect.top + pinRel.current.y } : anchorNow()
    if (!from) return
    // a pinned box whose graph has scrolled out of the window goes with it
    box.style.visibility = pinRel.current && !anchorOnScreen(from, { width: window.innerWidth, height: window.innerHeight }) ? 'hidden' : ''
    const at = placeTip(from, { width: box.offsetWidth, height: box.offsetHeight }, { width: widthBesideSplit(from.x, onPage), height: window.innerHeight })
    box.style.left = `${at.left}px`
    box.style.top = `${at.top}px`
  }
  const placeRef = useRef(place)
  placeRef.current = place
  // after each drawing, before it is painted: the box (its size changes with its rows) is placed again
  useLayoutEffect(() => { placeRef.current() })
  // the box follows the pointer with no drawing of the panel; a pinned one stays where it was pinned
  useEffect(() => {
    const el = plotHost.current
    if (!el) return
    const move = (e: MouseEvent) => {
      pointerAt.current = { x: e.clientX, y: e.clientY }
      if (!pinRel.current) placeRef.current()
    }
    el.addEventListener('mousemove', move, true)
    return () => el.removeEventListener('mousemove', move, true)
  }, [tableView])
  useLayoutEffect(() => { if (!pinned) pinRel.current = null }, [pinned])
  // a pinned box holds its place on the graph while the page or a panel scrolls or the window changes size, and only then
  useEffect(() => {
    if (!pinned) return
    const again = () => placeRef.current()
    window.addEventListener('scroll', again, true)
    window.addEventListener('resize', again)
    return () => {
      window.removeEventListener('scroll', again, true)
      window.removeEventListener('resize', again)
    }
  }, [pinned])
  // pinning scrolls the box once so the row of the series the pointer was on shows
  useEffect(() => {
    const box = tipBox.current
    if (!pinned || !box || pinned.series === null) return
    const row = box.querySelector<HTMLElement>(`[data-series="${pinned.series}"]`)
    const top = row ? row.offsetTop - Math.round(box.clientHeight / 2) + Math.round(row.offsetHeight / 2) : NaN
    if (Number.isFinite(top)) box.scrollTop = Math.max(0, top)
  }, [pinned])
  pinAt.current = (keep, target) => {
    if (pinned) {
      pinRel.current = null
      setPinned(null)
      releaseTooltip(pinKey.current)
      return
    }
    if (!target) return
    const host = rectOf(plotHost.current)
    const from = anchorNow()
    pinRel.current = host && from ? { x: from.x - host.left, y: from.y - host.top } : null
    setPinned(target)
    pinTooltip(pinKey.current, () => setPinned(null), keep)
  }
  useEffect(() => {
    if (!pinned) return
    const key = pinKey.current
    const off = () => { setPinned(null); releaseTooltip(key) }
    const press = (e: Event) => { if (!plotHost.current?.contains(e.target as Node)) off() }
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') off() }
    document.addEventListener('mousedown', press, true)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', press, true)
      document.removeEventListener('keydown', esc)
    }
  }, [pinned])
  useEffect(() => () => releaseTooltip(pinKey.current), [])
  // the drawn point nearest a time (drawing a long range cuts the data, so a pinned time rarely equals a drawn one); -1 outside the drawn range
  const nearestDrawn = (t: number): number => {
    const n = drawTimes.length
    if (n === 0 || t < drawTimes[0] || t > drawTimes[n - 1]) return -1
    let best = 0
    for (let i = 1; i < n; i++) if (Math.abs(drawTimes[i] - t) < Math.abs(drawTimes[best] - t)) best = i
    return best
  }
  // a pinned time that a refresh moved out of the window is let go, so the next click pins instead of letting go of nothing
  useEffect(() => {
    if (pinned && nearestDrawn(pinned.t) < 0) {
      setPinned(null)
      releaseTooltip(pinKey.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nearestDrawn reads drawTimes only
  }, [pinned, drawTimes])

  const move = (to: number | null) => {
    const u = plot.current
    if (!u || to === null || drawTimes.length === 0) {
      putIdx(null)
      u?.setCursor({ left: -10, top: -10 })
      return
    }
    const i = Math.max(0, Math.min(drawTimes.length - 1, to))
    u.setCursor({ left: u.valToPos(drawTimes[i], 'x'), top: u.bbox.height / uPlot.pxRatio / 2 })
    putIdx(i)
  }

  const step = (by: number) => {
    if (points.length === 0) return
    keyboardOn.current = true
    setActive((was) => (was === null ? (by > 0 ? 0 : points.length - 1) : Math.max(0, Math.min(points.length - 1, was + by))))
  }

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = drawTimes.length - 1
    const stepBy = e.shiftKey ? 10 : 1
    const keys: Record<string, () => void> = {
      ArrowRight: () => move((idx ?? -1) + stepBy),
      ArrowLeft: () => move((idx ?? last + 1) - stepBy),
      Home: () => move(0),
      End: () => move(last),
      p: () => {
        const u = plot.current
        // the sample the tooltip shows: a first sample a little before the range has no cursor of its own in the plot
        if (u) pinAt.current(false, prepareClick.current(u, { down: null, idx: held.current.idx ?? u.cursor.idx ?? null, top: u.cursor.top ?? -1, trace: undefined }).pin)
      },
      Escape: () => {
        move(null)
        keyboardOn.current = false
        setActive(null)
      },
      ...(points.length > 0 ? { ']': () => step(1), '[': () => step(-1) } : {}),
      ...(activeShown !== null && points[activeShown]?.traceId && openTrace ? { Enter: () => openTrace?.(points[activeShown as number].traceId as string) } : {}),
    }
    if (!keys[e.key]) return
    e.preventDefault()
    keysRef.current = e.key !== 'Escape'
    setKeyboard(e.key !== 'Escape')
    keys[e.key]()
  }

  // each series' console resources and data links, which the legend's ⋯ and a click on the plot list (worked out once per series)
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  // kept while the data, the fields and the grants stand: a cursor move redraws the panel and must not work them out again
  const seriesItems: ValueItems[] = useMemo(() => frames.map((fr, i) => {
    const last = reduce(fr.values, 'lastNotNull')
    return itemsFor(seriesLinkRow(fields[i]?.name ?? fr.name, fr.labels, formattedText(formatField(last, fields[i])), last), fr.labels, rowEnv ? (fields[i]?.links ?? links) : undefined)
  }), [frames, fields, itemsFor, links, rowEnv])
  const anyItems = useMemo(() => seriesItems.some((it) => itemCount(it) > 0), [seriesItems])
  // worked out at the click from the data of that moment: the sample and height of the click itself, not of where the pointer is by now
  prepareClick.current = (u, snap) => {
    const idxNow = snap.idx
    if (idxNow === null || drawTimes[idxNow] === undefined) return NO_PLAN
    const k = pointedSeriesOf(u, idxNow, drawSeries, drawHidden, stackMode, snap.top)
    // held by its time, so a window that moves with a refresh does not move it to another sample; a hidden tooltip has nothing to pin
    const pin = tooltipOf(panel).mode === 'none' ? null : { t: drawTimes[idxNow], top: snap.top >= 0 ? snap.top : null, series: k }
    // the clicked point's own value and time, worked out now; the legend's ⋯ keeps the series' last value
    if (k === null || itemCount(seriesItems[k] ?? { chips: [], links: [] }) === 0) return { ...NO_PLAN, pin }
    const fr = frames[k]
    const field = fields[k]
    const value = valueAt(k, idxNow)
    const valueText = formattedText(formatField(value, field))
    // the time of the sample the point shows (the point itself sits at its column's first or last sample)
    const timeMs = (aligned.times[drawn ? drawn.index[k][idxNow] : idxNow] ?? 0) * 1000
    const items = itemsFor(seriesLinkRow(field?.name ?? fr.name, fr.labels, valueText, value, timeMs, stepOfTimes(aligned.times)), fr.labels, field?.links ?? links)
    if (itemCount(items) === 0) return { ...NO_PLAN, pin }
    // a link marked one click that the menu would draw (written from this point) is followed with no menu
    const one = rowEnv?.navigate ? oneClickOf(items) : null
    // the header and the links are one snapshot of the click: a refresh that moves the data does not change either
    return { pin, one, menu: { series: k, at: idxNow, items, header: `${field?.name ?? ''} · ${valueText} · ${atTime(timeMs)}` } }
  }
  doClick.current = (e, plan) => {
    if (plan.one && rowEnv?.navigate) {
      followRowLink(plan.one, rowEnv.navigate)
      return true
    }
    if (!plan.menu) return false
    setPointMenu({ ...plan.menu, anchor: { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY } })
    return true
  }

  if (tableView) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto">
        <SeriesTable fields={fields} frames={frames} caption={title} itemsOf={anyItems ? (i) => seriesItems[i] : undefined} />
        {points.length > 0 && <ExemplarTable points={points} field={fields[0]} caption={t('dashboards.exemplars.caption', { title })} openTrace={openTrace} />}
      </div>
    )
  }

  // a pinned tooltip stays where it was pinned, at its own point and y
  const pinIdx = pinned ? nearestDrawn(pinned.t) : -1
  const pin = pinned && pinIdx >= 0 ? pinned : null
  const at = pin ? pinIdx : idx !== null && drawTimes[idx] !== undefined ? idx : null
  const topAt = pin ? pin.top : cursorTop
  // a cursor that came from another graph (a shared cursor) reads every series: its height means nothing here
  const shared = !!syncKey && !hovered && !keyboard && !pin && at !== null
  const tip = tooltipOf(panel)
  // the series under the pointer (the keys' cursor has none): a state only where a tooltip of one series or a link needs it
  const hoverSeries = at === null || shared ? null : pin ? pin.series : tip.mode === 'single' ? pointedOne : pointedRef.current
  const hoverLinks = !shared && linkHover
  const meta = frames.map((fr, i) => ({ labels: fr.labels ?? {}, unit: fields[i]?.unit }))
  // with a total or shares on, a drawing cut to a min and max a column would add samples of different moments: every row is then read at one sample, the pointed series' (else the first series') own
  const oneSample = drawn && at !== null && (tip.showTotal || tip.showPercent) && tip.mode === 'multi' ? drawn.index[hoverSeries !== null && drawn.index[hoverSeries] ? hoverSeries : 0]?.[at] : undefined
  const rowsAll = at === null ? [] : fields
    .map((_, i) => ({ i, v: oneSample === undefined ? valueAt(i, at) : (aligned.series[i]?.[oneSample] ?? null) }))
    .filter((r): r is { i: number; v: number } => !drawHidden.has(r.i) && !tipOff.has(r.i) && r.v !== null)
  // a shared cursor of a Filtered tooltip lists the series of the sender's unit and labels
  const rowsAt = shared && tip.sharedMode === 'filtered' && syncKey ? sharedRows(rowsAll, meta, cursorMetaOf(syncKey)) : rowsAll
  // of many series, the tooltip lists those nearest the pointer's height first, measured on the screen in each series' own scale
  const nearRows = (): typeof rowsAt => {
    const u = plot.current
    const at0 = at as number
    const high = (u?.bbox?.height ?? 0) / uPlot.pxRatio
    if (!u || shared || stackMode !== 'none' || topAt === null || !(high > 0) || typeof u.valToPos !== 'function') return rowsAt
    const px = rowsAt.map((r) => ({ i: r.i, v: u.valToPos(drawSeries[r.i]?.[at0] ?? r.v, scaleOfSeries(u, r.i) ?? 'y', false) }))
    const keep = new Set(nearbyRows(px, topAt, high).map((r) => r.i))
    return rowsAt.filter((r) => keep.has(r.i))
  }
  const rowsOf = (mode: typeof tip.mode) => {
    const asked = shared && mode === 'single' ? 'multi' : mode
    if (asked === 'single') {
      // the one the pointer is on, by where it is drawn; its value is the one read
      const own = hoverSeries === null ? undefined : rowsAt.find((r) => r.i === hoverSeries)
      const one = own ? [own] : tooltipRows(rowsAt, { ...tip, mode: 'single', y: null })
      return one.map((r) => ({ f: fields[r.i], i: r.i, v: r.v }))
    }
    // a pinned tooltip lists every series (it scrolls), in the panel's own order: not cut to the rows nearest the pointer
    const near = asked === 'multi' && !pin && rowsAt.length > TOOLTIP_MAX_ROWS ? nearRows() : rowsAt
    const listed = tooltipRows(near, { ...tip, mode: asked, y: null }).map((r) => ({ f: fields[r.i], i: r.i, v: r.v }))
    return stackedOrder(listed, stackMode !== 'none', tip.sort)
  }
  reads.current = { single: tip.mode === 'single', links: anyItems, near: fields.length > TOOLTIP_MAX_ROWS, items: seriesItems, plotSeries: drawSeries, hidden: drawHidden, mode: stackMode }
  const readoutAll = rowsOf(tip.mode)
  // the total and the shares are of every series the tooltip could list at this sample, not of those near the pointer's height
  const sumRows = (tip.showTotal || tip.showPercent) && tip.mode === 'multi' ? tooltipRows(rowsAt, { ...tip, mode: 'multi', y: null }) : []
  // a series whose line runs through this sample without one of its own would be missing from the sum: then none is said
  const sampleOf = (i: number): number => oneSample ?? (drawn ? drawn.index[i][at as number] : (at as number))
  const sumsShort = at !== null && fields.some((_, i) => !drawHidden.has(i) && !tipOff.has(i) && (aligned.series[i]?.[sampleOf(i)] ?? null) === null && joined[i]?.[sampleOf(i)] !== null)
  const sums = sumRows.length > 0 && !sumsShort ? readoutTotal(sumRows.map((r) => ({ v: r.v, unit: fields[r.i]?.unit }))) : null
  const shareOf = (i: number): number => sums?.shares[sumRows.findIndex((r) => r.i === i)] ?? 0
  const capped = pin ? { rows: readoutAll, more: 0 } : capReadout(readoutAll, hoverSeries)
  const readout = capped.rows
  // a hidden tooltip is still read out by the keys, as every series' values
  const spoken = tip.mode === 'none' ? rowsOf('multi') : readout
  const spokenCapped = capReadout(spoken, hoverSeries)
  const spokenMore = spokenCapped.more > 0 ? `; ${t('dashboards.chart.tooltipMore', { count: spokenCapped.more })}` : ''
  // the Grafana annotations within a hundredth of the range of the moment read
  const nearAnnotations = at === null ? NO_MARKS : grafanaMarksNear(markList, drawTimes[at], (toMs - fromMs) / 100_000)
  const readoutText = at === null ? '' : `${t('dashboards.chart.at', { time: atTime(drawTimes[at] * 1000) })}: ${spokenCapped.rows.map((r) => `${r.f.name} ${seriesText(r.v, r.f)}`).join('; ')}${spokenMore}`
  const ex = activeShown === null ? undefined : points[activeShown]
  const exValue = ex ? formattedText(formatField(ex.v, fields[0])) : ''
  const exLine = ex ? t('dashboards.exemplars.point', { n: (activeShown as number) + 1, count: points.length, series: ex.seriesName, value: exValue, time: atTime(ex.t * 1000) }) : ''
  const exHow = !ex ? '' : !ex.traceId ? t('dashboards.exemplars.noTrace') : openTrace ? t('dashboards.exemplars.open') : ''
  const exAt = ex && plot.current ? exemplarBox(plot.current, ex) : null
  // the legend table's values as written, each column as wide as its longest (7 to 14 characters: 7 keeps a header such
  // as "(not null)" whole; more for a date), which the legend's width is made from
  const legendValues = fields.map((f, i) => legend.calcs.map((_, j) => seriesText(legendNums[i][j], f)))
  // a column header is a short label of its own where there is one (full name in its title), and no column is narrower than its header
  const calcHead = (c: string) => t(`dashboards.chart.legendCalc.${c}`, { defaultValue: t(`dashboards.edit.optv.${c}`, c) })
  const headChars = (s: string) => [...s].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) > 0x2e80 ? 2 : 1), 0)
  const valueChars = legend.calcs.map((c, j) => legendValueChars(headChars(calcHead(c)), listed.map((i) => ({ chars: legendValues[i][j].length, date: isDateUnit(fields[i].unit ?? '') }))))
  // the ⋯ column of a legend row is 1.75rem wide, drawn only where some series has something to list
  // (rows an override left out of the legend do not count)
  const legendItems = listed.some((i) => itemCount(seriesItems[i]) > 0)
  const menuRem = legendItems ? 1.75 : 0
  const valuesRem = Math.round((valueChars.reduce((sum, n) => sum + 0.45 * n + 0.5, 0) + menuRem) * 100) / 100
  // while the cursor is on the plot, the legend's Last column (else its first) reads the value at the cursor, in the
  // column's own width (a right legend's fixed columns, a bottom one's least width), so no chip floats over the plot
  const cursorCol = legendCursorColumn(legend.calcs, at !== null)
  const atSeries = at === null ? [] : fields.map((_, k) => [valueAt(k, at)])
  const cursorValue = (i: number): string => legendValueAt(atSeries, fields, at === null ? null : 0, i)
  const nameChars = Math.min(24, Math.max(5, ...listed.map((i) => fields[i].name.length)))
  // a name's least: its characters up to 13 (5 at the fewest) and 3 for the dot and gap, which the table's own 8ch is never under
  const nameNeed = Math.min(13, nameChars) + 3
  // 45% of the panel at most; where the value columns and a name's least need more, up to 55%, so a value is not
  // cut to one that reads as another; the plot keeps what is left
  const legendMax = `max(45%, min(55%, calc(${nameNeed}ch + ${valuesRem}rem)))`
  // a right legend gives way to the bottom where the plot would be left under PLOT_MIN_PX: the table's least (the name's
  // `nameNeed` characters at about 7px in 12px text, and the value columns) and the gap come off the row first
  const right = legend.right && legendFitsRight(bodyWidth, legend.table, valuesRem, nameNeed)

  // a click on a name keeps that series (again: all back), with Ctrl or Cmd it shows or hides that one; the colour mark
  // shows or hides one; Ctrl or Cmd with Enter is the Ctrl click. uPlot's setSeries does the drawing, nothing is read or kept
  // a row hidden from the drawing in the panel settings does nothing when clicked (the plot would be left empty), and is not judged
  const inLegend = new Set(listed.filter((i) => !vizOff.has(i)).map((i) => keys[i]))
  const clickName = (i: number, multi: boolean) => { if (!vizOff.has(i)) setPick((before) => legendNameClick(before, keys, i, multi, inLegend)) }
  // the search and the count are of the rows the legend lists
  const searching = listed.length >= LEGEND_SEARCH_FROM
  const matchedRows = searching ? legendMatchesLabels(listed.map((i) => ({ name: fields[i].name, labels: frames[i]?.labels })), legendQuery).map((k) => listed[k]) : listed
  // a click on a column head orders the legend's rows (descending, ascending, the answer's order); the plot is not changed
  const sort = clicked !== undefined ? clicked : initialSort(optionsOf(panel).legend as { sortBy?: unknown; sortDesc?: unknown } | undefined, legend.calcs)
  const legendRows = legend.table ? sortedRows(matchedRows, fields.map((f) => f.name), legendNums, sort) : matchedRows
  const sortHead = (key: SortKey, label: string, align: string) => (
    <button
      type="button"
      className={`-my-0.5 flex min-h-6 w-full items-center gap-0.5 rounded-sm font-medium hover:bg-bg-neutral-weak/40 focus-visible:outline-2 focus-visible:outline-(--ui-focus) ${align}`}
      title={t('dashboards.chart.sortBy', { name: label })}
      data-testid="timeseries-legend-sort"
      onClick={() => setClicked(nextSort(sort, key))}
    >
      <span className="truncate">{label}</span>
      <span aria-hidden="true">{ariaSortOf(sort, key) === 'descending' ? '▼' : ariaSortOf(sort, key) === 'ascending' ? '▲' : ''}</span>
    </button>
  )
  const legendShown = legendCount(drawHidden, legendRows, listed.length)
  // the legend's Limit: the first rows, then "Show all" (the count above is of every row the filter keeps)
  const layout = legendLayoutOf(panel)
  const limited = limitRows(legendRows, layout.limit, legendAll)
  const nameClass = layout.wrap ? 'whitespace-normal [overflow-wrap:anywhere] text-left' : 'truncate'
  const moreButton = layout.limit !== null && (limited.more > 0 || legendAll) && (
    <LinkButton size="xs" className="self-start px-1" data-testid="timeseries-legend-more" aria-expanded={legendAll} onClick={() => setLegendAll((v) => !v)}>
      {legendAll ? t('dashboards.chart.legendFewer', { count: layout.limit }) : t('dashboards.chart.legendMore', { count: limited.more })}
    </LinkButton>
  )
  const searchBar = searching && (
    <div className="flex flex-wrap items-center gap-2 px-1 py-0.5">
      <TextField
        size="xsmall"
        type="search"
        value={legendQuery}
        onChange={(e) => setLegendQuery(e.target.value)}
        placeholder={t('dashboards.chart.legendSearch')}
        aria-label={t('dashboards.chart.legendSearch')}
        className="min-w-32 flex-1"
        data-testid="timeseries-legend-search"
      />
      <LegendSetButtons onAll={() => setPick(ALL_SHOWN)} onInvert={() => setPick((before) => legendInvert(before, keys, inLegend))} canInvert={canInvert(pick, keys, inLegend)} prefix="timeseries" />
      <span className="shrink-0 font-mono tabular-nums" data-testid="timeseries-legend-count">
        <span aria-hidden="true">{t('dashboards.chart.legendCount', { n: legendShown.n, of: legendShown.of })}</span>
        <span className="sr-only" role="status">{t('dashboards.chart.legendCountSr', { n: legendShown.n, of: legendShown.of })}</span>
      </span>
    </div>
  )
  // the colour mark has a 24px box of its own beside the name (a mouse or touch target, no Tab stop: Ctrl or Cmd with Enter
  // on the name does the same for the keys), so it is neither cut by the scrolling list nor over the name's text
  const nameButton = (f: (typeof fields)[number], i: number, spacing: string) => (
    <div className="flex min-w-0 max-w-full items-center" onMouseEnter={() => setFocused(i)} onMouseLeave={() => setFocused(null)} onFocus={() => setFocused(i)} onBlur={() => setFocused(null)}>
      <span
        className={`flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-bg-neutral-weak/40${drawHidden.has(i) ? ' opacity-50' : ''}`}
        title={t(vizOff.has(i) ? 'dashboards.chart.toggleLocked' : 'dashboards.chart.toggleOne', { name: f.name })}
        data-testid="timeseries-legend-dot"
        onClick={() => { if (!vizOff.has(i)) setPick((before) => legendToggle(before, keys, i, inLegend)) }}
      >
        <span className="inline-block h-2 w-2 rounded-full forced-color-adjust-none" style={{ background: tokenColor(f.token) }} />
      </span>
    <button
      type="button"
      className={`flex min-h-6 min-w-6 max-w-full items-center rounded-sm ${spacing}hover:bg-bg-neutral-weak/40 focus-visible:outline-2 focus-visible:outline-(--ui-focus) aria-[pressed=false]:opacity-50`}
      aria-pressed={!drawHidden.has(i)}
      aria-disabled={vizOff.has(i) || undefined}
      title={t(vizOff.has(i) ? 'dashboards.chart.toggleLocked' : 'dashboards.chart.toggleSeries', { name: f.name })}
      aria-label={t(vizOff.has(i) ? 'dashboards.chart.toggleLocked' : 'dashboards.chart.toggleSeries', { name: f.name })}
      data-testid="timeseries-legend-name"
      onClick={(e) => clickName(i, e.ctrlKey || e.metaKey)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault()
          clickName(i, true)
        }
      }}
    >
      <span className={nameClass}>{f.name}</span>
    </button>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col gap-2" data-testid="timeseries-panel" data-series={frames.length} data-exemplars={points.length}>
      <p id={summaryId} className="sr-only">
        {seriesSummary(t, fields, frames, fromMs, toMs)} {t('dashboards.chart.keys')}
        {points.length > 0 && ` ${t('dashboards.exemplars.summary', { count: points.length })} ${t('dashboards.exemplars.keys')}`}
        {markList.length > 0 && ` ${t('dashboards.annotations.summary', { count: markList.length, latest: markList[markList.length - 1].text })}`}
        <AnalysisBandsNote bands={bandList} />
      </p>
      <div ref={bodyHost} className={`flex min-h-0 min-w-0 flex-1 gap-2 ${right ? 'flex-row' : 'flex-col'}`} data-testid="timeseries-body" data-legend-side={right ? 'right' : 'below'}>
      <div
        ref={plotHost}
        className={`dash-plot relative min-h-0 min-w-0 flex-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ui-focus) ${(ex?.traceId && openTrace) || hoverLinks ? '[&_.u-over]:cursor-pointer' : ''}`}
        role="group"
        aria-label={title}
        aria-describedby={summaryId}
        tabIndex={0}
        onKeyDown={onKey}
        onBlur={() => { keysRef.current = false; setKeyboard(false) }}
        onMouseEnter={() => { hoverRef.current = true; setHovered(true) }}
        onMouseLeave={() => {
          hoverRef.current = false
          setHovered(false)
          if (!keyboardOn.current) setActive(null)
        }}
        data-testid="timeseries-plot"
      >
        {at !== null && readout.length > 0 && !ex && (
          <HoverCard
            ref={tipBox}
            interactive={!!pin}
            fixed
            className={`${pin ? 'select-text overflow-auto' : ''} z-30! w-max focus-visible:outline-2 focus-visible:outline-(--ui-focus)`}
            style={{ left: 0, top: 0, maxWidth: tip.maxWidth ?? 'min(28rem, calc(100vw - 10px))', ...(pin ? { maxHeight: tip.maxHeight ?? 'min(50vh, 320px)', overflowY: 'auto' as const } : tip.maxHeight ? { maxHeight: tip.maxHeight, overflowY: 'auto' as const } : {}) }}
            {...(pin ? {
              tabIndex: 0,
              role: 'group',
              'aria-label': t('dashboards.chart.series'),
              // the keys that scroll the box stay its own: the plot's would move the cursor
              onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) e.stopPropagation() },
            } : {})}
            data-testid="timeseries-readout"
            data-pinned={pin ? 'true' : undefined}
          >
            <div className="text-fg-neutral-muted">{atTime(drawTimes[at] * 1000)}</div>
            {readout.map((r) => (
              <div key={r.i} className={`flex items-center gap-1.5 whitespace-nowrap ${r.i === hoverSeries ? 'font-semibold' : ''}`} data-series={r.i} data-pointed={r.i === hoverSeries ? 'true' : undefined}>
                <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: tokenColor(r.f.token) }} />
                <span className="truncate">{r.f.name}</span>
                <span className="ml-auto pl-2 font-mono">{seriesText(r.v, r.f)}</span>
                {sums && tip.showPercent && <span className="w-12 text-right font-mono text-fg-neutral-muted" data-testid="timeseries-readout-share">{`${shareOf(r.i).toFixed(1)}%`}</span>}
              </div>
            ))}
            {capped.more > 0 && <div className="text-fg-neutral-muted" data-testid="timeseries-readout-more">{t('dashboards.chart.tooltipMore', { count: capped.more })}</div>}
            {sumsShort && tip.mode === 'multi' && (tip.showTotal || tip.showPercent) && <div className="text-fg-neutral-muted" data-testid="timeseries-readout-no-total">{t('dashboards.chart.tooltipNoTotal')}</div>}
            {sums && tip.showTotal && (
              <div className="flex items-center gap-1.5 border-t border-stroke-neutral-weak pt-0.5 font-semibold" data-testid="timeseries-readout-total">
                <span>{t('dashboards.chart.tooltipTotal')}</span>
                <span className="ml-auto pl-2 font-mono">{formattedText(formatField(sums.total, fields[sumRows[0].i]))}</span>
              </div>
            )}
            <GrafanaMarkNotes marks={nearAnnotations} pinned={!!pin} />
            {pin && <div className="text-fg-neutral-muted" data-testid="timeseries-pinned-note">{t('dashboards.chart.tooltipPinned')}</div>}
            {hoverLinks && <div className="text-fg-neutral-muted" data-testid="timeseries-point-hint">{t('dashboards.links.pointHint')}</div>}
          </HoverCard>
        )}
        {ex && (
          <HoverCard
            className="max-w-[70%] text-fg-neutral"
            x={exAt?.left ?? 0}
            y={exAt?.top ?? 4}
            style={exAt ? undefined : { left: 'auto', right: 4 }}
            data-testid="exemplar-box"
            data-trace={ex.traceId ?? ''}
          >
            <div className="text-fg-neutral-muted">{atTime(ex.t * 1000)}</div>
            <div className="truncate">{ex.seriesName}</div>
            <div className="font-mono">{exValue}</div>
            <div className="font-mono [overflow-wrap:anywhere]">{ex.traceId ? t('dashboards.exemplars.trace', { id: ex.traceId }) : t('dashboards.exemplars.noTrace')}</div>
            {otherLabels(ex) && <div className="text-fg-neutral-muted [overflow-wrap:anywhere]">{otherLabels(ex)}</div>}
            {exHow && ex.traceId && <div className="text-fg-neutral-muted">{exHow}</div>}
          </HoverCard>
        )}
      </div>
      {pointMenu && (
        <ValueMenu
          items={pointMenu.items}
          anchor={pointMenu.anchor}
          header={pointMenu.header}
          onClose={(restore) => { setPointMenu(null); if (restore) plotHost.current?.focus() }}
          chipTestId="timeseries-point-chip"
          linkTestId="timeseries-point-link"
          listTestId="timeseries-point-menu"
        />
      )}
      <p className="sr-only" aria-live="polite">{keyboard ? (ex && keyboardOn.current ? `${exLine} ${exHow}` : readoutText) : ''}</p>
      {legend.show && legend.table && listed.length > 0 && (
        <div className={`overflow-auto text-xs text-fg-neutral-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ui-focus) ${right ? 'shrink-0' : 'max-h-[calc(40%-0.5rem)]'}`}
          // on the right the legend is as wide as its longest name (24ch at most) and its value columns, and the name
          // column (which takes what is left and cuts to fit) gives way where that is more than the legend's most
          style={right ? (layout.width ? { width: layout.width, maxWidth: legendMax } : { width: `min(${legendMax}, calc(${nameChars + 3}ch + ${valuesRem}rem))`, maxWidth: legendMax }) : undefined}
          role="group"
          aria-label={t('dashboards.chart.series')}
          tabIndex={0}
          data-testid="timeseries-legend">
          {searchBar}
          <Table size="dense" fixed={right} className="text-left" style={right ? { minWidth: `calc(8ch + ${valuesRem}rem)` } : undefined}>
            {right && <colgroup><col />{legend.calcs.map((c, j) => <col key={c} className="font-mono" style={{ width: `calc(${valueChars[j]}ch + 0.5rem)` }} />)}{legendItems && <col style={{ width: '1.75rem' }} />}</colgroup>}
            <thead>
              <tr>
                <th scope="col" className="px-1 py-0.5 font-medium" aria-sort={ariaSortOf(sort, 'name')}>{sortHead('name', t('dashboards.chart.series'), 'text-left')}</th>
                {legend.calcs.map((c, j) => j === cursorCol
                  ? <th key={c} scope="col" className="overflow-hidden whitespace-nowrap py-0.5 pl-1.5 pr-0.5 text-right font-medium" title={t('dashboards.chart.legendCursorTitle')} data-testid="timeseries-legend-cursor-head">{t('dashboards.chart.legendCursor')}</th>
                  : <th key={c} scope="col" className="overflow-hidden whitespace-nowrap py-0.5 pl-1.5 pr-0.5 text-right font-medium" title={t(`dashboards.edit.optv.${c}`, c)} aria-sort={ariaSortOf(sort, j)}>{sortHead(j, calcHead(c), 'justify-end')}</th>)}
                {legendItems && <th scope="col" className="w-7 px-0"><span className="sr-only">{t('dashboards.links.dataLinks')}</span></th>}
              </tr>
            </thead>
            <tbody>
              {limited.rows.map((i) => { const f = fields[i]; return (
                <tr key={`${f.name}-${i}`} className="group/vrow border-t border-stroke-neutral-muted aria-[pressed=false]:opacity-50">
                  <td className="w-full min-w-[8ch] max-w-0 px-1">
                    {nameButton(f, i, '')}
                  </td>
                  {legend.calcs.map((c, j) => {
                    const shown = j === cursorCol ? cursorValue(i) : legendValues[i][j]
                    return <td key={c} className={`pl-1.5 pr-0.5 text-right font-mono tabular-nums text-fg-neutral${right ? ' overflow-hidden text-ellipsis whitespace-nowrap' : ''}`} title={shown} data-testid="timeseries-legend-value" data-at-cursor={j === cursorCol ? 'true' : undefined} style={j === cursorCol && !right ? { minWidth: `${valueChars[j]}ch` } : undefined}>{shown}</td>
                  })}
                  {legendItems && <td className="w-7 px-0 text-right"><ValueMenuButton name={f.name} items={seriesItems[i]} testId="timeseries-row-menu" chipTestId="timeseries-row-chip" linkTestId="timeseries-row-link" /></td>}
                </tr>
              )})}
            </tbody>
          </Table>
          {moreButton}
        </div>
      )}
      {legend.show && !legend.table && listed.length > 0 && (
        <div className={`flex min-h-0 flex-col text-xs text-fg-neutral-muted ${right ? 'max-w-[40%]' : 'max-h-[35%]'}`} data-testid="timeseries-legend-box">
          {searchBar}
          <ul className={`flex gap-x-3 gap-y-0.5 overflow-auto ${right ? 'flex-col' : 'flex-wrap'}`} data-testid="timeseries-legend">
            {limited.rows.map((i) => { const f = fields[i]; return (
              <li key={`${f.name}-${i}`} className="group/vrow flex min-w-0 items-center gap-0.5">
                {nameButton(f, i, 'px-1 ')}
                <ValueMenuButton name={f.name} items={seriesItems[i]} testId="timeseries-row-menu" chipTestId="timeseries-row-chip" linkTestId="timeseries-row-link" />
              </li>
            )})}
          </ul>
          {moreButton}
        </div>
      )}
      </div>
    </div>
  )
}

/** An element's place on the window, none where it cannot say (a test's stand-in element). */
function rectOf(el: Element | null | undefined): DOMRect | null {
  return el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
}

/** Where an exemplar's box goes in the plot's host, in CSS pixels: beside its point, inside the plotting area. */
function exemplarBox(u: uPlot, p: ExemplarPoint): { left: number; top: number } | null {
  const x = u.valToPos(p.t, 'x')
  const yMin = u.scales.y?.min ?? -Infinity
  const yMax = u.scales.y?.max ?? Infinity
  const y = u.valToPos(Math.min(yMax, Math.max(yMin, p.v)), 'y')
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const left0 = u.bbox.left / uPlot.pxRatio
  const top0 = u.bbox.top / uPlot.pxRatio
  const w = u.bbox.width / uPlot.pxRatio
  // to the right of the point, or to its left in the right half
  return { left: left0 + (x > w / 2 ? Math.max(0, x - 180) : x + 10), top: top0 + Math.max(0, y - 10) }
}
