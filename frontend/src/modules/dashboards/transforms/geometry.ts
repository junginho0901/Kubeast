// Places on a sphere: the values a geometry column holds, the geohash decoding and the measures of spatial's Calculate
// value. Distances and areas are those of a sphere of the mean radius. Coordinates are longitude, latitude in degrees.

export type LonLat = [number, number]

export const EARTH_RADIUS_M = 6371008.8

const text = (c: LonLat) => `${c[0]} ${c[1]}`

export class PointGeometry {
  readonly type = 'Point'
  constructor(readonly coordinates: LonLat) {}
  toString(): string { return `POINT(${text(this.coordinates)})` }
}

export class LineGeometry {
  readonly type = 'LineString'
  constructor(readonly coordinates: LonLat[]) {}
  toString(): string {
    const more = this.coordinates.length - LINE_TEXT_MAX
    return `LINESTRING(${this.coordinates.slice(0, LINE_TEXT_MAX).map(text).join(',')}${more > 0 ? `, ... ${more} more points` : ''})`
  }
}

/** The most points of a line written out in a cell; the rest are counted there. */
export const LINE_TEXT_MAX = 100

export type Geometry = PointGeometry | LineGeometry

export const isGeometry = (v: unknown): v is Geometry => v instanceof PointGeometry || v instanceof LineGeometry

/** A coordinate as a number inside ±max; null for a blank, a text that is no number and a value outside. */
export function coordinate(v: unknown, max: number): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null
}

export function point(lat: unknown, lon: unknown): PointGeometry | null {
  const a = coordinate(lat, 90)
  const o = coordinate(lon, 180)
  return a === null || o === null ? null : new PointGeometry([o, a])
}

const GEOHASH = '0123456789bcdefghjkmnpqrstuvwxyz'
export const GEOHASH_MAX = 24

/** The centre of a geohash's cell. A number is no geohash (its leading zeros are gone). */
export function decodeGeohash(v: unknown): PointGeometry | null {
  const text = typeof v === 'string' ? v.trim() : ''
  if (text.length < 1 || text.length > GEOHASH_MAX) return null
  const lat: LonLat = [-90, 90]
  const lon: LonLat = [-180, 180]
  let even = true
  for (const c of text.toLowerCase()) {
    const bits = GEOHASH.indexOf(c)
    if (bits < 0) return null
    for (let mask = 16; mask; mask >>= 1) {
      const range = even ? lon : lat
      range[bits & mask ? 0 : 1] = (range[0] + range[1]) / 2
      even = !even
    }
  }
  return new PointGeometry([(lon[0] + lon[1]) / 2, (lat[0] + lat[1]) / 2])
}

const RAD = Math.PI / 180

export function distance(a: LonLat, b: LonLat): number {
  const p1 = a[1] * RAD
  const p2 = b[1] * RAD
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(((b[0] - a[0]) * RAD) / 2) ** 2
  const s = Math.min(1, Math.max(0, h))
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s))
}

/** The bearing from a to b as Grafana gives it: in the plane of the degrees, 0 (north) up to 360; 0 for the same place. */
export const heading = (a: LonLat, b: LonLat): number => (Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD + 360) % 360

/** One place for a geometry: the point, or the middle of a line's extent. */
export function center(g: Geometry): LonLat {
  if (g instanceof PointGeometry) return g.coordinates
  const middle = (i: 0 | 1) => {
    const all = g.coordinates.map((c) => c[i])
    return (all.reduce((a, b) => Math.min(a, b)) + all.reduce((a, b) => Math.max(a, b))) / 2
  }
  return [middle(0), middle(1)]
}

export const lineLength = (c: LonLat[]): number => c.slice(1).reduce((n, p, i) => n + distance(c[i], p), 0)

/** The area of the polygon a line closes, m²; 0 with fewer than three distinct points. A ring round a pole is read as the cap. */
export function ringArea(c: LonLat[]): number {
  if (new Set(c.map(text)).size < 3) return 0
  let excess = 0
  let turned = 0
  for (let i = 0; i < c.length; i++) {
    const a = c[i]
    const b = c[(i + 1) % c.length]
    let dl = b[0] - a[0]
    if (dl > 180) dl -= 360
    else if (dl < -180) dl += 360
    const l = (dl * RAD) / 2
    const t = Math.tan((a[1] * RAD) / 2) * Math.tan((b[1] * RAD) / 2)
    excess += 2 * Math.atan2(Math.sin(l) * (Math.tan((a[1] * RAD) / 2) + Math.tan((b[1] * RAD) / 2)), Math.cos(l) * (1 + t))
    turned += dl
  }
  const e = Math.abs(turned) > 180 ? 2 * Math.PI - Math.abs(excess) : Math.abs(excess)
  return e * EARTH_RADIUS_M ** 2
}

/** A line cut where neighbouring points are more than 180° of longitude apart, so it is not drawn across the whole map. */
export function splitAtDateLine(c: LonLat[]): LonLat[][] {
  const out: LonLat[][] = []
  let run: LonLat[] = []
  c.forEach((p, i) => {
    const q = c[i - 1]
    if (q && Math.abs(p[0] - q[0]) > 180) {
      const edge = q[0] > 0 ? 180 : -180
      const unwrapped = p[0] + 2 * edge
      const lat = q[1] + ((p[1] - q[1]) * (edge - q[0])) / (unwrapped - q[0] || 1)
      run.push([edge, lat])
      out.push(run)
      run = [[-edge, lat]]
    }
    run.push(p)
  })
  if (run.length) out.push(run)
  return out
}
