// The profile screen's working parts, apart from any screen: a render answer (the store's levels) as a tree, the
// function table, the tree turned upside down or grouped, the sandwich of one function, and the difference of two trees.
// The tree and its layout are panels/flame's, so a profile with a million frames costs the drawing no more than a small one.
import { buildTree, FLAME_MAX_STACKS, type FlameNode, type Stack } from '../panels/flame/model'

/** A render answer as /api/v1/obs/profiles/render gives it: four numbers a bar, an offset from the end of the bar before it on its level, its total, its self, its name's index. */
export interface RenderAnswer {
  type: string
  units?: string
  total: number
  names: string[]
  levels: number[][]
  cut?: boolean
  levelsCut?: number
  effectiveQuery?: string
}

/** The most function rows the table lists. */
export const FUNCTION_ROWS_MAX = 500
/** The most nodes a tree read from one answer holds; a deeper or wider answer keeps its first levels. */
export const TREE_NODES_MAX = 200_000

/** The tree of an answer; null when it holds no bar. A bar whose range falls under no bar of the level above is left out. onCut is called when the tree stops at TREE_NODES_MAX nodes. */
export function treeOfRender(a: Pick<RenderAnswer, 'names' | 'levels'>, onCut?: () => void): FlameNode | null {
  const levels = a.levels
  if (!Array.isArray(levels) || levels.length === 0) return null
  let above: { x: number; end: number; node: FlameNode }[] = []
  let root: FlameNode | null = null
  let count = 0
  for (let l = 0; l < levels.length; l++) {
    const lv = levels[l]
    const row: typeof above = []
    let prevEnd = 0
    let at = 0
    for (let i = 0; i + 3 < lv.length; i += 4) {
      const total = lv[i + 1]
      const x = prevEnd + lv[i]
      prevEnd = x + total
      if (!(total > 0) || !Number.isFinite(total)) continue
      const node: FlameNode = { name: a.names[lv[i + 3]] ?? '', total, self: Math.max(0, Math.min(total, lv[i + 2])), children: [] }
      if (l === 0) {
        if (root) continue
        root = node
      } else {
        while (at < above.length && above[at].end <= x) at++
        const parent = above[at]
        if (!parent || parent.x > x) continue
        parent.node.children.push(node)
      }
      row.push({ x, end: x + total, node })
      if (++count > TREE_NODES_MAX) {
        above[at].node.children.pop()
        onCut?.()
        return root
      }
    }
    above = row
    if (above.length === 0) break
  }
  return root
}

/** One function of the table: what it holds itself, and what it and all under it hold (a recursion counts once). */
export interface FunctionRow {
  name: string
  self: number
  total: number
}

/** The functions of a tree by name, the most self first (then total, then name), at most FUNCTION_ROWS_MAX; `all` is how many there are. */
export function functionRows(root: FlameNode): { rows: FunctionRow[]; all: number } {
  const by = new Map<string, FunctionRow>()
  const todo: { n: FlameNode; open: ReadonlySet<string> }[] = [{ n: root, open: new Set() }]
  while (todo.length > 0) {
    const { n, open } = todo.pop() as (typeof todo)[number]
    let row = by.get(n.name)
    if (!row) {
      row = { name: n.name, self: 0, total: 0 }
      by.set(n.name, row)
    }
    row.self += n.self
    const inside = open.has(n.name)
    if (!inside) row.total += n.total
    const next = inside ? open : new Set(open).add(n.name)
    for (const c of n.children) todo.push({ n: c, open: next })
  }
  const all = [...by.values()].sort((a, b) => b.self - a.self || b.total - a.total || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return { rows: all.slice(0, FUNCTION_ROWS_MAX), all: all.length }
}

/** Every node that holds time of its own, as a stack from the root's child down to it. The root itself is not a frame. */
function selfStacks(root: FlameNode): Stack[] {
  const out: Stack[] = []
  const todo: { n: FlameNode; path: string[] }[] = root.children.map((c) => ({ n: c, path: [c.name] }))
  while (todo.length > 0) {
    const { n, path } = todo.pop() as (typeof todo)[number]
    if (n.self > 0) out.push({ path, weight: n.self })
    for (const c of n.children) todo.push({ n: c, path: [...path, c.name] })
  }
  // the heaviest stacks when there are more than one tree is meant to hold
  return out.length > FLAME_MAX_STACKS ? out.sort((a, b) => b.weight - a.weight).slice(0, FLAME_MAX_STACKS) : out
}

/** The tree turned upside down: the function that holds the time is the first row, what called it is under it. */
export function invertTree(root: FlameNode, rootName = root.name): FlameNode {
  return buildTree(selfStacks(root).map((s) => ({ path: [...s.path].reverse(), weight: s.weight })), rootName)
}

/**
 * The group a frame is counted in: for a name with a path ("net/http.(*conn).serve") the package path before the first
 * dot after the last slash, otherwise the name up to its last dot ("java.util.HashMap.get" is "java.util.HashMap"); a
 * name with neither is its own group. A heuristic for the names of Go, Java and Python profiles; nothing is read from the store for it.
 */
export function groupOf(name: string): string {
  const slash = name.lastIndexOf('/')
  if (slash >= 0) {
    const dot = name.indexOf('.', slash)
    return dot > slash ? name.slice(0, dot) : name
  }
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** The tree with each run of frames of one group folded into a single frame named for the group. */
export function groupTree(root: FlameNode, rootName = root.name): FlameNode {
  const stacks: Stack[] = []
  for (const s of selfStacks(root)) {
    const path: string[] = []
    for (const name of s.path) {
      const g = groupOf(name)
      if (path[path.length - 1] !== g) path.push(g)
    }
    stacks.push({ path, weight: s.weight })
  }
  return buildTree(stacks, rootName)
}

/** The nodes named `name` that no node of that name stands above, so a recursion is taken once, with the path above each. */
function outermost(root: FlameNode, name: string): { n: FlameNode; above: string[] }[] {
  const found: { n: FlameNode; above: string[] }[] = []
  const todo: { n: FlameNode; above: string[] }[] = [{ n: root, above: [] }]
  while (todo.length > 0) {
    const { n, above } = todo.pop() as (typeof todo)[number]
    if (n !== root && n.name === name) {
      found.push({ n, above })
      continue
    }
    for (const c of n.children) todo.push({ n: c, above: n === root ? above : [...above, n.name] })
  }
  return found
}

export interface Sandwich {
  // what called the function: its callers, nearest first, as a tree under the function
  callers: FlameNode
  // what it called, under the function
  callees: FlameNode
  // the time the function and all under it hold
  total: number
  self: number
}

/** The sandwich of a function: its callers above it and its callees below it, over every place it stands. Null when the tree has no such function. */
export function sandwichOf(root: FlameNode, name: string): Sandwich | null {
  const at = outermost(root, name)
  if (at.length === 0) return null
  const callerStacks: Stack[] = []
  const calleeStacks: Stack[] = []
  let total = 0
  let self = 0
  for (const { n, above } of at) {
    total += n.total
    self += n.self
    if (above.length > 0) callerStacks.push({ path: [...above].reverse(), weight: n.total })
    else callerStacks.push({ path: [], weight: n.total })
    if (n.self > 0) calleeStacks.push({ path: [], weight: n.self })
    const todo: { n: FlameNode; path: string[] }[] = n.children.map((c) => ({ n: c, path: [c.name] }))
    while (todo.length > 0) {
      const { n: m, path } = todo.pop() as (typeof todo)[number]
      if (m.self > 0) calleeStacks.push({ path, weight: m.self })
      for (const c of m.children) todo.push({ n: c, path: [...path, c.name] })
    }
  }
  const callers = buildTree(callerStacks.filter((s) => s.path.length > 0), name)
  const callees = buildTree(calleeStacks.filter((s) => s.path.length > 0), name)
  // a node with no path above it still counts in the function's own total
  callers.total = total
  callees.total = total
  callees.self = self
  return { callers, callees, total, self }
}

export interface Diff {
  // the tree drawn: a node's width is the larger of its shares in the two ranges
  tree: FlameNode
  // the change of a node's share of its range, in points of the whole (B minus A, between -1 and 1)
  delta: Map<FlameNode, number>
  // the node's share in each range (0 to 1)
  shares: Map<FlameNode, { a: number; b: number }>
  // the largest absolute change, for the colour scale
  max: number
}

const DIFF_SCALE = 1_000_000

/** Two trees side by side by name: each node's share of its own range's total is compared, so a longer range does not read as growth. */
export function diffTrees(a: FlameNode | null, b: FlameNode | null): Diff {
  const aT = a?.total ?? 0
  const bT = b?.total ?? 0
  const delta = new Map<FlameNode, number>()
  const shares = new Map<FlameNode, { a: number; b: number }>()
  const root: FlameNode = { name: b?.name ?? a?.name ?? 'all', total: 0, self: 0, children: [] }
  let max = 0
  const todo: { out: FlameNode; a?: FlameNode; b?: FlameNode }[] = [{ out: root, a: a ?? undefined, b: b ?? undefined }]
  while (todo.length > 0) {
    const { out, a: na, b: nb } = todo.pop() as (typeof todo)[number]
    const sa = na && aT > 0 ? na.total / aT : 0
    const sb = nb && bT > 0 ? nb.total / bT : 0
    out.total = Math.max(sa, sb) * DIFF_SCALE
    out.self = Math.max(na && aT > 0 ? na.self / aT : 0, nb && bT > 0 ? nb.self / bT : 0) * DIFF_SCALE
    const d = sb - sa
    delta.set(out, d)
    shares.set(out, { a: sa, b: sb })
    if (Math.abs(d) > max) max = Math.abs(d)
    const names = new Map<string, { a?: FlameNode; b?: FlameNode }>()
    for (const c of na?.children ?? []) names.set(c.name, { a: c })
    for (const c of nb?.children ?? []) names.set(c.name, { ...names.get(c.name), b: c })
    for (const [name, pair] of names) {
      const child: FlameNode = { name, total: 0, self: 0, children: [] }
      out.children.push(child)
      todo.push({ out: child, a: pair.a, b: pair.b })
    }
  }
  // widest first, as the layout wants its children
  const sort = [root]
  while (sort.length > 0) {
    const n = sort.pop() as FlameNode
    n.children.sort((x, y) => y.total - x.total || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
    sort.push(...n.children)
  }
  return { tree: root, delta, shares, max }
}

/** The colour of a node's change: nothing under 0.1 points, else up (more in B) or down, in four steps by the change over the largest. */
export function diffStep(d: number, max: number): { dir: 'up' | 'down' | 'same'; step: 0 | 1 | 2 | 3 | 4 } {
  if (!(max > 0) || Math.abs(d) < 0.001) return { dir: 'same', step: 0 }
  const r = Math.abs(d) / max
  const step = r > 0.75 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1
  return { dir: d > 0 ? 'up' : 'down', step }
}

/** How solid a comparison's frame is drawn at a step of `diffStep`: the legend and the frames use the same four steps. */
export function diffOpacity(step: 0 | 1 | 2 | 3 | 4): number {
  return step === 0 ? 0.35 : 0.3 + step * 0.17
}

/** A value as the profile's unit says it: nanoseconds as time, bytes as size, anything else the number with its unit. */
export function unitText(v: number, units?: string): string {
  const n = Number.isFinite(v) ? v : 0
  switch (units) {
    case 'nanoseconds':
      return n >= 1e9 ? `${(n / 1e9).toFixed(2)} s` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} ms` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} us` : `${Math.round(n)} ns`
    case 'bytes':
      return n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(2)} GiB` : n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MiB` : n >= 2 ** 10 ? `${(n / 2 ** 10).toFixed(1)} KiB` : `${Math.round(n)} B`
    case 'samples':
    case 'objects':
    case undefined:
    case '':
      return `${Math.round(n)}`
    default:
      return `${Math.round(n)} ${units}`
  }
}

/** The share of a whole as a percent text with one decimal. */
export const percent = (part: number, whole: number): string => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '0.0%')

/** A profile type ID as Pyroscope writes it ("process_cpu:cpu:nanoseconds:cpu:nanoseconds"): the name and the value's unit. */
export function typeParts(id: string): { name: string; sample: string; unit: string } {
  const p = id.split(':')
  return { name: p[0] ?? id, sample: p[1] ?? '', unit: p[2] ?? '' }
}

/** What the label box has typed so far, as the name and value the next read completes: `name` alone completes a name, `name=part` a value. */
export function labelDraft(text: string): { name: string; value: string | null } {
  const eq = text.indexOf('=')
  return eq < 0 ? { name: text.trim(), value: null } : { name: text.slice(0, eq).trim(), value: text.slice(eq + 1).trim() }
}

/** The label=name=value pairs of a box of "name=value" lines, each once; a line that is not one is returned apart. */
export function labelPairs(text: string): { ok: string[]; bad: string[] } {
  const ok: string[] = []
  const bad: string[] = []
  for (const raw of text.split(/[\n,]/)) {
    const line = raw.trim()
    if (!line) continue
    const eq = line.indexOf('=')
    if (eq > 0 && eq < line.length - 1) {
      if (!ok.includes(line)) ok.push(line)
    } else bad.push(line)
  }
  return { ok: ok.slice(0, 10), bad: bad.concat(ok.slice(10)) }
}

/** The labels with the pairs typed in the label box added, at most ten: what Add does, and what a filter saved takes. */
export const labelsWith = (labels: readonly string[], typed: string): string[] => Array.from(new Set([...labels, ...labelPairs(typed).ok])).slice(0, 10)

/** A range of the profile screen as the two RFC 3339 times a read sends. */
export function rangeParams(fromMs: number, toMs: number): { start: string; end: string } {
  return { start: new Date(fromMs).toISOString(), end: new Date(toMs).toISOString() }
}

/** The range just before one, as long as it: what a comparison starts from. */
export function priorRange(fromMs: number, toMs: number): { fromMs: number; toMs: number } {
  const len = toMs - fromMs
  return { fromMs: fromMs - len, toMs: fromMs }
}

/**
 * The functions whose share of their profile grew most from the first profile to the second and the ones that shrank
 * most (by total share, the table's change column), at most `n` names each, names only. A function in one profile and
 * not the other counts with 0 in the other. Ties go by name.
 */
export function changedFunctions(a: readonly FunctionRow[], aTotal: number, b: readonly FunctionRow[], bTotal: number, n = 5): { grew: string[]; shrank: string[] } {
  const share = (rows: readonly FunctionRow[], whole: number) => new Map(rows.map((r) => [r.name, whole > 0 ? r.total / whole : 0]))
  const sa = share(a, aTotal)
  const sb = share(b, bTotal)
  const change = [...new Set([...sa.keys(), ...sb.keys()])].map((name) => ({ name, d: (sb.get(name) ?? 0) - (sa.get(name) ?? 0) }))
  const order = (x: { name: string; d: number }, y: { name: string; d: number }) => Math.abs(y.d) - Math.abs(x.d) || x.name.localeCompare(y.name)
  return {
    grew: change.filter((c) => c.d > 0).sort(order).slice(0, n).map((c) => c.name),
    shrank: change.filter((c) => c.d < 0).sort(order).slice(0, n).map((c) => c.name),
  }
}
