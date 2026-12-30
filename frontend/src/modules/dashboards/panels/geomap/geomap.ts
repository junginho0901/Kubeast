// A geomap's markers, made from the series a panel's queries already read: a series is a point when its labels name where
// it is (lat and lon, or the label names the layer's location option gives, as Grafana writes it: layers[0].location
// {mode: coords, latitude, longitude}). Drawn on the land outline that ships inside the console (Natural Earth,
// public domain: ./worldLand.ts), so no map tile is ever fetched from outside.

import { displayValue, seriesName, thresholdToken, tokenOfGrafanaColor } from '../../format'
import type { Panel } from '../../model'
import type { Frame } from '../../queries'
import { LineGeometry, point, splitAtDateLine, type Geometry, type LonLat } from '../../transforms/geometry'
import { LAT_NAMES, locate, LON_NAMES, type NotRunWhy, type PlaceReader } from '../../transforms/locate'
import type { PlaceKind } from '../../transforms/places'
import { fieldName, type Table } from '../../transforms/types'
import { fieldFor, optionsOf, rangeOf, reduced } from '../common'
import { wheelZoomDir } from '../pointerMath'

/** The most markers drawn: the series limit of a panel's read. */
export const GEO_MAX = 500
/** The most marker layers drawn; the others are named with the layers not drawn. */
export const GEO_LAYERS_MAX = 10
/** The most points of lines drawn, over all of a panel's lines; the rest are counted. */
export const GEO_LINE_MAX = 5000

export interface GeoPoint {
  name: string
  lat: number
  lon: number
  value: number | null
  token: string
  // the marker's radius in the drawing's units
  radius: number
  // the series' own field, to write its value
  index: number
  // the layer's fill opacity and the words written beside the marker, where it gives them
  opacity?: number
  label?: string
  // the colour is the layer's fixed one, which the thresholds say nothing about
  fixed?: true
}

export interface GeoView {
  // the centre and how many degrees of longitude the drawing spans
  lat: number
  lon: number
  span: number
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

function coord(labels: Record<string, string>, names: string[], max: number): number | null {
  for (const n of names) {
    const raw = labels[n]
    if (raw === undefined || raw.trim() === '') continue
    const v = Number(raw)
    if (Number.isFinite(v) && Math.abs(v) <= max) return v
  }
  return null
}

function layerOf(panel: Panel): Record<string, unknown> {
  const layers = optionsOf(panel).layers
  return rec(Array.isArray(layers) ? layers[0] : undefined)
}

const spanOf = (zoom: number): number => Math.min(360, 360 / 2 ** Math.max(0, zoom - 1))
const WORLD: GeoView = { lat: 0, lon: 0, span: 360 }
// the fewest degrees a fitted view spans, and the room left around its points
const FIT_SPAN_MIN = 10
const FIT_ROOM = 1.2

/** The id of the view where it names neither the world, coordinates nor a fit: a country's name or code, when it is one. */
export function viewPlace(panel: Panel): string {
  const id = str(rec(optionsOf(panel).view).id)
  return id === '' || id === 'zero' || id === 'coords' || id === 'fit' ? '' : id
}

/**
 * The view of the options: Grafana's view {lat, lon, zoom}; `fit` takes in every marker given; a country we have is
 * centred on at the zoom written; the whole world otherwise.
 */
export function viewOf(panel: Panel, points: readonly { lat: number; lon: number }[] = [], places: PlaceReader = NO_PLACES): GeoView {
  const v = rec(optionsOf(panel).view)
  const zoom = num(v.zoom)
  if (v.id === 'coords' && zoom !== null && num(v.lat) !== null && num(v.lon) !== null) {
    return { lat: v.lat as number, lon: v.lon as number, span: spanOf(zoom) }
  }
  if (v.id === 'fit' && points.length > 0) {
    const lats = points.map((p) => p.lat)
    const lons = points.map((p) => p.lon)
    const [south, north, west, east] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)]
    const span = Math.min(360, Math.max(FIT_SPAN_MIN, Math.max(east - west, (north - south) * 2) * FIT_ROOM))
    return { lat: (south + north) / 2, lon: (west + east) / 2, span }
  }
  const id = viewPlace(panel)
  if (id) {
    const table = places('countries')
    const place = table && table !== 'failed' ? table.get(id.replaceAll('-', ' ').toUpperCase()) : undefined
    if (place) return { lat: place.lat, lon: place.lon, span: spanOf(zoom ?? 1) }
  }
  return WORLD
}

export interface GeoLine {
  name: string
  coords: LonLat[]
}

type Unplaced = { need: PlaceKind } | { stopped: { why: NotRunWhy; detail: string } }
type Placements = { placed: Placed[]; same: number } | Unplaced

export interface GeoMarks {
  points: GeoPoint[]
  lines: GeoLine[]
  // the series of the markers, which a marker's index picks from
  frames: Frame[]
  noPlace: number
  left: number
  hidden: number
  linesCut: number
  need?: PlaceKind
  stopped?: { why: NotRunWhy; detail: string }
}

interface Placed {
  frame: Frame
  at: Geometry | null
}

const NO_PLACES: PlaceReader = () => undefined

// The rows of tables that hold places (a place column, or the fields the layer's location needs), each a frame of the one
// value the marker takes; rows with the same labels at one place are one marker: the row of the latest moment, of
// several the last. The others of that moment are counted as hidden; earlier moments are not. Null when no table holds
// places.
function placedRows(layer: Record<string, unknown>, tables: Table[], location: Record<string, unknown>, places: PlaceReader): Placements | null {
  const style = rec(rec(layer.config).style)
  const chosen = str(rec(style.size).field) || str(rec(style.color).field)
  // each marker with its moment, how many rows it has of that moment and how many with no time
  const out = new Map<string, Placed & { moment: number; rows: number; timeless: number }>()
  // columns that say where a row is, which are never what it measures
  const where = new Set([...LAT_NAMES, ...LON_NAMES, 'geohash', str(location.latitude).toLowerCase(), str(location.longitude).toLowerCase()])
  let held = false
  for (const t of tables) {
    const l = locate(t, location, places)
    if (l && 'need' in l) return { need: l.need }
    if (l && 'why' in l) return { stopped: l }
    if (!l) continue
    held = true
    const rest = t.fields.filter((f) => !l.used.includes(f) && !f.geo)
    const value = t.fields.find((f) => fieldName(f) === chosen && f.type === 'number') ?? rest.find((f) => f.type === 'number' && !f.coordinate && !where.has(fieldName(f).toLowerCase()))
    const named = rest.find((f) => f.type === 'string')
    const time = t.fields.find((f) => f.type === 'time')
    l.values.forEach((at, i) => {
      const labels: Record<string, string> = { ...(value?.labels ?? {}) }
      for (const f of t.fields) if (f.type === 'string' && typeof f.values[i] === 'string') labels[fieldName(f)] = f.values[i] as string
      // with no column that names a row, its labels do, as they name a series
      const name = String(named?.values[i] ?? '') || (Object.keys(labels).length > 0 ? seriesName(labels) : `${t.name ?? t.refId ?? ''} ${i + 1}`.trim())
      const v = value?.values[i]
      const frame: Frame = { refId: value?.refId ?? t.refId ?? '', name, labels, times: [i], values: [typeof v === 'number' && Number.isFinite(v) ? v : null], timeless: true }
      const key = at ? `${JSON.stringify(labels)}\n${name}\n${String(at)}` : `\n${out.size}`
      // a row with no time is before any with one, and is no earlier moment of it: it stays counted as hidden
      const when = time?.values[i]
      const moment = when === null || when === undefined || when === '' || !Number.isFinite(Number(when)) ? -Infinity : Number(when)
      const had = out.get(key)
      const timeless = (had?.timeless ?? 0) + (moment === -Infinity ? 1 : 0)
      if (had && moment < had.moment) had.timeless = timeless
      else out.set(key, { frame, at, moment, timeless, rows: had?.moment === moment ? had.rows + 1 : 1 })
    })
  }
  const markers = [...out.values()]
  return held ? { placed: markers, same: markers.reduce((n, m) => n + m.rows - 1 + (m.moment === -Infinity ? 0 : m.timeless), 0) } : null
}

// A series' place read from its labels: the coordinates, or for the layer's geohash and lookup modes the same reading the
// spatial transformation gives a table
function placedSeries(frames: Frame[], location: Record<string, unknown>, places: PlaceReader): Placements {
  if (location.mode === 'geohash' || location.mode === 'lookup') {
    const out: Placed[] = []
    for (const frame of frames) {
      const row: Table = { fields: Object.entries(frame.labels).map(([name, v]) => ({ name, type: 'string' as const, values: [v] })) }
      const l = locate(row, location, places)
      if (l && 'need' in l) return { need: l.need }
      // a table that cannot be read, or that the console has not got, is said instead of an empty map
      if (l && 'why' in l) return { stopped: l }
      out.push({ frame, at: l?.values[0] ?? null })
    }
    return { placed: out, same: 0 }
  }
  const latNames = str(location.latitude) ? [str(location.latitude), ...LAT_NAMES] : LAT_NAMES
  const lonNames = str(location.longitude) ? [str(location.longitude), ...LON_NAMES] : LON_NAMES
  return {
    same: 0,
    placed: frames.map((frame) => {
      const lat = coord(frame.labels, latNames, 90)
      const lon = coord(frame.labels, lonNames, 180)
      return { frame, at: lat === null || lon === null ? null : point(lat, lon) }
    }),
  }
}

/**
 * The markers and lines of a panel: of the rows of the transformed tables when they hold places, else of its series. At
 * most GEO_MAX, one with no usable place left out and counted; `hidden` counts the rows that are under another's marker.
 * `need` is a place table still to be read, `stopped` why the places cannot be read at all.
 */
export function geoPoints(panel: Panel, frames: Frame[], tables?: Table[], places: PlaceReader = NO_PLACES, layer: Record<string, unknown> = layerOf(panel), lineRoom: number = GEO_LINE_MAX): GeoMarks {
  const location = rec(layer.location)
  const got = (tables ? placedRows(layer, tables, location, places) : null) ?? placedSeries(frames, location, places)
  if (!('placed' in got)) return { points: [], lines: [], frames: [], noPlace: 0, left: 0, hidden: 0, linesCut: 0, ...got }
  const placed = got.placed
  const used = placed.slice(0, GEO_MAX).map((p) => p.frame)
  const values = used.map((f) => reduced(panel, f))
  const { min, max } = rangeOf(panel.fieldDefaults ?? {}, values)
  const style = rec(rec(layer.config).style)
  const size = rec(style.size)
  // a fixed colour of the layer stands where it names no field to colour by; else the thresholds colour, as before
  const colour = str(rec(style.color).field) ? '' : str(rec(style.color).fixed)
  const opacity = num(style.opacity)
  const lo = Math.max(1, num(size.min) ?? 3)
  const hi = Math.max(lo, num(size.max) ?? 12)
  const fixed = num(size.fixed)
  let noPlace = 0
  let room = lineRoom
  let linesCut = 0
  const taken = new Set<string>()
  let stacked = 0
  const points: GeoPoint[] = []
  const lines: GeoLine[] = []
  used.forEach((f, i) => {
    const at = placed[i].at
    if (at instanceof LineGeometry) {
      // a line of one point draws nothing, so less room than two is none
      const coords = room < 2 ? [] : at.coordinates.slice(0, room)
      room -= coords.length
      linesCut += at.coordinates.length - coords.length
      if (coords.length > 0) lines.push({ name: f.name, coords })
      return
    }
    if (!at) {
      noPlace += 1
      return
    }
    const [lon, lat] = at.coordinates
    const v = values[i]
    const f2 = fieldFor(panel, f, i)
    const token = colour ? tokenOfGrafanaColor(colour) : thresholdToken(v, f2.thresholds, min, max) ?? 'series-1'
    const share = v !== null && max > min ? Math.min(1, Math.max(0, (v - min) / (max - min))) : 0
    const spot = `${lon},${lat}`
    if (taken.has(spot)) stacked += 1
    taken.add(spot)
    points.push({ name: f.name, lat, lon, value: v, token, radius: fixed !== null && size.field === undefined ? Math.max(1, fixed) : lo + share * (hi - lo), index: i, ...(opacity !== null ? { opacity: Math.min(1, Math.max(0, opacity)) } : {}), ...(colour ? { fixed: true as const } : {}), ...labelOf(rec(style.text), f, v === null ? '' : displayValue(v, f2, panel.fieldDefaults?.noValue).text) })
  })
  return { points, lines, frames: used, noPlace, left: Math.max(0, placed.length - GEO_MAX), hidden: got.same + stacked, linesCut }
}

function labelOf(text: Record<string, unknown>, frame: Frame, value: string): { label?: string } {
  const field = str(text.field)
  const byField = text.mode === 'field' || (!text.mode && field !== '')
  const label = byField ? frame.labels[field] ?? (field === 'Value' ? value : '') : str(text.fixed)
  return label ? { label: label.slice(0, 60) } : {}
}

const layersOf = (panel: Panel): Record<string, unknown>[] => {
  const layers = optionsOf(panel).layers
  return Array.isArray(layers) ? layers.map(rec) : []
}
const isMarkers = (l: Record<string, unknown>): boolean => l.type === undefined || l.type === '' || l.type === 'markers'

const markerLayers = (panel: Panel): Record<string, unknown>[] => layersOf(panel).filter(isMarkers)

/** The layers that are not drawn, by name (or type): those of another type, and marker layers past GEO_LAYERS_MAX. */
export const layersLeft = (panel: Panel): string[] => [...layersOf(panel).filter((l) => !isMarkers(l)), ...markerLayers(panel).slice(GEO_LAYERS_MAX)].map((l) => (str(l.name) || str(l.type) || 'markers').slice(0, 80))

/** Whether a marker layer asks for an icon or a turn, which are drawn as dots. */
export const asDots = (panel: Panel): boolean => markerLayers(panel).slice(0, GEO_LAYERS_MAX).some((l) => {
  const style = rec(rec(l.config).style)
  const symbol = str(rec(style.symbol).fixed)
  const turn = rec(style.rotation)
  return (symbol !== '' && !symbol.endsWith('circle.svg')) || !!num(turn.fixed) || str(turn.field) !== ''
})

// the query a layer is held to (filterData byRefId), where it says one
const refOf = (l: Record<string, unknown>): string => (rec(l.filterData).id === 'byRefId' ? str(rec(l.filterData).options) : '')

/**
 * The markers and lines of the first GEO_LAYERS_MAX marker layers, at most GEO_MAX markers and GEO_LINE_MAX points of
 * lines over all. With one marker layer, or none, this is geoPoints of the first. With several, a layer held to a query
 * reads that query's answer only, and the rows left out are added up over the queries read.
 */
export function geoLayers(panel: Panel, frames: Frame[], tables?: Table[], places: PlaceReader = NO_PLACES): GeoMarks {
  const marking = markerLayers(panel).slice(0, GEO_LAYERS_MAX)
  if (marking.length <= 1) return geoPoints(panel, frames, tables, places, marking[0] ?? layerOf(panel))
  let room = GEO_LINE_MAX
  const refs = marking.map(refOf)
  const each = marking.map((l, i) => {
    const ref = refs[i]
    const got = geoPoints(panel, ref ? frames.filter((f) => f.refId === ref) : frames, ref ? tables?.filter((t) => t.refId === ref) : tables, places, l, room)
    room -= got.lines.reduce((n, line) => n + line.coords.length, 0)
    return got
  })
  // layers that read the same rows would count one row twice: those of one query are counted once, and where a layer
  // reads every query, only such layers are counted, as they read all the rows
  const counts = refs.includes('') ? [''] : [...new Set(refs)]
  const groups = counts.map((r) => each.filter((_, i) => refs[i] === r))
  const counted = (pick: (g: GeoMarks) => number, of: (...n: number[]) => number) => groups.reduce((n, group) => n + of(...group.map(pick)), 0)
  const out: GeoMarks = { points: [], lines: [], frames: [], noPlace: counted((g) => g.noPlace, Math.min), left: counted((g) => g.left, Math.max), hidden: counted((g) => g.hidden, Math.max), linesCut: each.reduce((n, g) => n + g.linesCut, 0) }
  for (const g of each) {
    const fits = GEO_MAX - out.points.length
    out.points.push(...g.points.slice(0, fits).map((p) => ({ ...p, index: p.index + out.frames.length })))
    out.left += Math.max(0, g.points.length - fits)
    out.frames.push(...g.frames)
    out.lines.push(...g.lines)
    out.need ??= g.need
    out.stopped ??= g.stopped
  }
  return out
}

/** A line as one SVG path in the drawing's units, cut at the date line. */
export function linePath(coords: LonLat[], view: GeoView): string {
  return splitAtDateLine(coords).map((run) => run.map(([lon, lat], i) => {
    const p = project(view, lat, lon)
    return `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`
  }).join('')).join('')
}

/** A longitude, latitude as x, y of the drawing (equirectangular: x grows east, y grows south), the view's centre at its middle. */
export function project(view: GeoView, lat: number, lon: number): { x: number; y: number } {
  return { x: ((lon - view.lon) / view.span) * WIDTH + WIDTH / 2, y: HEIGHT / 2 - ((lat - view.lat) / view.span) * WIDTH }
}

export const WIDTH = 1000
/** The drawing's height: the world's two to one. */
export const HEIGHT = 500

/** The land rings (tenths of a degree, "x,y,x,y...") as one SVG path in the drawing's units. */
export function landPath(rings: readonly string[], view: GeoView): string {
  const parts: string[] = []
  for (const ring of rings) {
    const n = ring.split(',').map(Number)
    let d = ''
    for (let i = 0; i + 1 < n.length; i += 2) {
      const p = project(view, n[i + 1] / 10, n[i] / 10)
      d += `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`
    }
    parts.push(`${d}Z`)
  }
  return parts.join('')
}

/** The fewest degrees of longitude the map can be zoomed to, and the factor of one step. */
export const GEO_SPAN_MIN = 2
export const GEO_STEP = 1.5

/** The view after a zoom step about its centre: 1.5 times closer or wider, between GEO_SPAN_MIN degrees and the whole world. */
export function zoomView(view: GeoView, dir: 'in' | 'out'): GeoView {
  const span = dir === 'in' ? view.span / GEO_STEP : view.span * GEO_STEP
  return { ...view, span: Math.round(Math.min(360, Math.max(GEO_SPAN_MIN, span)) * 100) / 100 }
}

/** The view moved by a drag of `dx`, `dy` drawing units (the map follows the pointer), the centre held inside the world. */
export function panView(view: GeoView, dx: number, dy: number): GeoView {
  const per = view.span / WIDTH
  return { lat: Math.min(85, Math.max(-85, view.lat + dy * per)), lon: Math.min(180, Math.max(-180, view.lon - dx * per)), span: view.span }
}

/** The view after a wheel turn: zoomed by Ctrl (or Cmd) with the wheel, the same view for a plain wheel (which scrolls the page). */
export function wheelView(view: GeoView, e: { ctrlKey: boolean; metaKey: boolean; deltaY: number }): GeoView {
  const dir = wheelZoomDir(e)
  return dir ? zoomView(view, dir) : view
}

/** How many drawing units one pixel of the box is: the drawing is fitted to the box's width or to twice its height, whichever is smaller. */
export function unitsPerPixel(box: { width: number; height: number }): number {
  return WIDTH / Math.max(1, Math.min(box.width, box.height * 2))
}

/** The view a drag leads to: from the view when the press began, by the pointer's distance in drawing units. */
export function dragView(start: { x: number; y: number; view: GeoView }, now: { x: number; y: number }, box: { width: number; height: number }): GeoView {
  const unit = unitsPerPixel(box)
  return panView(start.view, (now.x - start.x) * unit, (now.y - start.y) * unit)
}

/** A scale bar for the view: a length in drawing units near 120 and the round distance it stands for at the centre's latitude, in km. */
export function scaleBar(view: GeoView): { width: number; km: number } {
  const kmPerUnit = (view.span / WIDTH) * 111.32 * Math.max(0.05, Math.cos((view.lat * Math.PI) / 180))
  const raw = kmPerUnit * 120
  const pow = 10 ** Math.floor(Math.log10(raw))
  const lead = raw / pow
  const km = (lead >= 5 ? 5 : lead >= 2 ? 2 : 1) * pow
  return { width: km / kmPerUnit, km }
}

export interface GeoLegendEntry {
  token: string
  count: number
  // the step's value the colour starts at, null for the first (base) step, a fixed colour or one the thresholds do not hold
  from: number | null
  // a layer's fixed colour
  fixed?: true
}

/** The legend of the markers' colours: each colour the markers use, how many wear it, and the threshold it starts at, in the thresholds' order. */
export function geoLegend(panel: Panel, points: readonly GeoPoint[]): GeoLegendEntry[] {
  const steps = panel.fieldDefaults?.thresholds?.steps ?? []
  const count = new Map<string, GeoLegendEntry>()
  for (const p of points) {
    const key = `${p.fixed ? 'fixed' : ''} ${p.token}`
    const had = count.get(key)
    if (had) had.count += 1
    else count.set(key, { token: p.token, count: 1, from: p.fixed ? null : steps.find((s) => s.color === p.token)?.value ?? null, ...(p.fixed ? { fixed: true as const } : {}) })
  }
  const rank = (e: GeoLegendEntry) => { const i = e.fixed ? -1 : steps.findIndex((s) => s.color === e.token); return i < 0 ? steps.length : i }
  return [...count.values()].sort((a, b) => rank(a) - rank(b))
}
