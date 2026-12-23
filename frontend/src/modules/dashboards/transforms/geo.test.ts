// fieldLookup and spatial. The expected distances, bearings, areas and geohash centres were worked out by other methods
// than the code's (3-D vectors, the sum of a polygon's corner angles, integer bits), not copied from its output.

import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { Panel, Transform } from '../model'
import { GEO_LINE_MAX, geoPoints, linePath } from '../panels/geomap/geomap'
import { tableViewOf } from '../panels/table'
import type { Frame } from '../queries'
import { decodeGeohash, distance, heading, LINE_TEXT_MAX, LineGeometry, point, ringArea, splitAtDateLine, type LonLat } from './geometry'
import { RUN_TRANSFORMS, runTransforms, transformResult } from './index'
import { gazetteerOf, loadPlaces, placesVersion, tableOf } from './places'
import { ROWS as AIRPORTS_1 } from './places/airports'
import { ROWS as AIRPORTS_2 } from './places/airports2'
import { ROWS as COUNTRIES } from './places/countries'
import { ROWS as STATES } from './places/usStates'
import { fieldName, type Table } from './types'

const AIRPORTS = [...AIRPORTS_1, ...AIRPORTS_2]

const near = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThanOrEqual(Math.abs(want) * 1e-9 + 1e-4)
const angle = (got: number | null, want: number) => expect(Math.abs((got as number) - want)).toBeLessThan(1e-6)
// latitude, longitude as people write them
const at = (lat: number, lon: number): LonLat => [lon, lat]

const table = (cols: Record<string, unknown[]>): Table => ({
  refId: 'A',
  fields: Object.entries(cols).map(([name, values]) => ({ name, type: values.some((v) => typeof v === 'number') ? 'number' as const : 'string' as const, values })),
})
const run = (t: Table, ...transforms: Transform[]) => runTransforms([t], transforms)
const column = (t: Table, name: string) => t.fields.find((f) => fieldName(f) === name)?.values
const names = (t: Table) => t.fields.map(fieldName)
const texts = (values: unknown[] | undefined) => values?.map((v) => (v === null || v === undefined ? null : String(v)))

beforeAll(async () => { await loadPlaces(['countries', 'usStates', 'airports']) })

describe('the sphere', () => {
  it('measures distance and bearing', () => {
    const seoul = at(37.5665, 126.978)
    const busan = at(35.1796, 129.0756)
    near(distance(seoul, busan), 325111.7079)
    // the plane of the degrees: atan of 2.0976 east over 2.3869 south
    angle(heading(seoul, busan), 138.6910987)
    near(distance(at(0, 0), at(0, 90)), 10007557.221)
    near(distance(at(0, 0), at(0, 180)), 20015114.442)
    expect(heading(seoul, seoul)).toBe(0)
    near(distance(at(0, 179), at(0, -179)), 222390.1605)
    angle(heading(at(0, 179), at(0, -179)), 270)
    near(distance(at(-18, 178), at(-18, -178)), 423003.0158)
  })

  it('measures areas, across the date line and round a pole too', () => {
    near(ringArea([at(0, 0), at(0, 90), at(90, 0)]), 63758235121609)
    near(ringArea([at(0, 0), at(0, 1), at(1, 1), at(1, 0)]), 12364031909.5)
    near(ringArea([at(-1, 179), at(-1, -179), at(1, -179), at(1, 179)]), 49459893267.9)
    near(ringArea([at(-1, -1), at(-1, 1), at(1, 1), at(1, -1)]), 49459893267.9)
    near(ringArea([at(80, 0), at(80, 90), at(80, 180), at(80, -90)]), 2485429680512.4)
    near(ringArea([at(0, 0), at(0, 2), at(1, 2), at(1, 1), at(2, 1), at(2, 0)]), 37088328951.2)
    expect(ringArea([at(1, 1), at(2, 2), at(1, 1)])).toBe(0)
  })

  it('reads a geohash as the middle of its cell and refuses what is none', () => {
    expect(decodeGeohash('ezs42')?.coordinates).toEqual([-5.60302734375, 42.60498046875])
    expect(decodeGeohash('D5F21')?.coordinates).toEqual([-86.77001953125, 21.11572265625])
    const [lon, lat] = decodeGeohash('u4pruydqqvj')!.coordinates
    angle(lat, 57.64911063015)
    angle(lon, 10.40743969381)
    expect(decodeGeohash('s')?.coordinates).toEqual([22.5, 22.5])
    for (const bad of ['ail', '', '  ', 'o', 12345, null, 's'.repeat(25)]) expect(decodeGeohash(bad)).toBeNull()
    expect(decodeGeohash(' ezs42 ')?.coordinates).toEqual(decodeGeohash('ezs42')?.coordinates)
  })

  it('takes no coordinate from a blank, a null or a value outside', () => {
    for (const [lat, lon] of [[91, 0], [0, 181], ['', 0], [null, 0], [0, undefined], ['x', 1]]) expect(point(lat, lon)).toBeNull()
    expect(String(point(0, 0))).toBe('POINT(0 0)')
    expect(String(point('37.5665', 126.978))).toBe('POINT(126.978 37.5665)')
  })

  it('cuts a line at the date line', () => {
    expect(splitAtDateLine([[179, 0], [-179, 0]])).toEqual([[[179, 0], [180, 0]], [[-180, 0], [-179, 0]]])
    expect(splitAtDateLine([[1, 1], [2, 2]])).toEqual([[[1, 1], [2, 2]]])
    const d = linePath([[179, 0], [-179, 0]], { lat: 0, lon: 0, span: 360 })
    expect(d.match(/M/g)).toHaveLength(2)
  })
})

describe('the place tables', () => {
  const rows = (all: readonly string[]) => all.map((r) => r.split('|'))
  it('hold what they say, each code once, inside the world', () => {
    expect([COUNTRIES.length, STATES.length, AIRPORTS.length]).toEqual([250, 56, 12022])
    for (const all of [COUNTRIES, STATES]) {
      const codes = rows(all).map((r) => r[0])
      expect(new Set(codes).size).toBe(codes.length)
    }
    for (const r of rows([...COUNTRIES, ...STATES, ...AIRPORTS])) {
      expect(r).toHaveLength(5)
      expect(point(r[3], r[4])).not.toBeNull()
    }
    expect(rows(COUNTRIES).filter((r) => r[0] !== 'XK')).toHaveLength(249)
    expect(rows(COUNTRIES).find((r) => r[0] === 'FR')?.[2]).toBe('France')
  })

  it('name a table by the option and read nothing from outside', () => {
    expect(gazetteerOf('public/gazetteer/countries.json')).toEqual({ kind: 'countries' })
    expect(gazetteerOf('public/gazetteer/airports.geojson')).toEqual({ kind: 'airports' })
    expect(gazetteerOf('public/gazetteer/usa-states.json')).toEqual({ kind: 'usStates' })
    expect(gazetteerOf('')).toEqual({ kind: 'countries' })
    expect(gazetteerOf('https://example.com/countries.json')).toEqual({ url: 'https://example.com/countries.json' })
    // as Grafana 13.4 saves its own tables: its host's address
    expect(gazetteerOf('http://grafana.example:3000/public/build/gazetteer/usa-states.json')).toEqual({ kind: 'usStates' })
    expect(gazetteerOf('http://grafana.example/public/build/gazetteer/airports.geojson')).toEqual({ kind: 'airports' })
    expect(gazetteerOf('public/maps/zips.json')).toEqual({ unknown: 'public/maps/zips.json' })
  })
})

describe('fieldLookup', () => {
  const codes = table({ cc: ['kr', 'KOR', ' KR ', 'Arizona', 'ZZ', ''], n: [1, 2, 3, 4, 5, 6] })
  const lookup = (options: Record<string, unknown>): Transform => ({ id: 'fieldLookup', options })

  it('adds id, name, lng and lat after the code and counts the codes it lacks', () => {
    const got = run(codes, lookup({ lookupField: 'cc' }))
    const out = got.tables[0]
    expect(names(out)).toEqual(['cc', 'id', 'name', 'lng', 'lat', 'n'])
    expect(column(out, 'id')).toEqual(['KR', 'KR', 'KR', null, null, null])
    expect(column(out, 'name')?.[0]).toBe('South Korea')
    expect(column(out, 'lat')?.[0]).toBe(36.3849)
    expect(column(out, 'lng')?.[0]).toBe(128.1295)
    expect(got.steps[0].outside).toEqual({ rows: 2, total: 6, codes: ['Arizona', 'ZZ'] })
  })

  it('reads states by codes and names, airports by IATA or ICAO with their own columns, and keeps a column of the same name', () => {
    const states = run(table({ s: ['CA', 'us-ca', 'arizona', 'New York'], name: ['a', 'b', 'c', 'd'] }), lookup({ lookupField: 's', gazetteer: 'public/gazetteer/usa-states.json' }))
    expect(column(states.tables[0], 'id')).toEqual(['CA', 'CA', 'AZ', 'NY'])
    expect(column(states.tables[0], 'name 2')).toEqual(['California', 'California', 'Arizona', 'New York'])
    expect(column(states.tables[0], 'name')).toEqual(['a', 'b', 'c', 'd'])
    expect(column(run(table({ c: ['south korea'] }), lookup({ lookupField: 'c' })).tables[0], 'id')).toEqual(['KR'])
    const air = run(table({ a: ['ICN', 'RKSI', 'kjfk', 'Incheon International Airport'] }), lookup({ lookupField: 'a', gazetteer: 'public/gazetteer/airports.geojson' })).tables[0]
    expect(names(air)).toEqual(['a', 'geo', 'name', 'abbrev', 'gps_code', 'iata_code'])
    expect(column(air, 'abbrev')).toEqual(['ICN', 'ICN', 'JFK', null])
    expect(column(air, 'gps_code')).toEqual(['RKSI', 'RKSI', 'KJFK', null])
    expect(column(air, 'iata_code')).toEqual(['ICN', 'ICN', 'JFK', null])
    expect(String(column(air, 'geo')?.[0])).toMatch(/^POINT\(126\.4\d* 37\.4\d*\)$/)
    // the two files of the table are read together: the last row's code is found
    const last = AIRPORTS[AIRPORTS.length - 1].split('|')
    expect(column(run(table({ a: [last[1] || last[0]] }), lookup({ lookupField: 'a', gazetteer: 'public/gazetteer/airports.geojson' })).tables[0], 'name')).toEqual([expect.any(String)])
  })

  it('is not run, with why, for an unknown table, an address, or a field no table has', () => {
    for (const [options, reason, detail] of [
      [{}, 'noFieldChosen', ''],
      [{ lookupField: 'cc', gazetteer: 'https://example.com/a.json' }, 'outsideTable', 'https://example.com/a.json'],
      [{ lookupField: 'cc', gazetteer: 'public/maps/zips.json' }, 'unknownTable', 'public/maps/zips.json'],
      [{ lookupField: 'nope' }, 'noField', 'nope'],
    ] as const) {
      const got = run(codes, lookup(options))
      expect(got.why).toEqual([{ at: 0, id: 'fieldLookup', reason, detail }])
      expect(got.notRun).toEqual(['fieldLookup'])
      expect(got.tables).toEqual([codes])
    }
    expect(run(codes, lookup({ lookupField: 'cc', extra: 1 })).steps[0].unused).toEqual(['extra'])
    expect(runTransforms([], [lookup({ lookupField: 'cc' })]).why).toBeUndefined()
  })
})

describe('spatial', () => {
  const spatial = (options: Record<string, unknown>): Transform => ({ id: 'spatial', options })
  const coords = { mode: 'coords', latitude: 'lat', longitude: 'lng' }
  const cities = table({ lat: [37.5665, 35.1796, null], lng: [126.978, 129.0756, 1], name: ['a', 'b', 'c'] })

  it('puts the place column first', () => {
    const out = run(cities, spatial({ action: 'prepare', source: coords })).tables[0]
    expect(names(out)).toEqual(['Point', 'lat', 'lng', 'name'])
    expect(texts(column(out, 'Point'))).toEqual(['POINT(126.978 37.5665)', 'POINT(129.0756 35.1796)', null])
    // auto finds the same, and Lat and Lng as fieldLookup names them
    const auto = run(table({ Lng: [1], Lat: [2] }), spatial({})).tables[0]
    expect(texts(column(auto, 'Point'))).toEqual(['POINT(1 2)'])
  })

  it('reads geohash and lookup places', () => {
    // as the screen names them: a geohash column and the places read from it are "geohash 1" and "geohash 2"
    const hashed = run(table({ geohash: ['s', 'ail'], n: [1, 2] }), spatial({ source: { mode: 'auto' } })).tables[0]
    expect(names(hashed)).toEqual(['geohash 1', 'geohash 2', 'n'])
    expect(texts(column(hashed, 'geohash 1'))).toEqual(['POINT(22.5 22.5)', null])
    expect(names(run(table({ h: ['s'] }), spatial({ source: { mode: 'geohash', geohash: 'h' } })).tables[0])).toEqual(['geohash', 'h'])
    const looked = run(table({ c: ['KR', 'ZZ'] }), spatial({ source: { mode: 'lookup', lookup: 'c', gazetteer: 'public/gazetteer/countries.json' } }))
    expect(texts(column(looked.tables[0], 'Geometry'))).toEqual(['POINT(128.1295 36.3849)', null])
    expect(looked.steps[0].outside).toEqual({ rows: 1, total: 2, codes: ['ZZ'] })
  })

  // the values Grafana 13.4.0's screen showed for these rows, to the digits it showed
  const headingsOf = (lat: (number | null)[], lng: (number | null)[]) => {
    const got = run(table({ lat, lng }), spatial({ action: 'calculate', calculate: { calc: 'heading' }, source: coords })).tables[0]
    return (column(got, 'heading') as (number | null)[]).map((v) => (v === null ? null : Number(v.toPrecision(3))))
  }

  it('gives heading as the screen does: from the first row to the next one', () => {
    expect(headingsOf([0, 60, 60, 0, -30, -30, 45, 45, 10, 10], [0, 0, 90, 90, 45, -45, 135, 135, 170, -170])).toEqual([0, 56.3, 90, 124, 236, 71.6, 71.6, 86.6, 273, 273])
    expect(headingsOf([37.5665, 35.1796, 33.4996], [126.978, 129.0756, 126.5312])).toEqual([139, 186, 186])
    expect(headingsOf([10], [10])).toEqual([0])
    expect(headingsOf([0, 10], [0, 10])).toEqual([45, 45])
    expect(headingsOf([0, null, 10, 0, 0, -10], [0, null, 10, 0, -10, 0])).toEqual([null, 45, 0, 270, 180, 180])
    expect(headingsOf([null, 0, 10, 10], [null, 0, 0, 10])).toEqual([null, null, null, null])
  })

  const builder = { action: 'modify', modify: { op: 'lineBuilder', target: { mode: 'coords', latitude: 'lat2', longitude: 'lng2' } }, source: coords }

  it('builds a line a row, and takes a line for its heading by the middle of its extent', () => {
    const rows = table({ lat: [0, 0, 5, 0, 1], lng: [0, 0, 5, 0, 1], lat2: [10, 0, -5, 10, null], lng2: [0, 10, -5, 10, null] })
    const got = run(rows, spatial(builder))
    expect(got.why).toBeUndefined()
    expect(got.steps[0].unused).toBeUndefined()
    expect(names(got.tables[0])).toEqual(['Geometry', 'lat', 'lng', 'lat2', 'lng2'])
    expect(texts(column(got.tables[0], 'Geometry'))).toEqual(['LINESTRING(0 0,0 10)', 'LINESTRING(0 0,10 0)', 'LINESTRING(5 5,-5 -5)', 'LINESTRING(0 0,10 10)', null])
    const four = table({ lat: [0, 0, 5, 0], lng: [0, 0, 5, 0], lat2: [10, 0, -5, 10], lng2: [0, 10, -5, 10] })
    const headed = run(four, spatial(builder), spatial({ action: 'calculate', source: { mode: 'auto' } })).tables[0]
    expect(column(headed, 'heading')).toEqual([135, 180, 90, 90])
    // with no target chosen the screen draws each row from its place to the same one
    const same = run(cities, spatial({ action: 'modify', modify: { op: 'lineBuilder' }, source: coords })).tables[0]
    expect(texts(column(same, 'Geometry'))?.[0]).toBe('LINESTRING(126.978 37.5665,126.978 37.5665)')
    expect(run(rows, spatial({ ...builder, modify: { op: 'lineBuilder', target: { mode: 'coords', latitude: 'no', longitude: 'no' } } })).why?.[0].reason).toBe('noField')
  })

  it('gives no length or area to a single point', () => {
    const calc = (c: string) => run(cities, spatial({ action: 'calculate', calculate: { calc: c }, source: coords })).tables[0]
    expect(column(calc('distance'), 'distance')).toEqual([0, 0, null])
    expect(column(calc('area'), 'area')).toEqual([0, 0, null])
    expect(names(calc('area'))).toEqual(['Point', 'lat', 'lng', 'name', 'area'])
  })

  it('joins the places into one line, which can then be measured', () => {
    const line = spatial({ action: 'modify', modify: { op: 'asLine' }, calculate: { calc: 'area' }, source: coords })
    const joined = run(cities, line)
    expect(names(joined.tables[0])).toEqual(['Line'])
    expect(texts(column(joined.tables[0], 'Line'))).toEqual(['LINESTRING(126.978 37.5665,129.0756 35.1796)'])
    expect(joined.steps[0].unused).toBeUndefined()
    const measured = run(cities, line, spatial({ action: 'calculate', calculate: { calc: 'distance' } })).tables[0]
    near((column(measured, 'distance') as number[])[0], 325111.7079)
    expect(texts(column(run(table({ lat: [1], lng: [1] }), line).tables[0], 'Line'))).toEqual([null])
  })

  it('is not run, with why, for what it does not know', () => {
    for (const [options, reason] of [
      [{ action: 'buffer' }, 'unknownAction'],
      [{ source: { mode: 'wkt' } }, 'unknownMode'],
      [{ action: 'calculate', calculate: { calc: 'volume' } }, 'unknownAction'],
      [{ source: { mode: 'geohash', geohash: 'nope' } }, 'noField'],
    ] as const) {
      expect(run(cities, spatial(options)).why?.[0].reason).toBe(reason)
    }
    expect(run(cities, spatial({ source: coords, color: 1 })).steps[0].unused).toEqual(['color'])
    expect(run(cities, spatial({ action: 'modify', source: coords })).tables).toEqual([cities])
  })

  it('shows the places as text in a table panel', () => {
    const frames: Frame[] = [{ refId: 'A', name: 's', labels: { lat: '1', lng: '2' }, times: [1], values: [5] }]
    const panel = { kind: 'table', queries: [{ refId: 'A', expr: 'x', ext: { format: 'table' } }], transforms: [spatial({})] } as unknown as Panel
    const got = transformResult({ frames } as never, panel.transforms, 'table', panel.queries)
    const view = tableViewOf(panel, got.result)
    expect(view.rows[0].cells['field:Point']).toBe('POINT(2 1)')
  })
})

describe('the geomap', () => {
  const geomap = (location?: Record<string, unknown>, transforms: Transform[] = []) => ({
    kind: 'geomap', queries: [{ refId: 'A', expr: 'x', ext: { format: 'table' } }], transforms,
    ext: {}, options: location ? { layers: [{ location }] } : {},
  }) as unknown as Panel
  const frames: Frame[] = ['KR', 'JP', 'ZZ'].map((c, i) => ({ refId: 'A', name: c, labels: { cf_country: c }, times: [1], values: [i + 1] }))
  const lookupLayer = { mode: 'lookup', lookup: 'cf_country', gazetteer: 'public/gazetteer/countries.json' }

  it('draws the rows a transformation placed', () => {
    const panel = geomap(undefined, [{ id: 'fieldLookup', options: { lookupField: 'cf_country' } }])
    const got = transformResult({ frames } as never, panel.transforms, 'geomap', panel.queries)
    const view = geoPoints(panel, got.result.frames, got.result.tables)
    expect(view.points.map((p) => [p.lat, p.lon, p.value])).toEqual([[36.3849, 128.1295, 1], [expect.any(Number), expect.any(Number), 2]])
    expect(view.noPlace).toBe(1)
  })

  it('reads a lookup layer from the labels, and says which table it waits for', () => {
    const panel = geomap(lookupLayer)
    expect(geoPoints(panel, frames).need).toBe('countries')
    const view = geoPoints(panel, frames, undefined, (kind) => tableOf(kind))
    expect(view.points).toHaveLength(2)
    expect(view.noPlace).toBe(1)
  })

  it('says a table could not be read, not that nothing has a place', () => {
    expect(geoPoints(geomap(lookupLayer), frames, undefined, () => 'failed').stopped?.why).toBe('tableFailed')
    expect(geoPoints(geomap({ ...lookupLayer, gazetteer: 'public/gazetteer/planets.json' }), frames, undefined, () => undefined).stopped?.why).toBe('unknownTable')
  })

  it('takes the metric as a marker value, never a coordinate a step added', () => {
    const panel = geomap(undefined, [{ id: 'fieldLookup', options: { lookupField: 'cc' } }, { id: 'spatial', options: { action: 'prepare', source: { mode: 'auto' } } }])
    const rows: Frame[] = [['KR', 7], ['JP', 9]].map(([cc, v]) => ({ refId: 'A', name: String(cc), labels: { cc: String(cc) }, times: [1], values: [v as number] }))
    const got = transformResult({ frames: rows } as never, panel.transforms, 'geomap', panel.queries)
    expect(geoPoints(panel, got.result.frames, got.result.tables).points.map((p) => p.value)).toEqual([7, 9])
  })

  // three queries in Format: Table merged, so that the coordinates are columns of any name
  it.each<[string, Transform[]]>([
    ['merge then prepare', [{ id: 'merge', options: {} }, { id: 'spatial', options: { action: 'prepare', source: { mode: 'coords', latitude: 'Value #A', longitude: 'Value #B' } } }]],
    ['prepare then merge', [{ id: 'spatial', options: { action: 'prepare', source: { mode: 'coords', latitude: 'city', longitude: 'east' } } }, { id: 'merge', options: {} }]],
  ])('takes no column a place was read from as the value: %s', (name, transforms) => {
    const queries = ['A', 'B', 'C'].map((refId) => ({ refId, expr: 'x', ext: { format: 'table' } }))
    const panel = { kind: 'geomap', queries, transforms, ext: {}, options: {} } as unknown as Panel
    const merged = name === 'merge then prepare'
    const series = (refId: string, values: number[]): Frame[] => values.map((v, i) => ({ refId, name: refId, labels: { n: String(i) }, times: [1], values: [v] }))
    // for the second order each query carries the coordinates itself, as numbers in columns of other names
    const tables: Table[] = [{ refId: 'A', fields: [
      { name: 'city', type: 'number', values: [37.5, 35.1] }, { name: 'east', type: 'number', values: [127, 129] }, { name: 'v', type: 'number', values: [7, 9] },
    ] }, { refId: 'B', fields: [{ name: 'n', type: 'string', values: [] }] }]
    const got = merged
      ? transformResult({ frames: [...series('A', [37.5, 35.1]), ...series('B', [127, 129]), ...series('C', [7, 9])] } as never, transforms, 'geomap', queries).result
      : { frames: [], tables: runTransforms(tables, transforms).tables }
    expect(geoPoints(panel, got.frames, got.tables).points.map((p) => p.value)).toEqual([7, 9])
  })

  it('marks the columns of both ends a line was built from', () => {
    const got = run(table({ a: [1], b: [2], c: [3], d: [4] }), { id: 'spatial', options: { action: 'modify', modify: { op: 'lineBuilder', target: { mode: 'coords', latitude: 'c', longitude: 'd' } }, source: { mode: 'coords', latitude: 'a', longitude: 'b' } } })
    expect(got.tables[0].fields.filter((f) => f.coordinate).map((f) => f.name)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('counts no earlier moment of a row as hidden', () => {
    const transforms: Transform[] = [{ id: 'labelsToFields', options: {} }]
    const queries = [{ refId: 'A', expr: 'x' }]
    const panel = { kind: 'geomap', queries, transforms, ext: {}, options: {} } as unknown as Panel
    const rows: Frame[] = [['1', '2'], ['3', '4']].map(([lat, lon]) => ({ refId: 'A', name: lat, labels: { lat, lon }, times: [1, 2, 3], values: [1, 2, 3] }))
    const got = transformResult({ frames: rows } as never, transforms, 'geomap', queries).result
    const view = geoPoints(panel, got.frames, got.tables)
    expect(view.points).toHaveLength(2)
    expect(view.hidden).toBe(0)
  })

  it('counts the row a second query of the same labels hides at the marker\'s moment', () => {
    const transforms: Transform[] = [{ id: 'labelsToFields', options: {} }]
    const queries = [{ refId: 'A', expr: 'x' }, { refId: 'B', expr: 'y' }]
    const panel = { kind: 'geomap', queries, transforms, ext: {}, options: {} } as unknown as Panel
    const rows: Frame[] = ['A', 'B'].map((refId, q) => ({ refId, name: refId, labels: { lat: '1', lon: '2' }, times: [1, 2, 3], values: [q * 10 + 1, q * 10 + 2, q * 10 + 3] }))
    const got = transformResult({ frames: rows } as never, transforms, 'geomap', queries).result
    const view = geoPoints(panel, got.frames, got.tables)
    expect(view.points.map((p) => p.value)).toEqual([13])
    expect(view.hidden).toBe(1)
  })

  it('takes the row of the latest moment, whatever the rows\' order', () => {
    const tables: Table[] = [{ refId: 'A', fields: [
      { name: 'Time', type: 'time', values: [3000, 2000, 1000] }, { name: 'lat', type: 'string', values: ['1', '1', '1'] },
      { name: 'lon', type: 'string', values: ['2', '2', '2'] }, { name: 'v', type: 'number', values: [159, 130, 100] },
    ] }]
    const view = geoPoints(geomap(), [], tables)
    expect(view.points.map((p) => p.value)).toEqual([159])
    expect(view.hidden).toBe(0)
  })

  const timed = (times: (number | null)[] | null, values: number[]): Table => ({ refId: 'A', fields: [
    ...(times ? [{ name: 'Time', type: 'time' as const, values: times }] : []), { name: 'lat', type: 'string', values: values.map(() => '1') },
    { name: 'lon', type: 'string', values: values.map(() => '2') }, { name: 'v', type: 'number', values },
  ] })

  it('does not let a row with an empty time stop the comparison, and counts it as hidden', () => {
    const view = geoPoints(geomap(), [], [timed([3000, null, 2000, 1000], [30, 99, 20, 10])])
    expect(view.points.map((p) => p.value)).toEqual([30])
    expect(view.hidden).toBe(1)
  })

  it('counts the row of a table with no time that comes before a table with times', () => {
    const view = geoPoints(geomap(), [], [timed(null, [99]), timed([1000, 2000, 3000], [10, 20, 30])])
    expect(view.points.map((p) => p.value)).toEqual([30])
    expect(view.hidden).toBe(1)
  })

  it('takes no latitude a step grouped from a place column as the value', () => {
    const transforms: Transform[] = [
      { id: 'spatial', options: { action: 'prepare', source: { mode: 'coords', latitude: 'y', longitude: 'x' } } },
      { id: 'groupBy', options: { fields: { site: { operation: 'groupby' }, y: { operation: 'aggregate', aggregations: ['lastNotNull'] }, x: { operation: 'aggregate', aggregations: ['mean'] }, v: { operation: 'aggregate', aggregations: ['sum'] } } } },
    ]
    const input: Table = { refId: 'A', fields: [
      { name: 'site', type: 'string', values: ['a'] }, { name: 'y', type: 'number', values: [37.5] },
      { name: 'x', type: 'number', values: [127] }, { name: 'v', type: 'number', values: [7] },
    ] }
    const grouped = runTransforms([input], transforms).tables[0]
    expect(grouped.fields.filter((f) => f.coordinate).map((f) => f.name)).toEqual(['y (lastNotNull)', 'x (mean)'])
    const view = geoPoints(geomap({ mode: 'coords', latitude: 'y (lastNotNull)', longitude: 'x (mean)' }), [], [grouped])
    expect(view.points.map((p) => p.value)).toEqual([7])
  })

  it('says why a table of rows cannot be looked up, not the series instead', () => {
    const tables = [table({ cc: ['KR'] })]
    expect(geoPoints(geomap({ ...lookupLayer, lookup: 'cc', gazetteer: 'public/gazetteer/planets.json' }), frames, tables, (kind) => tableOf(kind)).stopped?.why).toBe('unknownTable')
  })

  it('merges only rows whose labels and place are the same, and counts what is hidden', () => {
    const panel = geomap(undefined, [{ id: 'fieldLookup', options: { lookupField: 'cc' } }])
    const rows: Frame[] = [['200', 1000], ['500', 3], ['500', 4]].map(([status, v]) => ({ refId: 'A', name: 'x', labels: { cc: 'KR', status: String(status) }, times: [1], values: [v as number] }))
    const got = transformResult({ frames: rows } as never, panel.transforms, 'geomap', panel.queries)
    const view = geoPoints(panel, got.result.frames, got.result.tables)
    expect(view.points.map((p) => p.value)).toEqual([1000, 4])
    expect(view.hidden).toBe(2)
  })

  // a saved dashboard: Format Table, a transformation, and places that are labels
  it.each<[string, Record<string, unknown> | undefined, string[]]>([
    ['lat and long', undefined, ['lat', 'long']],
    ['named labels with no mode', { latitude: 'y', longitude: 'x' }, ['y', 'x']],
    ['latitude and lng', undefined, ['latitude', 'lng']],
  ])('keeps the markers of a saved geomap with %s', (_, location, [a, b]) => {
    const panel = geomap(location, [{ id: 'organize', options: {} }])
    const rows: Frame[] = [['1', '2'], ['3', '4']].map(([lat, lon]) => ({ refId: 'A', name: `${lat}-${lon}`, labels: { [a]: lat, [b]: lon }, times: [1], values: [5] }))
    const got = transformResult({ frames: rows } as never, panel.transforms, 'geomap', panel.queries)
    expect(got.run?.ran).toEqual(['organize'])
    const view = geoPoints(panel, got.result.frames, got.result.tables)
    expect(view.points.map((p) => [p.lat, p.lon, p.value])).toEqual([[1, 2, 5], [3, 4, 5]])
    // each is named by its own labels, not by a count
    expect(view.points.map((p) => p.name)).toEqual([expect.stringContaining('"1"'), expect.stringContaining('"3"')])
  })

  it('draws at most a set number of line points and counts the rest, in the map and in a cell', () => {
    const line = new LineGeometry(Array.from({ length: GEO_LINE_MAX + 7 }, (_, i) => [i % 100, 1] as LonLat))
    const panel = geomap(undefined, [])
    const tables: Table[] = [{ refId: 'A', fields: [{ name: 'Line', type: 'other', geo: true, values: [line] }] }]
    const view = geoPoints(panel, [], tables)
    expect(view.lines[0].coords).toHaveLength(GEO_LINE_MAX)
    expect(view.linesCut).toBe(7)
    expect(String(line)).toContain(`${GEO_LINE_MAX + 7 - LINE_TEXT_MAX} more points`)
    expect(String(line).length).toBeLessThan(2000)
  })

  it('draws a line column as a line', () => {
    const panel = geomap(undefined, [{ id: 'spatial', options: { action: 'modify', modify: { op: 'asLine' } } }])
    const places: Frame[] = [['1', '179'], ['1', '-179']].map(([lat, lon]) => ({ refId: 'A', name: lon, labels: { lat, lon }, times: [1], values: [1] }))
    const got = transformResult({ frames: places } as never, panel.transforms, 'geomap', panel.queries)
    const view = geoPoints(panel, got.result.frames, got.result.tables)
    expect(view.lines.map((l) => l.coords)).toEqual([[[179, 1], [-179, 1]]])
    expect(view.points).toEqual([])
  })

  it('draws the series of a panel with no transformation as before', () => {
    const panel = geomap()
    const view = geoPoints(panel, [{ refId: 'A', name: 'x', labels: { lat: '1', lon: '2' }, times: [1], values: [3] }])
    expect(view.points).toMatchObject([{ name: 'x', lat: 1, lon: 2, value: 3, index: 0 }])
  })
})

describe('a table still to be read', () => {
  it('runs nothing until it is here', async () => {
    vi.resetModules()
    const fresh = await import('./index')
    const places = await import('./places')
    const steps: Transform[] = [{ id: 'limit', options: { limitField: 1 } }, { id: 'fieldLookup', options: { lookupField: 'c' } }]
    const input = [table({ c: ['KR', 'JP'] })]
    const first = fresh.runTransforms(input, steps)
    expect(first).toMatchObject({ waiting: ['countries'], ran: [], steps: [] })
    expect(first.tables).toEqual(input)
    const before = places.placesVersion()
    await places.loadPlaces(first.waiting!)
    expect(places.placesVersion()).toBeGreaterThan(before)
    expect(fresh.runTransforms(input, steps).ran).toEqual(['limit', 'fieldLookup'])
    expect(placesVersion()).toBeGreaterThan(0)
  })
})

describe('the other places the ids and notices are written', () => {
  const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  it('the importer reports as run what the console runs', () => {
    const go = file('../../../../../services/dashboards-service-go/internal/importer/grafana/importer.go')
    const list = go.slice(go.indexOf('var runTransforms = keys(')).split(')')[0]
    expect([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort()).toEqual([...RUN_TRANSFORMS].sort())
  })
  it('the image carries the same notices as the repository', () => {
    for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) expect(file(`../../../../public/licenses/${name}`)).toBe(file(`../../../../../${name}`))
    expect(file('../../../../public/licenses/Apache-2.0.txt')).toContain('Apache License')
    expect(file('../../../../Dockerfile')).toContain('node scripts/collect-licenses.mjs')
  })
})
