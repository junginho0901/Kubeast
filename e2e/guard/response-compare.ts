// The comparison of safety net (a), e2e/guard/response-diff.spec.ts: an answer is flattened into cells (path → value),
// and one request's three answers — old build, new build, old build again — are sorted per cell. Old and old again
// differ: noise. They agree and the new build differs: a real difference, or a known one the ignore file lists.

export type Answer = { status: number | string; headers?: Record<string, string>; body: unknown }
export type Cells = Map<string, string>

// A list's rows are paired by what names them, not by position, so a row added at the top is one difference. The
// order of the names is a cell of its own: rows in another order are on the screen too.
const NAME_FIELDS = ['metadata.uid', 'uid', 'uuid', 'id', 'ID', 'fingerprint', 'key'] as const
const at = (o: Record<string, unknown>, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o)

function nameOf(row: Record<string, unknown>, skip?: Set<string>): string | null {
  // an event is named by its object, reason and message: its times are what a change moves, and rows of one second have no order
  const object = row.involved_object as Record<string, unknown> | undefined
  if (object && typeof object === 'object') return [object.kind, object.namespace, object.name, row.reason, row.message].join('/')
  for (const f of NAME_FIELDS) {
    if (skip?.has(f)) continue
    const v = at(row, f)
    if (typeof v === 'string' || typeof v === 'number') return String(v)
  }
  const named = (at(row, 'metadata.name') ?? row.name) as unknown
  // a group of a catalog (the permissions' categories) is named by its category, a discovery list by its groupVersion
  if (typeof named !== 'string') return typeof row.category === 'string' ? row.category : typeof row.groupVersion === 'string' ? row.groupVersion : null
  const ns = (at(row, 'metadata.namespace') ?? row.namespace) as unknown
  const kind = row.kind ?? row.type
  // a rollout's revisions share the owner's name
  const revision = typeof row.revision === 'string' || typeof row.revision === 'number' ? [String(row.revision)] : []
  return [typeof kind === 'string' ? kind : '', typeof ns === 'string' ? ns : '', named, ...revision].join('/')
}

function rowNames(rows: unknown[], skip?: Set<string>): string[] | null {
  if (rows.length === 0) return null
  // a list of plain values is named by the values: another order is one cell, not a difference at each position
  const plain = rows.every((r) => typeof r === 'string' || typeof r === 'number')
  if (!plain && !rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) return null
  const names = rows.map((r) => (plain ? String(r) : nameOf(r as Record<string, unknown>, skip)))
  if (names.some((n) => n === null)) return null
  if (new Set(names).size === names.length) return names as string[]
  if (plain) return null
  // the same name twice (an event that happened again): each is that name's first, second…
  const seen = new Map<string, number>()
  return (names as string[]).map((name) => {
    const nth = (seen.get(name) ?? 0) + 1
    seen.set(name, nth)
    return nth === 1 ? name : `${name}#${nth}`
  })
}

// The name fields only some of the answers' rows have, by list ("$.items[].ports"). A field one build added or dropped
// cannot name that list's rows: the same row would be two, and every cell of it added and removed.
export type OneSided = Map<string, Set<string>>

function oneSided(answers: Answer[]): OneSided {
  const sides = answers.map((a) => {
    const lists = new Map<string, Set<string>>()
    const walk = (value: unknown, list: string): void => {
      if (Array.isArray(value)) {
        for (const row of value) {
          if (row && typeof row === 'object' && !Array.isArray(row)) {
            const has = lists.get(list) ?? new Set<string>()
            lists.set(list, has)
            for (const f of NAME_FIELDS) if (at(row as Record<string, unknown>, f) !== undefined) has.add(f)
          }
          walk(row, `${list}[]`)
        }
      } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) walk(v, `${list}.${k}`)
      }
    }
    walk(a.body, '$')
    return lists
  })
  const out: OneSided = new Map()
  for (const list of new Set(sides.flatMap((s) => [...s.keys()]))) {
    const held = sides.map((s) => s.get(list)).filter((s): s is Set<string> => !!s)
    out.set(list, new Set(NAME_FIELDS.filter((f) => held.some((s) => s.has(f)) && !held.every((s) => s.has(f)))))
  }
  return out
}

export function flatten(value: unknown, path = '$', out: Cells = new Map(), skip: OneSided = new Map(), list = '$'): Cells {
  if (Array.isArray(value)) {
    const names = rowNames(value, skip.get(list))
    out.set(`${path}.$length`, String(value.length))
    if (names) out.set(`${path}.$order`, names.join(' '))
    value.forEach((v, i) => flatten(v, names ? `${path}[${names[i]}]` : `${path}[${i}]`, out, skip, `${list}[]`))
  } else if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    if (keys.length === 0) out.set(path, '{}')
    for (const k of keys) flatten((value as Record<string, unknown>)[k], `${path}.${k}`, out, skip, `${list}.${k}`)
  } else {
    out.set(path, JSON.stringify(value) ?? 'undefined')
  }
  return out
}

export function cellsOf(a: Answer, skip?: OneSided): Cells {
  const out = flatten(a.body, '$', new Map(), skip)
  out.set('$status', String(a.status))
  for (const [k, v] of Object.entries(a.headers ?? {})) out.set(`$header.${k}`, v)
  return out
}

export type Kind = 'changed' | 'added' | 'removed'
export type Difference = { cell: string; kind: Kind; old: string | null; new: string | null }
export type Sorted = { cells: number; real: Difference[]; noise: string[] }

export function sortCells(old1: Answer, fresh: Answer, old2: Answer): Sorted {
  const skip = oneSided([old1, fresh, old2])
  const a = cellsOf(old1, skip)
  const n = cellsOf(fresh, skip)
  const b = cellsOf(old2, skip)
  const real: Difference[] = []
  const noise: string[] = []
  const all = new Set([...a.keys(), ...n.keys(), ...b.keys()])
  for (const cell of all) {
    const o1 = a.get(cell)
    const o2 = b.get(cell)
    const v = n.get(cell)
    if (o1 !== o2) noise.push(cell)
    else if (v !== o1) real.push({ cell, kind: o1 === undefined ? 'added' : v === undefined ? 'removed' : 'changed', old: o1 ?? null, new: v ?? null })
  }
  return { cells: all.size, real, noise }
}

// The new answer is a list each old answer holds with some rows left out: every row the new build answered is a row of
// both old answers, all its cells the same, in the same order.
export function rowsLeftOut(old1: Answer, fresh: Answer, old2: Answer): boolean {
  const rows = (a: Answer) => (Array.isArray(a.body) ? a.body.map((r) => JSON.stringify([...flatten(r)].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))) : null)
  const kept = rows(fresh)
  const within = (old: string[] | null) => {
    if (!old || !kept) return false
    let i = 0
    for (const row of old) if (i < kept.length && row === kept[i]) i++
    return i === kept.length
  }
  return within(rows(old1)) && within(rows(old2))
}

// Each named row's path in an answer, and for a later row of a name (`[name#2]`, `[name#3]` …) the path of its first.
function rowPaths(value: unknown, skip: OneSided, path = '$', list = '$', out = new Map<string, string | null>()): Map<string, string | null> {
  if (Array.isArray(value)) {
    const names = rowNames(value, skip.get(list))
    value.forEach((v, i) => {
      const at = names ? `${path}[${names[i]}]` : `${path}[${i}]`
      if (names) {
        const own = v && typeof v === 'object' && !Array.isArray(v) ? nameOf(v as Record<string, unknown>, skip.get(list)) : String(v)
        out.set(at, own !== null && own !== names[i] ? `${path}[${own}]` : null)
      }
      rowPaths(v, skip, at, `${list}[]`, out)
    })
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) rowPaths(v, skip, `${path}.${k}`, `${list}.${k}`, out)
  }
  return out
}

// The cells of a name's later rows that one side holds past the other's last: both old answers hold the row and the
// new one does not, or the new one holds it and neither old one does, while all three hold the name's first row.
export function tailCopies(old1: Answer, fresh: Answer, old2: Answer): (cell: string) => boolean {
  const skip = oneSided([old1, fresh, old2])
  const [a, n, b] = [old1, fresh, old2].map((x) => rowPaths(x.body, skip))
  const tails: string[] = []
  for (const [row, first] of new Map([...a, ...n, ...b])) {
    if (!first || !(a.has(first) && b.has(first) && n.has(first))) continue
    if ((a.has(row) && b.has(row) && !n.has(row)) || (!a.has(row) && !b.has(row) && n.has(row))) tails.push(row)
  }
  return (cell) => tails.some((row) => cell.startsWith(`${row}.`))
}

// One row the new build adds to a list, by its name: the row's cells, which neither old answer has, and the list's own
// two cells while the old list is the new one without that row: its count one higher, its names in the same order.
export function addsRow(d: Difference, row: string): boolean {
  if (d.kind === 'added') return d.cell.includes(`[${row}].`)
  if (d.old === null || d.new === null) return false
  if (d.cell.endsWith('.$length')) return Number(d.new) === Number(d.old) + 1
  if (!d.cell.endsWith('.$order')) return false
  const names = d.new.split(' ')
  return names.includes(row) && names.filter((name) => name !== row).join(' ') === d.old
}

// A known difference: which requests (route), which cells, optionally whose answers (user) and on which cluster
// (cluster), why, and the PR that made it. A rule with no reason or PR is refused; the file's changes show in the diff of
// whichever PR adds to it. A rule whose cells take in `$status` names the status the new build answers (newStatus), so a
// server error is never a known difference. A rule with rowsLeftOut takes its cells only from an answer rowsLeftOut holds,
// one with tailCopies only the cells tailCopies names, one with addedRow only the differences addsRow takes, and one
// with kind only the differences of that kind.
export type IgnoreRule = {
  route: string; cell: string; user?: string; cluster?: string; newStatus?: string; rowsLeftOut?: boolean; tailCopies?: boolean; addedRow?: string; kind?: Difference['kind']; why: string; pr: string
}
export function compileRules(rules: IgnoreRule[]): ((route: string, cell: string, user?: string, newStatus?: string, cluster?: string, leftOut?: boolean, tailCopy?: boolean, difference?: Difference) => IgnoreRule | null) {
  const compiled = rules.map((r) => {
    if (!r.why?.trim() || !r.pr?.trim()) throw new Error(`an ignore rule needs a reason and a PR: ${JSON.stringify(r)}`)
    const cell = new RegExp(r.cell)
    if (cell.test('$status') && !r.newStatus) throw new Error(`an ignore rule that takes in $status names newStatus: ${JSON.stringify(r)}`)
    const pattern = (p?: string) => (p ? new RegExp(p) : null)
    return { rule: r, route: new RegExp(r.route), cell, user: pattern(r.user), cluster: pattern(r.cluster), newStatus: pattern(r.newStatus) }
  })
  return (route, cell, user = '', newStatus = '', cluster = '', leftOut = false, tailCopy = false, difference) => compiled.find((c) => c.route.test(route)
    && c.cell.test(cell) && (!c.user || c.user.test(user)) && (!c.cluster || c.cluster.test(cluster)) && (!c.newStatus || c.newStatus.test(newStatus))
    && (!c.rule.rowsLeftOut || leftOut) && (!c.rule.tailCopies || tailCopy)
    && (c.rule.kind === undefined || difference?.kind === c.rule.kind)
    && (c.rule.addedRow === undefined || (!!difference && addsRow(difference, c.rule.addedRow))))?.rule ?? null
}

// The cluster a request asked: a GET's `cluster` parameter, a live request's cluster id ("live <cluster> <path>?<query>").
export function clusterOf(request: string): string {
  const live = /^live (\S*) /.exec(request)
  if (live) return live[1]
  const query = request.split('?')[1] ?? ''
  return new URLSearchParams(query).get('cluster') ?? ''
}

// /api/v1/cluster/pods/x?cluster=self → the same text; rows of the table group by path without the query.
export const routeOf = (key: string) => key.split('?')[0]
