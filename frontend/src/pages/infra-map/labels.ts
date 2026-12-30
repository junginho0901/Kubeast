// Which names are written over the canvas and where: by priority, none on another or on a box with a problem, no line
// from a name to its box through another name or across another line.
import type { InfraMapLayout, MapBox, Vec3 } from './layout'
import type { InfraMapModel } from './model'
import { relatedTo, type Found } from './view'

/** pixels of the canvas */
export interface Rect {
  l: number
  t: number
  r: number
  b: number
}

export interface Label {
  key: string
  text: string
  /** the point the label stands over, in canvas pixels */
  x: number
  y: number
  /** smaller is written first */
  priority: number
  tone: 'plain' | 'layer' | 'plate' | 'warn' | 'error' | 'selected'
  /** the box the name is of; a name with one goes beside it, joined by a line when it goes far */
  own?: Rect
  /** places for a name with no box, instead of over its point */
  spots?: Array<[left: number, top: number]>
  hovered?: boolean
  /** a plate's name: the outline of its plate on the canvas, and those of the other plates of its floor */
  within?: Point[]
  keepOff?: Point[][]
}

type Point = [x: number, y: number]
type Lead = [x1: number, y1: number, x2: number, y2: number]

export interface Placed extends Label {
  left: number
  top: number
  width: number
  height: number
  lead: Lead | null
}

export const MAX_LABELS = 70
/** names of problems written over the map at once; the list beside it has every one */
export const MAX_PROBLEM_NAMES = 12
/** how long a line to a name may be, in heights of the name: with more problems than names, and with no more */
const LEAD_CROWDED = 3
const LEAD_FEW = 8
/** names tried, so that thousands of problems cost no more than these */
const MAX_TRIED = 240
/** narrower than this and a problem is written as its mark alone */
export const NARROW = 500

/** the corners of a box's outline are empty, so the name of a plate may take this much of them */
const CORNER = 4
/** places tried over a plate for its name, as shares of its width and depth: the front and the middle first */
const PLATE_ACROSS = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]
const PLATE_DEPTHS = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0]

export type Measure = (text: string, tone: Label['tone']) => number

const estimate: Measure = (text) => [...text].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 12 : 7), 0)
const HEIGHTS: Record<Label['tone'], number> = { plain: 24, warn: 24, error: 24, selected: 24, layer: 16, plate: 16 }
const PADDING: Record<Label['tone'], number> = { plain: 18, warn: 16, error: 16, selected: 16, layer: 4, plate: 4 }

/** Measures with the page's own font, when the page can. */
export function measureWith(family: string): Measure | undefined {
  const context = document.createElement('canvas').getContext?.('2d')
  if (!context) return undefined
  return (text, tone) => {
    context.font = `${tone === 'plain' ? 400 : tone === 'plate' ? 500 : 700} 12px ${family}`
    return context.measureText(text).width
  }
}

const CELL = 24

// rectangles by the cells they touch, so that a place is checked against its neighbours only
class Grid {
  private cells = new Map<string, Rect[]>()
  private each(r: Rect, f: (key: string) => boolean): boolean {
    for (let x = Math.floor(r.l / CELL); x <= Math.floor(r.r / CELL); x++) {
      for (let y = Math.floor(r.t / CELL); y <= Math.floor(r.b / CELL); y++) if (f(`${x}:${y}`)) return true
    }
    return false
  }
  add(r: Rect) {
    this.each(r, (key) => {
      const list = this.cells.get(key)
      if (list) list.push(r)
      else this.cells.set(key, [r])
      return false
    })
  }
  hits(r: Rect, own?: Rect): boolean {
    return this.each(r, (key) => !!this.cells.get(key)?.some((o) => o !== own && r.l < o.r && r.r > o.l && r.t < o.b && r.b > o.t))
  }
}

const RING = [-90, -60, -120, -30, -150, 0, 180, 30, 150, 60, 120, 90].map((deg) => (deg * Math.PI) / 180)
const REACH = [12, 24, 40, 60, 90, 130, 180]

function spotsOf(label: Label, w: number, h: number): Array<[number, number]> {
  if (label.spots) return label.spots
  const own = label.own
  if (!own) return [[label.x - w / 2, label.y - h]]
  const cx = (own.l + own.r) / 2
  const cy = (own.t + own.b) / 2
  const halfW = (own.r - own.l) / 2
  const halfH = (own.b - own.t) / 2
  const out: Array<[number, number]> = [[cx - w / 2, own.t - h - 4]]
  for (const k of REACH) {
    for (const a of RING) out.push([cx + Math.cos(a) * (halfW + k + w / 2) - w / 2, cy + Math.sin(a) * (halfH + k + h / 2) - h / 2])
  }
  return out
}

// whether a line goes through the inside of a rectangle
function through([x1, y1, x2, y2]: Lead, r: Rect): boolean {
  let from = 0
  let to = 1
  for (const [p, q] of [[x1 - x2, x1 - r.l], [x2 - x1, r.r - x1], [y1 - y2, y1 - r.t], [y2 - y1, r.b - y1]]) {
    if (p === 0) {
      if (q <= 0) return false
    } else if (p < 0) from = Math.max(from, q / p)
    else to = Math.min(to, q / p)
  }
  return from < to
}

const side = (ax: number, ay: number, bx: number, by: number, x: number, y: number) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax))
const crosses = (a: Lead, b: Lead) => side(...a, b[0], b[1]) * side(...a, b[2], b[3]) < 0 && side(...b, a[0], a[1]) * side(...b, a[2], a[3]) < 0

function inside([x, y]: Point, quad: Point[]): boolean {
  let turn = 0
  for (let i = 0; i < quad.length; i++) {
    const [ax, ay] = quad[i]
    const [bx, by] = quad[(i + 1) % quad.length]
    const s = side(ax, ay, bx, by, x, y)
    if (s !== 0 && turn !== 0 && s !== turn) return false
    turn ||= s
  }
  return true
}

// a rectangle and a convex outline: apart when some axis of either separates them
function meets(r: Rect, quad: Point[]): boolean {
  const corners: Point[] = [[r.l, r.t], [r.r, r.t], [r.r, r.b], [r.l, r.b]]
  const axes: Point[] = [[1, 0], [0, 1], ...quad.map(([x, y], i): Point => [quad[(i + 1) % quad.length][1] - y, x - quad[(i + 1) % quad.length][0]])]
  return axes.every(([ux, uy]) => {
    const a = corners.map(([x, y]) => x * ux + y * uy)
    const b = quad.map(([x, y]) => x * ux + y * uy)
    return Math.max(...a) > Math.min(...b) && Math.max(...b) > Math.min(...a)
  })
}

// a plate's name stands on its plate or on the front or back edge of it, and on no other
function onItsPlate(r: Rect, label: Label): boolean {
  const own = label.within
  if (!own) return true
  const x = (r.l + r.r) / 2
  return [(r.t + r.b) / 2, r.t - 3, r.b + 3].some((y) => inside([x, y], own)) && !label.keepOff?.some((quad) => meets(r, quad))
}

// the line from the box's point to the name, when the name is not beside it
function leadTo(label: Label, r: Rect): Lead | null {
  if (!label.own) return null
  const x = Math.max(r.l, Math.min(label.x, r.r))
  const y = Math.max(r.t, Math.min(label.y, r.b))
  return Math.hypot(label.x - x, label.y - y) > 10 ? [label.x, label.y, x, y] : null
}

/**
 * Places the names. `hard` boxes are never covered: a name with nowhere else to go is left out, and the list beside the
 * map has it. `soft` boxes are covered only when there is no free place, and never by the name of a plate. No name lies
 * on the line to another, and no line goes through a name or across another line. Where the problems are few, each is
 * named even so; the names of what is selected or under the pointer are always written.
 */
export function placeLabels(labels: Label[], canvas: { width: number; height: number }, boxes: { hard: Rect[]; soft: Rect[] } = { hard: [], soft: [] }, measure: Measure = estimate): Placed[] {
  const hard = new Grid()
  const soft = new Grid()
  const corners = new Grid()
  const taken = new Grid()
  for (const r of boxes.hard) hard.add(r)
  for (const r of boxes.soft) {
    soft.add(r)
    corners.add({ l: r.l + CORNER, t: r.t + CORNER, r: r.r - CORNER, b: r.b - CORNER })
  }
  const out: Placed[] = []
  let tried = 0
  let problems = 0
  const chosen = (l: Label) => l.tone === 'selected' || !!l.hovered
  const isProblem = (l: Label) => l.tone === 'error' || l.tone === 'warn'
  const few = labels.filter(isProblem).length <= MAX_PROBLEM_NAMES
  for (const label of [...labels].sort((a, b) => a.priority - b.priority)) {
    const problem = isProblem(label) && !chosen(label)
    if (problem && problems >= MAX_PROBLEM_NAMES) continue
    if (!chosen(label) && (out.length >= MAX_LABELS || tried++ >= MAX_TRIED)) continue
    const width = Math.ceil(measure(label.text, label.tone)) + PADDING[label.tone]
    const height = HEIGHTS[label.tone]
    const spots = spotsOf(label, width, height)
    const reach = height * (few ? LEAD_FEW : LEAD_CROWDED)
    // `boxed`: off the hard boxes; `lined`: clear of the lines and within reach; `clear`: off the soft boxes too
    const free = (left: number, top: number, boxed: boolean, lined: boolean, clear: boolean): Rect | null => {
      const r = { l: left, t: top, r: left + width, b: top + height }
      if (r.l < 2 || r.t < 2 || r.r > canvas.width - 2 || r.b > canvas.height - 2) return null
      if (taken.hits({ l: r.l - 2, t: r.t - 2, r: r.r + 2, b: r.b + 2 }) || (boxed && hard.hits(r, label.own))) return null
      if (clear && (label.within ? corners.hits(r) : soft.hits(r, label.own))) return null
      if (!onItsPlate(r, label)) return null
      if (!lined) return r
      if (out.some((o) => o.lead && through(o.lead, r))) return null
      const lead = leadTo(label, r)
      if (!lead) return r
      if (Math.hypot(lead[2] - lead[0], lead[3] - lead[1]) > reach) return null
      return out.some((o) => (o.lead && crosses(lead, o.lead)) || through(lead, { l: o.left, t: o.top, r: o.left + o.width, b: o.top + o.height })) ? null : r
    }
    const tries: Array<[boxed: boolean, lined: boolean, clear: boolean]> = [[true, true, true]]
    if (!label.within) tries.push([true, true, false])
    if (chosen(label) || (few && isProblem(label))) tries.push([true, false, true], [true, false, false])
    if (chosen(label)) tries.push([false, false, false])
    let found: Rect | null = null
    for (const [boxed, lined, clear] of tries) {
      for (const [left, top] of spots) {
        if ((found = free(left, top, boxed, lined, clear))) break
      }
      if (found) break
    }
    if (!found) continue
    taken.add(found)
    if (problem) problems++
    out.push({ ...label, left: found.l, top: found.t, width, height, lead: leadTo(label, found) })
  }
  return out
}

/** what a state is written as before a name, so that it does not rest on a colour */
const MARK = { error: '✕ ', warn: '▲ ', ok: '', unknown: '' } as const

/** a long name keeps its ends, where one pod differs from another */
const middle = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.ceil((n - 1) / 2))}…${s.slice(-Math.floor((n - 1) / 2))}`)

export interface LabelData {
  model: InfraMapModel
  layout: InfraMapLayout
  shown: { services: boolean; entries: boolean }
}

export interface LayerNames {
  entries: string
  services: string
  nodes: string
  unscheduled: string
  noZone: string
  nodeNotRead: string
}

type Project = (p: Vec3) => { x: number; y: number } | null

// the box as the canvas draws it, with the ring or triangle of a problem over it
function rectOf(project: Project, box: MapBox, ringed: boolean): Rect | null {
  const rect = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity }
  const add = (x: number, y: number, z: number) => {
    const at = project([x, y, z])
    if (!at) return false
    rect.l = Math.min(rect.l, at.x)
    rect.r = Math.max(rect.r, at.x)
    rect.t = Math.min(rect.t, at.y)
    rect.b = Math.max(rect.b, at.y)
    return true
  }
  const { p, s } = box
  for (let k = 0; k < 8; k++) {
    if (!add(p[0] + (k & 1 ? s[0] : -s[0]) / 2, p[1] + (k & 2 ? s[1] : -s[1]) / 2, p[2] + (k & 4 ? s[2] : -s[2]) / 2)) return null
  }
  if (ringed) {
    const r = Math.max(s[0], 0.8) * 0.76
    for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]]) add(p[0] + dx, p[1] + s[1] / 2 + 0.06, p[2] + dz)
  }
  return rect
}

/**
 * Every name that could be written and the boxes they keep off, before placeLabels; `project` gives a point of the map
 * its place on the canvas.
 */
export function labelsOf(project: Project, data: LabelData, names: LayerNames, selected: Found | null, hover: Found | null, options: { narrow?: boolean } = {}): { labels: Label[]; hard: Rect[]; soft: Rect[] } {
  const labels: Label[] = []
  const hard: Rect[] = []
  const soft: Rect[] = []
  const { model, layout, shown } = data
  const narrow = !!options.narrow
  const is = (found: Found | null, kind: Found['kind'], i: number) => found?.kind === kind && found.index === i
  const related = selected ? relatedTo(model, selected) : null
  const podProblems: Label[] = []
  for (const kind of ['nodes', 'pods', 'services', 'entries'] as const) {
    if ((kind === 'services' && !shown.services) || (kind === 'entries' && !shown.entries)) continue
    model[kind].forEach((object, i) => {
      const box = layout[kind][i]
      if (!box) return
      const problem = object.state === 'error' || object.state === 'warn'
      const own = rectOf(project, box, problem)
      if (!own) return
      soft.push(own)
      if (problem) hard.push(own)
      const chosen = is(selected, kind, i)
      const pointed = is(hover, kind, i)
      // a healthy object has a name under the pointer, selected, or (but for pods) next to the selection
      const near = !!related && kind !== 'pods' && related[kind].has(i)
      // of what a selection does not light, only the pointer writes a name
      if (!chosen && !pointed && !near && !(problem && (!related || related[kind].has(i)))) return
      const priority = pointed ? 0 : chosen ? 1 : problem ? (object.state === 'error' ? 2 : 2.1) : 4
      const notRead = kind === 'nodes' && object.state === 'unknown' ? ` (${names.nodeNotRead})` : ''
      const mark = MARK[object.state]
      const text = narrow && problem && !chosen && !pointed ? mark.trim() : `${mark}${middle(object.name, 28)}${notRead}`
      const at = project([box.p[0], box.p[1] + box.s[1] / 2, box.p[2]])
      if (!at) return
      const tone = chosen ? 'selected' : object.state === 'error' ? 'error' : object.state === 'warn' ? 'warn' : 'plain'
      const made: Label = { key: object.id, text, x: at.x, y: at.y, priority, tone, own, hovered: pointed || undefined }
      labels.push(made)
      if (kind === 'pods' && problem && !chosen && !pointed) podProblems.push(made)
    })
  }
  // where not every problem gets a name, a node, Ingress or Service goes before a pod of the same state: pods are far
  // more; an error still goes before a warning
  if (labels.filter((l) => l.tone === 'error' || l.tone === 'warn').length > MAX_PROBLEM_NAMES) {
    for (const l of podProblems) l.priority += 0.05
  }

  const add = (key: string, text: string, p: Vec3, priority: number, tone: Label['tone'], spots: (at: { x: number; y: number }) => Array<[number, number]>, more?: Pick<Label, 'within' | 'keepOff'>) => {
    const at = project(p)
    if (at) labels.push({ key, text, x: at.x, y: at.y, priority, tone, spots: spots(at), ...more })
  }
  // the layer names stand left of the map
  const width = (text: string) => estimate(text, 'layer') + PADDING.layer
  const side = (key: string, text: string, y: number) =>
    add(key, text, [-layout.width / 2 - 1, y, 0], 1.5, 'layer', (at) => [0, -18, 18, -36, 36].map((dy) => [Math.max(8, at.x - width(text) - 4), at.y - 8 + dy]))
  if (shown.entries && layout.entries.length) side('layer:entries', names.entries, layout.entries[0].p[1])
  if (shown.services && layout.services.length) side('layer:services', names.services, layout.services[0].p[1])
  if (layout.nodes.length || layout.pods.length) side('layer:nodes', names.nodes, 1)

  // a namespace's or zone's name stands at the front edge of its plate, elsewhere on it or at its back edge
  const outlines = layout.plates.map((p) => {
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => project([p.x + (u * p.w) / 2, p.y, p.z + (v * p.d) / 2]))
    return corners.every((c) => !!c) ? corners.map((c): Point => [c.x, c.y]) : null
  })
  for (const [i, plate] of layout.plates.entries()) {
    if (plate.kind === 'entries' || (plate.kind === 'namespace' && !shown.services)) continue
    const own = outlines[i]
    if (!own) continue
    // zones and the unscheduled plate share the floor, namespaces the level above it
    const others = outlines.filter((o, j): o is Point[] => !!o && j !== i && layout.plates[j].y === plate.y)
    const whole = plate.kind === 'unscheduled' ? (layout.unscheduledHidden ? `${names.unscheduled} (+${layout.unscheduledHidden})` : names.unscheduled) : plate.name || names.noZone
    const text = middle(whole, narrow ? 11 : 24)
    const half = estimate(text, 'plate') / 2 + PADDING.plate / 2
    add(`plate:${plate.kind}:${plate.name}`, text, [plate.x, plate.y, plate.z + plate.d / 2], 3, 'plate', (at) => {
      const out: Array<[number, number]> = [[at.x - half, at.y - 16], [at.x - half, at.y + 2]]
      // then along the front edge and over the plate, before a box is covered
      for (const v of PLATE_DEPTHS) {
        for (const u of PLATE_ACROSS) {
          const on = project([plate.x + (u - 0.5) * plate.w, plate.y, plate.z + (v - 0.5) * plate.d])
          if (on) out.push([on.x - half, on.y - 8])
        }
      }
      for (const u of PLATE_ACROSS) {
        const on = project([plate.x + (u - 0.5) * plate.w, plate.y, plate.z - plate.d / 2])
        if (on) out.push([on.x - half, on.y - 18])
      }
      return out
    }, { within: own, keepOff: others })
  }
  return { labels, hard, soft }
}
