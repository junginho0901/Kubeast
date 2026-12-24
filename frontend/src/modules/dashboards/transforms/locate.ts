// Where the rows of a table are, by a location option {mode, latitude, longitude, geohash, lookup, gazetteer}: the one
// reading of it for the spatial transformation and the geomap.

import { decodeGeohash, isGeometry, point, type Geometry } from './geometry'
import { gazetteerOf, type PlaceKind, type PlaceTable } from './places'
import { fieldName, rowCount, type Field, type Table } from './types'

export type PlaceReader = (kind: PlaceKind) => PlaceTable | 'failed' | undefined

export type NotRunWhy = 'noField' | 'noFieldChosen' |'unknownTable' | 'outsideTable' | 'unknownMode' | 'unknownAction' | 'tableFailed'

/** Why a place step was not carried out, or the table it has to wait for. */
export type Stop = { why: NotRunWhy; detail: string } | { need: PlaceKind }

export interface Outside {
  rows: number
  total: number
  codes: string[]
}

export const OUTSIDE_CODES = 5

export interface Located {
  values: (Geometry | null)[]
  // the fields the places were read from
  used: Field[]
  // how they were read, when the table had no place column of its own
  by?: 'coords' | 'geohash' | 'lookup'
  // the place column the table already had
  existing?: Field
  outside?: Outside
}

export const MODES = ['auto', 'coords', 'geohash', 'lookup']
/** The names a latitude and a longitude are found by, with no name chosen. */
export const LAT_NAMES = ['latitude', 'lat']
export const LON_NAMES = ['longitude', 'lng', 'lon', 'long']

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The field the option names; with no name, the first of the default names, in any case. */
export function fieldBy(t: Table, chosen: unknown, defaults: string[]): Field | undefined {
  const name = str(chosen)
  if (name) return t.fields.find((f) => fieldName(f) === name)
  for (const d of defaults) {
    const hit = t.fields.find((f) => fieldName(f).toLowerCase() === d)
    if (hit) return hit
  }
  return undefined
}

export const geometryField = (t: Table): Field | undefined => t.fields.find((f) => f.values.some(isGeometry))

/** The table a gazetteer option names, or why there is none to look in. */
export function lookupTable(gazetteer: unknown, places: PlaceReader): { table: PlaceTable; kind: PlaceKind } | Stop {
  const g = gazetteerOf(gazetteer)
  if ('url' in g) return { why: 'outsideTable', detail: g.url }
  if ('unknown' in g) return { why: 'unknownTable', detail: g.unknown }
  const table = places(g.kind)
  if (table === 'failed') return { why: 'tableFailed', detail: g.kind }
  return table ? { table, kind: g.kind } : { need: g.kind }
}

/** The places of a code column; a code the table lacks is counted and named (a blank cell is no code). */
export function lookupCodes(codes: unknown[], table: PlaceTable) {
  const missing = new Set<string>()
  let rows = 0
  const places = codes.map((v) => {
    const code = typeof v === 'string' ? v.trim() : ''
    if (!code) return null
    const hit = table.get(code.toUpperCase()) ?? null
    if (!hit) {
      rows += 1
      if (missing.size < OUTSIDE_CODES) missing.add(code)
    }
    return hit
  })
  return { places, ...(rows > 0 ? { outside: { rows, total: codes.length, codes: [...missing] } } : {}) }
}

/** The places of a table's rows; null when the table lacks the fields the location needs. */
export function locate(t: Table, location: Record<string, unknown>, places: PlaceReader): Located | Stop | null {
  const mode = str(location.mode) || 'auto'
  if (!MODES.includes(mode)) return { why: 'unknownMode', detail: mode }
  const n = rowCount(t)
  const rows = Array.from({ length: n }, (_, i) => i)
  if (mode === 'auto') {
    const own = geometryField(t)
    if (own) return { values: rows.map((i) => (isGeometry(own.values[i]) ? (own.values[i] as Geometry) : null)), used: [own], existing: own }
  }
  if (mode === 'coords' || mode === 'auto') {
    // with no mode a name the option holds is looked for first, as a layer saved without one means it
    const named = (chosen: unknown, defaults: string[]) => fieldBy(t, chosen, defaults) ?? (mode === 'auto' ? fieldBy(t, '', defaults) : undefined)
    const lat = named(location.latitude, LAT_NAMES)
    const lon = named(location.longitude, LON_NAMES)
    if (lat && lon) return { values: rows.map((i) => point(lat.values[i], lon.values[i])), used: [lat, lon], by: 'coords' }
    if (mode === 'coords') return null
  }
  if (mode === 'geohash' || mode === 'auto') {
    const hash = fieldBy(t, mode === 'geohash' ? location.geohash : '', ['geohash'])
    if (hash) return { values: rows.map((i) => decodeGeohash(hash.values[i])), used: [hash], by: 'geohash' }
    if (mode === 'geohash') return null
  }
  const codes = fieldBy(t, mode === 'lookup' ? location.lookup : '', ['lookup'])
  if (!codes) return null
  const found = lookupTable(location.gazetteer, places)
  if (!('table' in found)) return found
  const { places: hits, outside } = lookupCodes(rows.map((i) => codes.values[i]), found.table)
  return { values: hits.map((p) => (p ? point(p.lat, p.lon) : null)), used: [codes], by: 'lookup', ...(outside ? { outside } : {}) }
}
