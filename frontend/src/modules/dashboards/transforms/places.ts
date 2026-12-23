// The place tables fieldLookup and the lookup mode of a location read: countries, US states and airports, public domain
// data kept in ./places (scripts/gen-places.py). Each is a chunk of its own, read the first time something asks for it;
// nothing is read from outside the console.

import { quietImport } from '../../../utils/quietImport'

export type PlaceKind = 'countries' | 'usStates' | 'airports'

export interface Place {
  id: string
  name: string
  lat: number
  lon: number
  // the row's two codes as written: an airport's IATA and ICAO, a country's two and three letters
  codes: [string, string]
}

export type PlaceTable = ReadonlyMap<string, Place>

// each import() in a quietImport of its own: one that fails must not reload the page while another is still on its way
const SOURCES: Record<PlaceKind, () => Promise<{ ROWS: readonly string[] }>> = {
  countries: () => quietImport(() => import('./places/countries')),
  usStates: () => quietImport(() => import('./places/usStates')),
  // two chunks, so that neither is over 500 kB
  airports: () => Promise.all([quietImport(() => import('./places/airports')), quietImport(() => import('./places/airports2'))])
    .then(([a, b]) => ({ ROWS: [...a.ROWS, ...b.ROWS] })),
}

const BASE_NAMES: Record<string, PlaceKind> = { countries: 'countries', 'usa-states': 'usStates', airports: 'airports' }

/**
 * The table a `gazetteer` option names: a path such as public/gazetteer/countries.json by its last name without the
 * extension, countries when none is given. An address of another host is never read.
 */
export function gazetteerOf(value: unknown): { kind: PlaceKind } | { url: string } | { unknown: string } {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return { kind: 'countries' }
  const path = text.split(/[?#]/)[0]
  // Grafana saves a table of its own as a full address on its host; the name alone picks ours, and nothing is read
  if ((text.includes('://') || text.startsWith('//')) && !/\/public\/(build\/)?gazetteer\/[^/]+$/.test(path)) return { url: text }
  const base = (path.split('/').pop() ?? '').replace(/\.[^.]*$/, '').toLowerCase()
  return Object.prototype.hasOwnProperty.call(BASE_NAMES, base) ? { kind: BASE_NAMES[base] } : { unknown: text }
}

/**
 * A table's rows as a map by every code a row answers to, then, for countries and states, by name (Grafana matches both);
 * the first row of a key keeps it and a code comes before a name.
 */
export function indexRows(rows: readonly string[], byName = false): PlaceTable {
  const out = new Map<string, Place>()
  const add = (key: string, place: Place) => { if (key && !out.has(key.toUpperCase())) out.set(key.toUpperCase(), place) }
  const places = rows.map((row) => {
    const [a, b, name, lat, lon] = row.split('|')
    const place: Place = { id: a || b, name, lat: Number(lat), lon: Number(lon), codes: [a, b] }
    add(a, place)
    add(b, place)
    return place
  })
  if (byName) places.forEach((p) => add(p.name, p))
  return out
}

const loaded = new Map<PlaceKind, PlaceTable>()
const pending = new Map<PlaceKind, Promise<void>>()
// a table that could not be read, with when: an answer read after that asks again, once
const failed = new Map<PlaceKind, number>()
const listeners = new Set<() => void>()
let version = 0

const told = () => {
  version += 1
  listeners.forEach((f) => f())
}

export const subscribePlaces = (f: () => void): (() => void) => {
  listeners.add(f)
  return () => { listeners.delete(f) }
}
/** Changes each time a table arrives or fails: a drawing that waited is worked out again. */
export const placesVersion = (): number => version

/** When the newest of an answer's reads was made, from its readKey; 0 when it says none. */
export const answeredAt = (readKey: string | undefined): number => Math.max(0, ...(readKey ?? '').split(',').map(Number).filter(Number.isFinite))

/**
 * The table if it is here; 'failed' when it could not be read and the answer asking (answeredAt) is not newer than
 * that, so a drawing done again never starts another load; else undefined, to be loaded.
 */
export function tableOf(kind: PlaceKind, readAt = 0): PlaceTable | 'failed' | undefined {
  const when = failed.get(kind)
  return loaded.get(kind) ?? (when !== undefined && readAt <= when ? 'failed' : undefined)
}

export function loadPlaces(kinds: readonly PlaceKind[]): Promise<unknown> {
  return Promise.all(kinds.filter((k) => !loaded.has(k)).map((kind) => {
    let p = pending.get(kind)
    if (!p) {
      p = SOURCES[kind]().then(
        (m) => { loaded.set(kind, indexRows(m.ROWS, kind !== 'airports')); failed.delete(kind) },
        () => { failed.set(kind, Date.now()) },
      ).finally(() => { pending.delete(kind); told() })
      pending.set(kind, p)
    }
    return p
  }))
}
