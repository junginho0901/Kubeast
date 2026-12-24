// The transformations fieldLookup and spatial (Grafana's ids and option keys). Both only add to the tables they are
// given, from what those hold and the place tables of the console. An option that changes what a step means and is not
// known leaves the step unrun with its reason; any other unknown key is listed and left as it is.

import { center, heading, isGeometry, lineLength, LineGeometry, point, ringArea, type Geometry, type LonLat } from './geometry'
import { fieldBy, locate, lookupCodes, lookupTable, OUTSIDE_CODES, type Located, type Outside, type PlaceReader, type Stop } from './locate'
import type { Place } from './places'
import { fieldName, rowCount, type Field, type Table } from './types'

export interface GeoResult {
  tables: Table[]
  unused: string[]
  outside?: Outside
}

export const PLACE_TRANSFORMS = ['fieldLookup', 'spatial'] as const
export const SPATIAL_ACTIONS = ['prepare', 'calculate', 'modify']
export const CALCS = ['heading', 'distance', 'area']
export const MODIFY_OPS = ['asLine', 'lineBuilder']

type Opts = Record<string, unknown>
const rec = (v: unknown): Opts => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Opts) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const unusedKeys = (o: Opts, known: string[], under = ''): string[] => Object.keys(o).filter((k) => !known.includes(k)).map((k) => under + k)

function freeName(t: Table, name: string): string {
  const taken = new Set(t.fields.map(fieldName))
  let out = name
  for (let n = 2; taken.has(out); n++) out = `${name} ${n}`
  return out
}

function addOutside(a: Outside | undefined, b: Outside | undefined): Outside | undefined {
  if (!a || !b) return a ?? b
  return { rows: a.rows + b.rows, total: a.total + b.total, codes: [...new Set([...a.codes, ...b.codes])].slice(0, OUTSIDE_CODES) }
}

function fieldLookup(tables: Table[], o: Opts, places: PlaceReader): GeoResult | Stop {
  const unused = unusedKeys(o, ['lookupField', 'gazetteer'])
  const name = str(o.lookupField)
  if (tables.length === 0) return { tables, unused }
  if (!name) return { why: 'noFieldChosen', detail: '' }
  if (!tables.some((t) => fieldBy(t, name, []))) return { why: 'noField', detail: name }
  const found = lookupTable(o.gazetteer, places)
  if (!('table' in found)) return found
  let outside: Outside | undefined
  const out = tables.map((t) => {
    const codes = fieldBy(t, name, [])
    if (!codes) return t
    const hit = lookupCodes(Array.from({ length: rowCount(t) }, (_, i) => codes.values[i]), found.table)
    outside = addOutside(outside, hit.outside)
    const text = (name: string, of: (p: Place) => string): Field => ({ name: freeName(t, name), type: 'string', values: hit.places.map((p) => (p ? of(p) : null)) })
    // the columns Grafana's screen adds: an airport's are a point and its codes, the others' the code and the coordinates
    const added: Field[] = found.kind === 'airports'
      ? [
          { name: freeName(t, 'geo'), type: 'other', geo: true, values: hit.places.map((p) => (p ? point(p.lat, p.lon) : null)) },
          text('name', (p) => p.name), text('abbrev', (p) => p.codes[0]), text('gps_code', (p) => p.codes[1]), text('iata_code', (p) => p.codes[0]),
        ]
      : [
          text('id', (p) => p.id), text('name', (p) => p.name),
          { name: freeName(t, 'lng'), type: 'number', coordinate: true, values: hit.places.map((p) => p?.lon ?? null) },
          { name: freeName(t, 'lat'), type: 'number', coordinate: true, values: hit.places.map((p) => p?.lat ?? null) },
        ]
    const at = t.fields.indexOf(codes) + 1
    return { ...t, fields: [...t.fields.slice(0, at), ...added, ...t.fields.slice(at)] }
  })
  return { tables: out, unused, ...(outside ? { outside } : {}) }
}

const linePoints = (g: Geometry): LonLat[] => (g instanceof LineGeometry ? g.coordinates : [g.coordinates])

// Heading as Grafana's screen gives it: from the first row's place to the next row's, the last row repeating the one
// before it; one row alone is 0
function headings(values: (Geometry | null)[]): (number | null)[] {
  const at = values.map((g) => (g ? center(g) : null))
  const first = at[0]
  if (values.length < 2) return at.map((p) => (p ? 0 : null))
  return at.map((_, i) => {
    const next = at[Math.min(i + 1, at.length - 1)]
    return first && next ? heading(first, next) : null
  })
}

// Distance and area are of each row's own line: a point has none
function measured(calc: string, values: (Geometry | null)[]): (number | null)[] {
  if (calc === 'heading') return headings(values)
  return values.map((g) => (g ? (calc === 'distance' ? lineLength : ringArea)(linePoints(g)) : null))
}

const CALC_UNITS: Record<string, string> = { heading: 'suffix:°', distance: 'suffix: m', area: 'suffix: m²' }

const COLUMNS = { coords: 'Point', geohash: 'geohash', lookup: 'Geometry' }

// The place column in front of the table's own, named as Grafana's screen names it. Read from a column called geohash,
// the two show there as "geohash 1" and "geohash 2", and a later step names them so
function withPlaces(t: Table, l: Located): Field[] {
  const name = l.values.some((v) => v instanceof LineGeometry) ? 'Geometry' : COLUMNS[l.by ?? 'coords']
  const column: Field = { name, type: 'other', geo: true, values: l.values }
  if (name === 'geohash' && l.used.some((f) => fieldName(f) === name)) {
    return [{ ...column, name: `${name} 1` }, ...t.fields.map((f) => (fieldName(f) === name ? { ...f, name: `${name} 2`, displayName: undefined } : f))]
  }
  return [{ ...column, name: freeName(t, name) }, ...t.fields]
}

function spatial(tables: Table[], o: Opts, places: PlaceReader): GeoResult | Stop {
  const action = str(o.action) || 'prepare'
  const source = rec(o.source)
  const unused = [
    ...unusedKeys(o, ['action', 'source', 'calculate', 'modify']),
    ...unusedKeys(source, ['mode', 'latitude', 'longitude', 'geohash', 'lookup', 'gazetteer'], 'source.'),
    ...unusedKeys(rec(o.calculate), ['calc'], 'calculate.'),
    ...unusedKeys(rec(o.modify), ['op', 'target'], 'modify.'),
    ...unusedKeys(rec(rec(o.modify).target), ['mode', 'latitude', 'longitude', 'geohash', 'lookup', 'gazetteer'], 'modify.target.'),
  ]
  if (!SPATIAL_ACTIONS.includes(action)) return { why: 'unknownAction', detail: action }
  const calc = str(rec(o.calculate).calc) || 'heading'
  if (action === 'calculate' && !CALCS.includes(calc)) return { why: 'unknownAction', detail: calc }
  const op = str(rec(o.modify).op)
  if (action === 'modify') {
    if (!op) return { tables, unused }
    if (!MODIFY_OPS.includes(op)) return { why: 'unknownAction', detail: op }
  }
  let outside: Outside | undefined
  let found = 0
  const out: Table[] = []
  for (const t of tables) {
    const l = locate(t, source, places)
    if (l === null) {
      out.push(t)
      continue
    }
    if ('why' in l || 'need' in l) return l
    // Line builder: a line a row from the source's place to the target's, blank where either has none
    const target = op === 'lineBuilder' && action === 'modify' ? locate(t, rec(rec(o.modify).target), places) : undefined
    if (target === null) {
      out.push(t)
      continue
    }
    if (target && ('why' in target || 'need' in target)) return target
    found += 1
    outside = addOutside(addOutside(outside, l.outside), target?.outside)
    // the columns a place was read from as coordinates say where a row is from here on, whatever they are called
    const where = new Set([l, target].flatMap((x) => (x?.by === 'coords' ? x.used : [])))
    const own: Table = { ...t, fields: t.fields.map((f) => (where.has(f) ? { ...f, coordinate: true } : f)) }
    if (target) {
      const lines = l.values.map((a, i) => {
        const b = target.values[i]
        return a && b ? new LineGeometry([center(a), center(b)]) : null
      })
      out.push({ ...t, fields: [{ name: freeName(t, 'Geometry'), type: 'other', geo: true, values: lines }, ...own.fields] })
      continue
    }
    if (action === 'modify') {
      const line = l.values.filter(isGeometry).flatMap(linePoints)
      out.push({ ...t, fields: [{ name: 'Line', type: 'other', geo: true, values: [line.length < 2 ? null : new LineGeometry(line)] }] })
      continue
    }
    const fields = l.existing ? t.fields : withPlaces(own, l)
    if (action === 'calculate') {
      const value: Field = { name: freeName(t, calc), type: 'number', values: measured(calc, l.values), config: { unit: CALC_UNITS[calc] } }
      out.push({ ...t, fields: [...fields, value] })
    } else {
      out.push({ ...t, fields })
    }
  }
  if (tables.length > 0 && found === 0) return { why: 'noField', detail: str(source.mode) || 'auto' }
  return { tables: out, unused, ...(outside ? { outside } : {}) }
}

export function runPlaceTransform(id: string, tables: Table[], options: Opts, places: PlaceReader): GeoResult | Stop {
  return id === 'fieldLookup' ? fieldLookup(tables, options, places) : spatial(tables, options, places)
}
