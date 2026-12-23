// A flame graph's tree and its layout, apart from any screen: the tree is built from stacks (a path of names and a weight),
// whatever made them (a panel's series, a trace's spans, a profile). The layout is a list of rectangles, at most
// FLAME_MAX_RECTS of them, so that a profile with a million frames costs the screen no more than a small one.

export interface FlameNode {
  name: string
  // the weight of the node and all that is under it
  total: number
  // the weight of the node itself, which is what no child accounts for
  self: number
  children: FlameNode[]
}

export interface Stack {
  // the names from the root's child down to the leaf
  path: string[]
  weight: number
}

/** The most rectangles one drawing holds; the rest is folded into what is drawn (it stays in the parent's width). */
export const FLAME_MAX_RECTS = 1500
/** The narrowest rectangle drawn, in pixels of the drawing's width; a narrower one and what is under it are not drawn. */
export const FLAME_MIN_WIDTH = 1
/** The most stacks read from one answer. */
export const FLAME_MAX_STACKS = 5000

export const SEPARATOR = ';'

const node = (name: string): FlameNode => ({ name, total: 0, self: 0, children: [] })

/** The tree of the stacks: a stack with no weight, a weight that is not a finite number above 0, or no path adds nothing. */
export function buildTree(stacks: readonly Stack[], rootName = 'all'): FlameNode {
  const root = node(rootName)
  const index = new Map<FlameNode, Map<string, FlameNode>>()
  for (const s of stacks) {
    if (!(s.weight > 0) || !Number.isFinite(s.weight) || s.path.length === 0) continue
    let at = root
    at.total += s.weight
    for (const name of s.path) {
      let kids = index.get(at)
      if (!kids) {
        kids = new Map()
        index.set(at, kids)
      }
      let next = kids.get(name)
      if (!next) {
        next = node(name)
        kids.set(name, next)
        at.children.push(next)
      }
      next.total += s.weight
      at = next
    }
    at.self += s.weight
  }
  sortTree(root)
  return root
}

function sortTree(n: FlameNode): void {
  // iterative: a stack a thousand frames deep must not overflow the call stack
  const todo = [n]
  while (todo.length > 0) {
    const cur = todo.pop() as FlameNode
    cur.children.sort((a, b) => b.total - a.total || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    todo.push(...cur.children)
  }
}

/** The names of a folded stack ("a;b;c"), empty names dropped. */
export function pathOf(folded: string): string[] {
  return folded.split(SEPARATOR).map((s) => s.trim()).filter((s) => s.length > 0)
}

/**
 * The stacks of a set of series: a series' stack is its `stack` label when it has one, else its name when that holds a
 * separator. A series with neither is not a stack. The weight is the one the caller reduced the series to.
 */
export function stacksOf(series: readonly { name: string; labels: Record<string, string>; weight: number | null }[]): Stack[] {
  const out: Stack[] = []
  for (const s of series) {
    const folded = s.labels.stack ?? (s.name.includes(SEPARATOR) ? s.name : '')
    const path = pathOf(folded)
    if (path.length === 0 || s.weight === null) continue
    out.push({ path, weight: s.weight })
    if (out.length >= FLAME_MAX_STACKS) break
  }
  return out
}

/** Whether an answer holds stacks at all, which is all the editor's suggestion reads. */
export function hasStacks(frames: readonly { name: string; labels?: Record<string, string> }[]): boolean {
  return frames.some((f) => (f.labels?.stack ?? '') !== '' || f.name.includes(SEPARATOR))
}

/**
 * A trace's spans as a tree: a span is its name, its weight its duration, and a span whose parent is not among them is a root.
 * A span is placed by its place in the list, not its ID, so two spans that share an ID are two spans; the ID is read only
 * to find a parent, and a parent ID that two spans hold is the first of them.
 */
export function treeOfSpans(spans: readonly { id: string; parent?: string; name: string; duration: number }[], rootName = 'all'): FlameNode {
  const firstOf = new Map<string, number>()
  spans.forEach((s, i) => { if (!firstOf.has(s.id)) firstOf.set(s.id, i) })
  const parentOf = (i: number): number | undefined => (spans[i].parent ? firstOf.get(spans[i].parent as string) : undefined)
  const kids = new Map<number, number>()
  spans.forEach((s, i) => { const p = parentOf(i); if (p !== undefined) kids.set(p, (kids.get(p) ?? 0) + s.duration) })
  const root = node(rootName)
  const made: { node: FlameNode; parent: FlameNode }[] = []
  const index = new Map<FlameNode, Map<string, FlameNode>>()
  const child = (at: FlameNode, name: string): FlameNode => {
    let by = index.get(at)
    if (!by) {
      by = new Map()
      index.set(at, by)
    }
    let next = by.get(name)
    if (!next) {
      next = node(name)
      by.set(name, next)
      at.children.push(next)
      made.push({ node: next, parent: at })
    }
    return next
  }
  // the node of each span already placed: a span's node is its parent's node's child of its name, so every span is placed
  // once however deep it stands (a path built per span was as long as the span is deep, a chain of thousands took half a second)
  const placed = new Map<number, FlameNode>()
  const place = (i: number): FlameNode => {
    const chain: number[] = []
    const seen = new Set<number>()
    let at = root
    for (let cur: number | undefined = i; cur !== undefined && !seen.has(cur); cur = parentOf(cur)) {
      const known = placed.get(cur)
      if (known) {
        at = known
        break
      }
      seen.add(cur)
      chain.push(cur)
    }
    for (let k = chain.length - 1; k >= 0; k--) {
      at = child(at, spans[chain[k]].name)
      placed.set(chain[k], at)
    }
    return at
  }
  spans.forEach((s, i) => {
    // a span's own time is its duration less its children's
    const weight = Math.max(0, s.duration - (kids.get(i) ?? 0))
    if (!(weight > 0) || !Number.isFinite(weight)) return
    place(i).self += weight
    root.total += weight
  })
  // totals from the leaves up: a node is made after its parent, so the reverse of the order they were made in is leaves first
  for (const m of made) m.node.total = m.node.self
  for (let k = made.length - 1; k >= 0; k--) made[k].parent.total += made[k].parent === root ? 0 : made[k].node.total
  sortTree(root)
  return root
}

/** The node at a path of names under the root (the root itself for an empty path), or null. */
export function nodeAt(root: FlameNode, path: readonly string[]): FlameNode | null {
  let at: FlameNode = root
  for (const name of path) {
    const next = at.children.find((c) => c.name === name)
    if (!next) return null
    at = next
  }
  return at
}

export interface FlameRect {
  node: FlameNode
  // the path from the root's child to this node
  path: string[]
  depth: number
  x: number
  w: number
  // the node's name matches the search
  hit: boolean
}

/** The frames of one parent that were too narrow to draw one by one, drawn together as one grey block. */
export interface FlameRest {
  // the parent's path
  path: string[]
  depth: number
  x: number
  w: number
  count: number
}

export interface FlameLayout {
  rects: FlameRect[]
  depth: number
  // rectangles left out for the limits (too narrow, or past FLAME_MAX_RECTS)
  folded: number
  // the left-out frames of each parent as one block, where they are together wide enough to see
  rests: FlameRest[]
}

/** The rectangles of the tree under `focus` (a path), `width` wide, rows by depth; widest first, so the limit takes the thinnest. */
export function layoutFlame(root: FlameNode, focus: readonly string[], width: number, search = ''): FlameLayout {
  const top = nodeAt(root, focus)
  if (!top || top.total <= 0 || !(width > 0)) return { rects: [], depth: 0, folded: 0, rests: [] }
  const needle = search.trim().toLowerCase()
  const rects: FlameRect[] = []
  const rests = new Map<string, FlameRest>()
  let folded = 0
  let depth = 0
  const scale = width / top.total
  // breadth-first so that the cap keeps the upper, wider rows whole
  let level: { n: FlameNode; path: string[]; x: number; parent?: string[] }[] = [{ n: top, path: [...focus], x: 0 }]
  let d = 0
  while (level.length > 0) {
    const next: typeof level = []
    for (const { n, path, x, parent } of level) {
      const w = n.total * scale
      if (w < FLAME_MIN_WIDTH || rects.length >= FLAME_MAX_RECTS) {
        folded += 1
        if (parent) {
          // the dropped children of a parent are its narrowest, so they lie side by side at its end
          const key = parent.join('\u0000')
          const r = rests.get(key) ?? { path: parent, depth: d, x, w: 0, count: 0 }
          r.w += w
          r.count += 1
          rests.set(key, r)
        }
        continue
      }
      rects.push({ node: n, path, depth: d, x, w, hit: needle !== '' && n.name.toLowerCase().includes(needle) })
      depth = d
      let cx = x
      for (const c of n.children) {
        next.push({ n: c, path: [...path, c.name], x: cx, parent: path })
        cx += c.total * scale
      }
    }
    level = next
    d += 1
  }
  return { rects, depth, folded, rests: [...rests.values()].filter((r) => r.w >= FLAME_MIN_WIDTH).slice(0, FLAME_MAX_RECTS) }
}

/** What a frame's share is of: the whole tree, or the frame the graph is showing now. */
export type FlameBasis = 'root' | 'view'

/** The weight a share is taken against: the root's for 'root', the shown frame's for 'view'. */
export function basisTotal(root: FlameNode, top: FlameNode, basis: FlameBasis): number {
  return basis === 'view' ? top.total : root.total
}

/** A node's share (0 to 1) of a basis total; 0 when the basis holds nothing. */
export function shareOf(n: FlameNode, whole: number): number {
  return whole > 0 ? n.total / whole : 0
}

/** The text a copy of a frame's stack puts on the clipboard: the names from the root's child down, joined as a panel reads them. */
export const stackText = (path: readonly string[]): string => path.join(SEPARATOR)

export const FLAME_MINIMAP_WIDTH = 240
export const FLAME_MINIMAP_ROWS = 8

export interface FlameMinimap {
  rects: FlameRect[]
  rows: number
  // the shown frame's place in the whole, as a share of the width (0 to 1)
  window: { x: number; w: number }
}

/** The whole tree small (at most FLAME_MINIMAP_ROWS rows, FLAME_MAX_RECTS rectangles) and where the shown frame lies in it. */
export function minimapOf(root: FlameNode, focus: readonly string[]): FlameMinimap {
  const layout = layoutFlame(root, [], FLAME_MINIMAP_WIDTH)
  const rects = layout.rects.filter((r) => r.depth < FLAME_MINIMAP_ROWS)
  const at = layout.rects.find((r) => r.path.length === focus.length && r.path.every((v, i) => v === focus[i]))
  const W = FLAME_MINIMAP_WIDTH
  // a frame too narrow to be drawn still gets a mark one pixel wide, found by adding the widths before it
  let x = 0
  let w = 0
  if (at) {
    x = at.x / W
    w = at.w / W
  } else {
    const top = nodeAt(root, focus)
    if (top && root.total > 0) {
      let off = 0
      let cur = root
      for (const name of focus) {
        for (const c of cur.children) {
          if (c.name === name) {
            cur = c
            break
          }
          off += c.total
        }
      }
      x = off / root.total
      w = top.total / root.total
    }
  }
  return { rects, rows: rects.reduce((m, r) => Math.max(m, r.depth + 1), 0), window: { x: Math.min(x, 1), w: Math.min(Math.max(w, 1 / W), 1 - Math.min(x, 1)) } }
}

/** The index of the series colour a name takes (1 to 10), the same every time. */
export function nameToken(name: string): string {
  let h = 5381
  for (let i = 0; i < name.length; i++) h = ((h * 33) ^ name.charCodeAt(i)) >>> 0
  return `series-${(h % 10) + 1}`
}

/**
 * The tree with each run of frames of one group folded into one frame named for the group, for the groups `fold` says yes to (a
 * frame of another group stays as it is). `groupOf` gives a frame's group. The stacks are read from the frames that hold time of
 * their own, so the total of every node is kept.
 */
export function collapseTree(root: FlameNode, groupOf: (name: string) => string, fold: (group: string) => boolean, rootName = root.name): FlameNode {
  const stacks: Stack[] = []
  const todo: { n: FlameNode; path: string[] }[] = root.children.map((c) => ({ n: c, path: [c.name] }))
  while (todo.length > 0) {
    const { n, path } = todo.pop() as (typeof todo)[number]
    if (n.self > 0) {
      const out: string[] = []
      for (const name of path) {
        const g = groupOf(name)
        if (fold(g)) {
          if (out[out.length - 1] !== g) out.push(g)
        } else out.push(name)
      }
      stacks.push({ path: out, weight: n.self })
    }
    for (const c of n.children) todo.push({ n: c, path: [...path, c.name] })
  }
  return buildTree(stacks.length > FLAME_MAX_STACKS ? stacks.sort((a, b) => b.weight - a.weight).slice(0, FLAME_MAX_STACKS) : stacks, rootName)
}

export interface CallRow {
  node: FlameNode
  path: string[]
  depth: number
  // the node has children (so it can be opened)
  open: boolean
  hasKids: boolean
}

/** The rows of a call tree: the node's children in order, each followed by its own when it is in `opened` (keys are paths joined by \u0000), at most `max` rows. */
export function callRows(top: FlameNode, base: readonly string[], opened: ReadonlySet<string>, max = FLAME_MAX_RECTS): CallRow[] {
  const out: CallRow[] = []
  const todo: { n: FlameNode; path: string[]; depth: number }[] = [...top.children].reverse().map((c) => ({ n: c, path: [...base, c.name], depth: 0 }))
  while (todo.length > 0 && out.length < max) {
    const { n, path, depth } = todo.pop() as (typeof todo)[number]
    const open = opened.has(path.join('\u0000'))
    out.push({ node: n, path, depth, open, hasKids: n.children.length > 0 })
    if (open) for (let i = n.children.length - 1; i >= 0; i--) todo.push({ n: n.children[i], path: [...path, n.children[i].name], depth: depth + 1 })
  }
  return out
}

export interface FlamePackage {
  group: string
  // the time the frames of this package hold themselves
  self: number
}

/** The packages of a tree by the time their frames hold themselves, the most first (then name), at most `max`: the legend of a colouring by package. */
export function packagesOf(root: FlameNode, groupOf: (name: string) => string, max = 12): FlamePackage[] {
  const by = new Map<string, number>()
  const todo: FlameNode[] = [...root.children]
  while (todo.length > 0) {
    const n = todo.pop() as FlameNode
    if (n.self > 0) by.set(groupOf(n.name), (by.get(groupOf(n.name)) ?? 0) + n.self)
    else if (!by.has(groupOf(n.name))) by.set(groupOf(n.name), 0)
    todo.push(...n.children)
  }
  return [...by.entries()].map(([group, self]) => ({ group, self })).sort((a, b) => b.self - a.self || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0)).slice(0, max)
}
