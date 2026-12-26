// A panel's expressions: queries that take other queries' series and compute (Grafana's Math and Reduce, imported as
// targets of its expression data source and kept in the query's ext). They send nothing; the panel reads the queries
// they name, hidden or not, and these are worked out on the answer. A kind this does not work out (resample, classic
// condition, threshold, SQL) is not run, as before.

import type { Frame } from './queries'
import type { Query } from './model'

type Ext = Record<string, unknown>
const extOf = (q: Query): Ext => (q.ext ?? {}) as Ext

/** Whether the query is a target of Grafana's expression data source. */
export function isExpressionTarget(q: Query): boolean {
  const ds = extOf(q).datasource as { uid?: unknown; type?: unknown } | string | undefined
  return typeof ds === 'object' && ds !== null ? ds.uid === '__expr__' || ds.type === '__expr__' : ds === '__expr__'
}

/** Whether the panel works this query out itself (a Math or a Reduce). */
export function isExpression(q: Query): boolean {
  if (!isExpressionTarget(q)) return false
  const e = extOf(q)
  return (e.type === 'math' || e.type === 'reduce') && typeof e.expression === 'string' && e.expression.trim() !== ''
}

const REF = /\$(?:\{([^}]+)\}|([A-Za-z_]\w*))/g

/** The refIds an expression reads. */
export function expressionInputs(q: Query): string[] {
  const e = extOf(q)
  const text = typeof e.expression === 'string' ? e.expression : ''
  if (e.type === 'reduce') return [text.trim().replace(/^\$\{?|\}?$/g, '')]
  return [...text.matchAll(REF)].map((m) => m[1] ?? m[2])
}

/** The refIds that queries are kept to be read for: what the panel's expressions read. */
export function feedsOf(queries: readonly Query[] | undefined): Set<string> {
  const out = new Set<string>()
  for (const q of queries ?? []) if (isExpression(q)) for (const r of expressionInputs(q)) out.add(r)
  return out
}

// ---- Math ----

// a set of series, or (number) a set of single values: a Reduce's results and an instant read
type Operand = { num: number } | { series: Frame[]; number?: boolean }
type Token = { t: 'num' | 'ref' | 'name' | 'op'; v: string }

const OPS = ['**', '==', '!=', '>=', '<=', '&&', '||', '+', '-', '*', '/', '%', '>', '<', '!', '(', ')', ',']

function tokens(text: string): Token[] | null {
  const out: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) { i++; continue }
    const hex = /^0[xX][0-9a-fA-F]+/.exec(text.slice(i))
    if (hex) { out.push({ t: 'num', v: String(parseInt(hex[0], 16)) }); i += hex[0].length; continue }
    const octal = /^0[0-7]+(?![\d.eE])/.exec(text.slice(i))
    if (octal) { out.push({ t: 'num', v: String(parseInt(octal[0], 8)) }); i += octal[0].length; continue }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i))
    if (num) { out.push({ t: 'num', v: num[0] }); i += num[0].length; continue }
    const ref = /^\$(?:\{([^}]+)\}|([A-Za-z_]\w*))/.exec(text.slice(i))
    if (ref) { out.push({ t: 'ref', v: ref[1] ?? ref[2] }); i += ref[0].length; continue }
    const name = /^[A-Za-z_]\w*/.exec(text.slice(i))
    if (name) { out.push({ t: 'name', v: name[0] }); i += name[0].length; continue }
    const op = OPS.find((o) => text.startsWith(o, i))
    if (!op) return null
    out.push({ t: 'op', v: op }); i += op.length
  }
  return out
}

const clean = (n: number): number | null => (Number.isFinite(n) ? n : null)

function mapSeries(f: Frame, fn: (v: number) => number | null): Frame {
  return { ...f, values: f.values.map((v) => (v === null ? null : fn(v))) }
}

const subsetOf = (x: Record<string, string>, y: Record<string, string>): boolean => Object.entries(x).every(([k, v]) => y[k] === v)

// Grafana's join of two sets: one item each join; an item with no labels joins anything; equal labels, or labels one of
// which is a subset of the other's, join
function joined(a: Frame[], b: Frame[]): [Frame, Frame][] {
  if (a.length === 1 && b.length === 1) return [[a[0], b[0]]]
  return a.flatMap((f) => b.filter((g) => subsetOf(f.labels, g.labels) || subsetOf(g.labels, f.labels)).map((g) => [f, g] as [Frame, Frame]))
}
const larger = (f: Frame, g: Frame): Record<string, string> => (Object.keys(g.labels).length > Object.keys(f.labels).length ? g.labels : f.labels)

// The seconds after which two steps meet again (their least common multiple, in milliseconds); the one there is, else 0.
function commonStep(a = 0, b = 0): number {
  const x = Math.round(a * 1000)
  const y = Math.round(b * 1000)
  if (!x || !y) return (x || y) / 1000
  let m = x
  let n = y
  while (n) [m, n] = [n, m % n]
  return ((x / m) * y) / 1000
}

function binary(op: string, a: Operand, b: Operand): Operand | null {
  if (!own(BINARY, op)) return null
  const fn = BINARY[op]
  const at = (x: number | null, y: number | null): number | null => (x === null || y === null ? null : clean(fn(x, y)))
  if ('num' in a && 'num' in b) return { num: fn(a.num, b.num) }
  if ('num' in a && 'series' in b) {
    const k = a.num
    return { series: b.series.map((f) => ({ ...f, values: f.values.map((v) => at(k, v)) })), number: b.number }
  }
  if ('series' in a && 'num' in b) {
    const k = b.num
    return { series: a.series.map((f) => ({ ...f, values: f.values.map((v) => at(v, k)) })), number: a.number }
  }
  if (!('series' in a) || !('series' in b)) return null
  const pairs = joined(a.series, b.series)
  // numbers meet numbers; a number meets every point of a series; series meet at the times both have
  if (a.number && b.number) return { number: true, series: pairs.map(([f, g]) => ({ ...f, labels: larger(f, g), values: [at(f.values[0] ?? null, g.values[0] ?? null)] })) }
  if (a.number) return { series: pairs.map(([f, g]) => ({ ...g, labels: larger(f, g), values: g.values.map((v) => at(f.values[0] ?? null, v)) })) }
  if (b.number) return { series: pairs.map(([f, g]) => ({ ...f, labels: larger(f, g), values: f.values.map((v) => at(v, g.values[0] ?? null)) })) }
  return {
    series: pairs.map(([f, g]) => {
      const at2 = new Map(g.times.map((t, i) => [t, g.values[i]]))
      const times: number[] = []
      const values: (number | null)[] = []
      f.times.forEach((t, i) => {
        if (!at2.has(t)) return
        times.push(t)
        values.push(at(f.values[i], at2.get(t) ?? null))
      })
      // the result has a value only where both have one: it runs at the steps' common multiple
      const step = commonStep(f.step, g.step)
      return { ...f, labels: larger(f, g), times, values, ...(step ? { step } : {}) }
    }),
  }
}

const own = (table: object, name: string): boolean => Object.prototype.hasOwnProperty.call(table, name)
// the most parentheses, nested functions or signs a Math expression stacks (each counts one)
const MAX_DEPTH = 100

const BINARY: Record<string, (x: number, y: number) => number> = {
  '+': (x, y) => x + y, '-': (x, y) => x - y, '*': (x, y) => x * y, '/': (x, y) => x / y, '%': (x, y) => x % y, '**': (x, y) => x ** y,
  '==': (x, y) => +(x === y), '!=': (x, y) => +(x !== y), '>': (x, y) => +(x > y), '<': (x, y) => +(x < y), '>=': (x, y) => +(x >= y), '<=': (x, y) => +(x <= y),
  '&&': (x, y) => +(x !== 0 && y !== 0), '||': (x, y) => +(x !== 0 || y !== 0),
}

const UNARY: Record<string, (x: number) => number> = {
  abs: Math.abs, ceil: Math.ceil, floor: Math.floor, round: Math.round, log: Math.log,
  is_nan: (x) => +Number.isNaN(x), is_inf: (x) => +(x === Infinity || x === -Infinity), is_null: () => 0, is_number: (x) => +Number.isFinite(x),
}

// precedence, loosest first
const LEVELS: string[][] = [['||'], ['&&'], ['==', '!=', '>', '<', '>=', '<='], ['+', '-'], ['*', '/', '%']]

/** The series of a Math expression over the panel's answers by refId, or null when it cannot be worked out. */
export function evalMath(expression: string, by: Map<string, Frame[]>): Frame[] | null {
  const toks = tokens(expression)
  if (!toks) return null
  let pos = 0
  let bad = false
  let depth = 0
  const peek = (): Token | undefined => toks[pos]
  const takeOp = (...ops: string[]): string | null => {
    const t = peek()
    if (t?.t === 'op' && ops.includes(t.v)) { pos++; return t.v }
    return null
  }
  const level = (n: number): Operand | null => {
    if (n === LEVELS.length) return power()
    let left = level(n + 1)
    for (let op = takeOp(...LEVELS[n]); op && left; op = takeOp(...LEVELS[n])) {
      const right = level(n + 1)
      left = right ? binary(op, left, right) : null
    }
    return left
  }
  const power = (): Operand | null => {
    // left to right, and tighter than the sign (read off Grafana 13.4: 2 ** 3 ** 2 is 64, -2 ** 2 is 4)
    let base = unary()
    while (base && takeOp('**')) {
      const exp = unary()
      base = exp ? binary('**', base, exp) : null
    }
    return base
  }
  const unary = (): Operand | null => {
    if (++depth > MAX_DEPTH) throw new Error('too deep')
    try { return unaryBody() } finally { depth-- }
  }
  const unaryBody = (): Operand | null => {
    if (takeOp('-')) {
      const x = unary()
      return x ? binary('*', { num: -1 }, x) : null
    }
    if (takeOp('!')) {
      const x = unary()
      return x ? binary('==', x, { num: 0 }) : null
    }
    return atom()
  }
  const atom = (): Operand | null => {
    const t = toks[pos++]
    if (!t) return null
    if (t.t === 'num') return { num: Number(t.v) }
    if (t.t === 'ref') {
      const s = by.get(t.v)
      if (!s) bad = true
      return s ? { series: s, number: s.length > 0 && s.every((f) => f.number) } : null
    }
    if (t.t === 'op' && t.v === '(') {
      const x = level(0)
      return takeOp(')') ? x : null
    }
    if (t.t === 'name') {
      if (!takeOp('(')) return null
      if (takeOp(')')) return t.v === 'inf' ? { num: Infinity } : t.v === 'infn' ? { num: -Infinity } : t.v === 'nan' || t.v === 'null' ? { num: NaN } : null
      const x = level(0)
      if (!x || !takeOp(')')) return null
      if (!own(UNARY, t.v)) return null
      const fn = UNARY[t.v]
      if ('num' in x) return { num: fn(x.num) }
      // a null is a value only to is_null
      if (t.v === 'is_null') return { series: x.series.map((f) => ({ ...f, values: f.values.map((v) => +(v === null)) })), number: x.number }
      return { series: x.series.map((f) => mapSeries(f, (v) => clean(fn(v)))), number: x.number }
    }
    return null
  }
  try {
    const out = level(0)
    if (!out || bad || pos !== toks.length) return null
    return 'series' in out ? out.series : null
  } catch {
    return null
  }
}

// ---- Reduce ----

const REDUCERS: Record<string, (v: number[]) => number> = {
  sum: (v) => v.reduce((a, b) => a + b, 0), mean: (v) => v.reduce((a, b) => a + b, 0) / v.length,
  min: (v) => v.reduce((a, b) => (b < a ? b : a), Infinity), max: (v) => v.reduce((a, b) => (b > a ? b : a), -Infinity), count: (v) => v.length, last: (v) => v[v.length - 1],
}

/**
 * One point for each series of the input: its values reduced (a number, kept with the series' labels). Strict mode gives
 * no value where a series has a null, but count (the points) and last (the last point); a series with no points sums to 0.
 */
export function evalReduce(input: Frame[], reducer: string, mode: string, replaceWith: number): Frame[] | null {
  if (!own(REDUCERS, reducer)) return null
  // the value that replaces a null is a number (a text or an object is not worked with)
  if (mode === 'replaceNN' && !Number.isFinite(replaceWith)) return null
  const fn = REDUCERS[reducer]
  return input.map((f) => {
    let vals: (number | null)[] = f.values
    if (mode === 'dropNN') vals = vals.filter((v) => v !== null)
    else if (mode === 'replaceNN') vals = vals.map((v) => (v === null ? replaceWith : v))
    const known = vals.filter((v): v is number => v !== null)
    let reduced: number | null
    if (reducer === 'count') reduced = vals.length
    else if (reducer === 'last') reduced = vals.length > 0 ? vals[vals.length - 1] : null
    else if (known.length !== vals.length) reduced = null
    else if (vals.length === 0) reduced = reducer === 'sum' ? 0 : null
    else reduced = clean(fn(known))
    return { ...f, times: [f.times.length ? f.times[f.times.length - 1] : 0], values: [reduced], number: true as const }
  })
}

// ---- the panel's answer ----

// the metric name is not a label of the result: it goes beside the letter as a word, not inside the braces
const nameOf = (refId: string, labels: Record<string, string>): string => {
  const { __name__: metric = '', ...rest } = labels
  const l = Object.entries(rest)
  const head = metric ? `${refId} ${metric}` : refId
  return l.length === 0 ? head : `${head} {${l.map(([k, v]) => `${k}="${v}"`).join(', ')}}`
}

export interface ExpressionRun {
  frames: Frame[]
  // refIds of the expressions that could not be worked out (a kind, a function or a name this does not know, a cycle)
  failed: string[]
}

/**
 * The panel's frames with its expressions worked out: the queries read only to feed an expression (hidden) leave, and
 * each expression's series come in its place in the panel's order. An expression works on its own set of frames: the
 * comparison's and each pinned value's (their group) are worked out apart, so they never mix with the panel's own. An
 * expression it cannot work out is listed (its input stays hidden); a panel with no expression is returned as it was.
 */
export function runExpressions(queries: readonly Query[] | undefined, frames: Frame[]): ExpressionRun {
  const list = queries ?? []
  // a target of the expression data source of a kind this does not work out (resample, threshold, SQL)
  const unsupported = list.filter((q) => isExpressionTarget(q) && !isExpression(q) && typeof extOf(q).expression === 'string' && String(extOf(q).expression).trim() !== '').map((q) => q.refId)
  if (!list.some(isExpression)) return { frames, failed: unsupported }
  const exprs = new Map(list.filter(isExpression).map((q) => [q.refId, q]))
  // of a panel asked of several clusters each cluster is worked out apart too: no value of one meets another's
  const keyOf = (f: Frame): string => `${f.group ?? ''}\n${f.of?.id ?? ''}`
  const groups = frames.some((f) => f.of) ? [...new Set(frames.map(keyOf))] : [...new Set(['', ...frames.map((f) => f.group ?? '')])].map((g) => `${g}\n`)
  const failed = new Set<string>(unsupported)
  const perGroup = groups.map((key) => {
    const g = key.slice(0, key.indexOf('\n'))
    const mine = frames.filter((f) => keyOf(f) === key)
    const of = mine[0]?.of
    const named = (id: string, labels: Record<string, string>): string => {
      if (!of) return nameOf(id, labels)
      const { cluster: _cluster, exported_cluster: _exported, ...rest } = labels
      return `${nameOf(id, rest)} · ${of.name}`
    }
    const tail = mine.find((f) => f.tail)?.tail ?? ''
    const by = new Map<string, Frame[]>()
    // a query of the panel with no series is an empty set
    for (const q of list) if (!exprs.has(q.refId) && !isExpressionTarget(q)) by.set(q.refId, [])
    for (const f of mine) if (by.has(f.refId)) by.get(f.refId)?.push(f)
    const state = new Map<string, 'busy' | 'done' | 'failed'>()
    // an expression after those it reads (a stack, so a long chain is no deeper than a short one, and the order the
    // expressions are written in changes nothing); one that reads itself, round a ring, is not worked out
    const work = (start: string): void => {
      const stack = [start]
      const expanded = new Set<string>()
      while (stack.length > 0) {
        const id = stack[stack.length - 1]
        const q = exprs.get(id)
        const known = state.get(id)
        if (!q || (known && known !== 'busy')) { stack.pop(); continue }
        const inputs = expressionInputs(q)
        if (!expanded.has(id)) {
          expanded.add(id)
          state.set(id, 'busy')
          for (const r of inputs) if (exprs.has(r) && !state.has(r)) stack.push(r)
          continue
        }
        stack.pop()
        let made: Frame[] | null = null
        if (inputs.every((r) => (exprs.has(r) ? state.get(r) === 'done' : by.has(r)))) {
          try {
            const e = extOf(q)
            const settings = (e.settings ?? {}) as Ext
            const replace = settings.replaceWithValue === undefined ? 0 : settings.replaceWithValue
            made = e.type === 'math' ? evalMath(String(e.expression), by)
              : evalReduce(by.get(inputs[0]) ?? [], String(e.reducer ?? ''), String((settings.mode as string | undefined) ?? 'strict'), typeof replace === 'number' ? replace : NaN)
          } catch {
            made = null
          }
        }
        if (!made) { state.set(id, 'failed'); failed.add(id); by.set(id, []); continue }
        by.set(id, made.map((f) => ({ ...f, refId: id, name: named(id, f.labels) + tail, ...(of ? { of: { id: of.id, name: of.name } } : {}), ...(g ? { group: g, tail } : {}) })))
        state.set(id, 'done')
      }
    }
    for (const refId of exprs.keys()) work(refId)
    return by
  })
  const out: Frame[] = []
  for (const q of list) {
    if (q.hide || (isExpressionTarget(q) && !exprs.has(q.refId))) continue
    for (const by of perGroup) out.push(...(by.get(q.refId) ?? []))
  }
  return { frames: out, failed: [...failed] }
}

export const applyExpressions = (queries: readonly Query[] | undefined, frames: Frame[]): Frame[] => runExpressions(queries, frames).frames
