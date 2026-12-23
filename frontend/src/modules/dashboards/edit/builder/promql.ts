// The builder's state written as PromQL, and PromQL read back into the state. A query the builder cannot hold (a
// subquery, `on(...)` matching, a function it has no operation for) is not forced into it: `analyze` answers why, and
// the box stays code. The text the person wrote is the one truth; the builder reads it and, only after an edit in the
// builder, writes it again, so changing between the two never rewrites a query nobody edited.

import { OPTIONAL_PARAMS, specOf, type BuilderState, type LabelFilter, type MatchOp, type Matching, type Operation } from './model'

/** `on (a, b) group_left (c)` as PromQL writes it. */
export function matchingText(m: Matching): string {
  const grouping = m.group ? ` group_${m.group}${m.extra && m.extra.length > 0 ? ` (${m.extra.join(', ')})` : ''}` : ''
  return `${m.mode} (${m.labels.join(', ')})${grouping}`
}

export type UnsupportedCode =
  | 'empty' | 'syntax' | 'comment' | 'subquery' | 'function' | 'vectorMatching' | 'setOperator' | 'atModifier'
  | 'unary' | 'numberExpression' | 'scalarLeft' | 'rangeVector' | 'noMetric' | 'nameMatcher' | 'metricVariable'
  | 'quotedLabel' | 'argument' | 'stringArgument'

export interface Unsupported {
  code: UnsupportedCode
  // the word or the place the reason is about
  detail?: string
}

export type Analysis = { ok: true; state: BuilderState } | { ok: false; reason: Unsupported }

class Refuse extends Error {
  constructor(readonly reason: Unsupported) {
    super(reason.code)
  }
}
const refuse = (code: UnsupportedCode, detail?: string): never => {
  throw new Refuse({ code, detail })
}

// ---- tokens ----

type TokType = 'id' | 'num' | 'str' | 'dur' | 'var' | 'op' | 'punct' | 'eof'
interface Tok {
  t: TokType
  v: string
  at: number
}

const DURATION = /^(?:\d+(?:ms|s|m|h|d|w|y))+(?![A-Za-z0-9_])/
const NUMBER = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?![A-Za-z_])/
const VARIABLE = /^(?:\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\[\[[^\]]*\]\])/
const IDENT = /^[A-Za-z_:][A-Za-z0-9_:]*/
const OPERATOR = /^(?:==|!=|=~|!~|>=|<=|=|>|<|\+|-|\*|\/|%|\^)/

function lex(text: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (c === '#') return refuse('comment')
    const rest = text.slice(i)
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      let value = ''
      for (; j < text.length && text[j] !== c; j++) {
        if (text[j] === '\\' && c !== '`') {
          const n = text[j + 1]
          if (n === undefined) return refuse('syntax')
          value += n === 'n' ? '\n' : n === 't' ? '\t' : n
          j++
        } else value += text[j]
      }
      if (j >= text.length) return refuse('syntax')
      out.push({ t: 'str', v: value, at: i })
      i = j + 1
      continue
    }
    const v = VARIABLE.exec(rest)
    if (v) {
      out.push({ t: 'var', v: v[0], at: i })
      i += v[0].length
      continue
    }
    const d = DURATION.exec(rest)
    if (d) {
      out.push({ t: 'dur', v: d[0], at: i })
      i += d[0].length
      continue
    }
    const n = NUMBER.exec(rest)
    if (n) {
      out.push({ t: 'num', v: n[0], at: i })
      i += n[0].length
      continue
    }
    const id = IDENT.exec(rest)
    if (id) {
      const word = id[0]
      out.push({ t: /^(?:inf|nan)$/i.test(word) ? 'num' : 'id', v: word, at: i })
      i += word.length
      continue
    }
    const op = OPERATOR.exec(rest)
    if (op) {
      out.push({ t: 'op', v: op[0], at: i })
      i += op[0].length
      continue
    }
    if ('(){}[],'.includes(c)) {
      out.push({ t: 'punct', v: c, at: i })
      i++
      continue
    }
    if (c === '@') return refuse('atModifier')
    return refuse('syntax', c)
  }
  out.push({ t: 'eof', v: '', at: text.length })
  return out
}

// ---- syntax tree ----

interface Matcher {
  label: string
  op: MatchOp
  value: string
}
type Node =
  | { k: 'sel'; metric?: string; matchers: Matcher[]; range?: string; offset?: string }
  | { k: 'num'; v: string }
  | { k: 'var'; v: string }
  | { k: 'str' }
  | { k: 'call'; fn: string; args: Node[] }
  | { k: 'agg'; op: string; by?: { without: boolean; labels: string[] }; args: Node[] }
  | { k: 'bin'; op: string; l: Node; r: Node; match?: Matching }
  | { k: 'paren'; e: Node }

const PREC: Record<string, number> = { '^': 5, '*': 4, '/': 4, '%': 4, '+': 3, '-': 3, '==': 2, '!=': 2, '>': 2, '<': 2, '>=': 2, '<=': 2 }
const AGGREGATORS = new Set(['sum', 'avg', 'min', 'max', 'count', 'group', 'stddev', 'stdvar', 'topk', 'bottomk', 'quantile', 'count_values', 'limitk', 'limit_ratio'])
const SET_WORDS = new Set(['and', 'or', 'unless', 'atan2'])
const MATCHING_WORDS = new Set(['on', 'ignoring', 'bool', 'group_left', 'group_right'])

class Parser {
  private i = 0
  constructor(private readonly toks: Tok[]) {}

  private get tok(): Tok {
    return this.toks[this.i]
  }
  private next(): Tok {
    return this.toks[this.i++]
  }
  private is(t: TokType, v?: string): boolean {
    return this.tok.t === t && (v === undefined || this.tok.v === v)
  }
  private eat(t: TokType, v?: string): Tok {
    if (!this.is(t, v)) return refuse('syntax', this.tok.v || 'end')
    return this.next()
  }

  parseAll(): Node {
    if (this.is('eof')) return refuse('empty')
    const n = this.expr(0)
    if (!this.is('eof')) return refuse('syntax', this.tok.v)
    return n
  }

  private expr(min: number): Node {
    let left = this.unary()
    for (;;) {
      const t = this.tok
      if (t.t === 'id' && SET_WORDS.has(t.v)) return refuse('setOperator', t.v)
      if (t.t !== 'op' || !(t.v in PREC)) break
      const p = PREC[t.v]
      if (p < min) break
      this.next()
      const match = this.matching()
      const right = this.expr(t.v === '^' ? p : p + 1)
      left = { k: 'bin', op: t.v, l: left, r: right, ...(match ? { match } : {}) }
    }
    return left
  }

  // `on (a, b)` or `ignoring (a)` after an operator, then `group_left (c)` or `group_right`; `bool` stays code
  private matching(): Matching | undefined {
    if (this.tok.t !== 'id' || !MATCHING_WORDS.has(this.tok.v)) return undefined
    const word = this.tok.v
    if (word !== 'on' && word !== 'ignoring') return refuse('vectorMatching', word)
    this.next()
    const match: Matching = { mode: word, labels: this.labelList() }
    if (this.tok.t === 'id' && (this.tok.v === 'group_left' || this.tok.v === 'group_right')) {
      match.group = this.next().v === 'group_left' ? 'left' : 'right'
      if (this.is('punct', '(')) match.extra = this.labelList()
    }
    if (this.tok.t === 'id' && MATCHING_WORDS.has(this.tok.v)) return refuse('vectorMatching', this.tok.v)
    return match
  }

  private labelList(): string[] {
    this.eat('punct', '(')
    const labels: string[] = []
    while (!this.is('punct', ')')) {
      labels.push(this.eat('id').v)
      if (this.is('punct', ',')) this.next()
      else if (!this.is('punct', ')')) return refuse('syntax', this.tok.v || 'end')
    }
    this.eat('punct', ')')
    return labels
  }

  private unary(): Node {
    if (this.tok.t === 'op' && (this.tok.v === '-' || this.tok.v === '+')) {
      const sign = this.next().v
      if ((this.tok as Tok).t === 'num') return { k: 'num', v: (sign === '-' ? '-' : '') + this.next().v }
      return refuse('unary', sign)
    }
    return this.primary()
  }

  private primary(): Node {
    const t = this.tok
    if (t.t === 'num') {
      this.next()
      return { k: 'num', v: t.v }
    }
    if (t.t === 'var') {
      this.next()
      return { k: 'var', v: t.v }
    }
    if (t.t === 'str') {
      this.next()
      return { k: 'str' }
    }
    if (t.t === 'punct' && t.v === '(') {
      this.next()
      const e = this.expr(0)
      this.eat('punct', ')')
      return this.suffix({ k: 'paren', e })
    }
    if (t.t === 'punct' && t.v === '{') return this.selector(undefined)
    if (t.t === 'id') {
      this.next()
      const word = t.v
      const afterWord = this.tok
      if (AGGREGATORS.has(word) && ((afterWord.t === 'punct' && afterWord.v === '(') || (afterWord.t === 'id' && (afterWord.v === 'by' || afterWord.v === 'without')))) return this.suffix(this.aggregation(word))
      if (afterWord.t === 'punct' && afterWord.v === '(') return this.suffix(this.call(word))
      return this.selector(word)
    }
    return refuse('syntax', t.v || 'end')
  }

  private suffix(n: Node): Node {
    if (this.is('punct', '[')) return refuse('subquery')
    return n
  }

  private grouping(): { without: boolean; labels: string[] } {
    const without = this.next().v === 'without'
    this.eat('punct', '(')
    const labels: string[] = []
    while (!this.is('punct', ')')) {
      if (this.tok.t === 'str') return refuse('quotedLabel')
      labels.push(this.eat('id').v)
      if (this.is('punct', ',')) this.next()
      else if (!this.is('punct', ')')) return refuse('syntax', this.tok.v)
    }
    this.eat('punct', ')')
    return { without, labels }
  }

  private aggregation(op: string): Node {
    let by: { without: boolean; labels: string[] } | undefined
    if (this.is('id', 'by') || this.is('id', 'without')) by = this.grouping()
    const args = this.args()
    if (!by && (this.is('id', 'by') || this.is('id', 'without'))) by = this.grouping()
    return { k: 'agg', op, by, args }
  }

  private call(fn: string): Node {
    return { k: 'call', fn, args: this.args() }
  }

  private args(): Node[] {
    this.eat('punct', '(')
    const out: Node[] = []
    while (!this.is('punct', ')')) {
      out.push(this.expr(0))
      if (this.is('punct', ',')) this.next()
      else if (!this.is('punct', ')')) return refuse('syntax', this.tok.v || 'end')
    }
    this.eat('punct', ')')
    return out
  }

  private selector(metric: string | undefined): Node {
    const sel: Extract<Node, { k: 'sel' }> = { k: 'sel', metric, matchers: [] }
    if (this.is('punct', '{')) {
      this.next()
      while (!this.is('punct', '}')) {
        if (this.tok.t === 'str') return refuse('quotedLabel')
        const label = this.eat('id').v
        const opTok = this.tok
        if (opTok.t !== 'op' || !['=', '!=', '=~', '!~'].includes(opTok.v)) return refuse('syntax', opTok.v)
        this.next()
        if ((this.tok as Tok).t !== 'str') return refuse('syntax', this.tok.v)
        sel.matchers.push({ label, op: opTok.v as MatchOp, value: this.next().v })
        if (this.is('punct', ',')) this.next()
        else if (!this.is('punct', '}')) return refuse('syntax', this.tok.v)
      }
      this.eat('punct', '}')
    }
    if (this.is('punct', '[')) {
      this.next()
      if (this.tok.t !== 'dur' && this.tok.t !== 'var') return refuse('syntax', this.tok.v)
      sel.range = this.next().v
      if (!this.is('punct', ']')) return refuse('subquery')
      this.next()
    }
    if (this.is('id', 'offset')) {
      this.next()
      if (this.tok.t !== 'dur' && this.tok.t !== 'var') return refuse('syntax', this.tok.v)
      sel.offset = this.next().v
    }
    if (this.is('punct', '[')) return refuse('subquery')
    return sel
  }
}

// ---- syntax tree to builder state ----

const unwrap = (n: Node): Node => (n.k === 'paren' ? unwrap(n.e) : n)
const isScalar = (n: Node) => {
  const u = unwrap(n)
  return u.k === 'num' || u.k === 'var'
}
const scalarText = (n: Node) => {
  const u = unwrap(n)
  return u.k === 'num' || u.k === 'var' ? u.v : ''
}

function paramText(n: Node): string {
  if (!isScalar(n)) return refuse('argument')
  return scalarText(n)
}

function fromSelector(sel: Extract<Node, { k: 'sel' }>): BuilderState {
  if (!sel.metric) {
    const named = sel.matchers.find((m) => m.label === '__name__')
    return refuse(named ? 'nameMatcher' : 'noMetric')
  }
  const labels: LabelFilter[] = sel.matchers.map((m) => ({ label: m.label, op: m.op, value: m.value }))
  return { metric: sel.metric, labels, ...(sel.offset ? { offset: sel.offset } : {}), operations: [] }
}

function convert(n: Node): BuilderState {
  switch (n.k) {
    case 'paren':
      return convert(n.e)
    case 'sel': {
      if (n.range) return refuse('rangeVector')
      return fromSelector(n)
    }
    case 'num':
    case 'var':
      return refuse('numberExpression')
    case 'str':
      return refuse('stringArgument')
    case 'call':
      return convertCall(n)
    case 'agg':
      return convertAggregation(n)
    case 'bin':
      return convertBinary(n)
  }
}

const withOp = (state: BuilderState, op: Operation): BuilderState => ({ ...state, operations: [...state.operations, op] })

function rangeSelector(arg: Node): Extract<Node, { k: 'sel' }> {
  const u = unwrap(arg)
  if (u.k !== 'sel' || !u.range) return refuse('argument')
  return u
}

function convertCall(n: Extract<Node, { k: 'call' }>): BuilderState {
  const spec = specOf(n.fn)
  if (!spec || spec.kind === 'aggregation' || spec.kind === 'scalar' || spec.kind === 'query') return refuse('function', n.fn)
  const a = n.args
  if (spec.kind === 'range') {
    // quantile_over_time(φ, v[r]) takes its number first, predict_linear(v[r], t) after
    const firstNumber = n.fn === 'quantile_over_time'
    const wanted = spec.params.length
    if (a.length !== wanted) return refuse('argument', n.fn)
    const sel = rangeSelector(firstNumber ? a[1] : a[0])
    const extra = wanted > 1 ? [paramText(firstNumber ? a[0] : a[1])] : []
    const state = fromSelector(sel)
    return withOp(state, { id: n.fn, params: [sel.range as string, ...extra] })
  }
  if (spec.kind === 'quantile') {
    // histogram_quantile(φ, v)
    if (a.length !== 2) return refuse('argument', n.fn)
    return withOp(convert(a[1]), { id: n.fn, params: [paramText(a[0])] })
  }
  // a function of one vector and numbers after it
  const optional = OPTIONAL_PARAMS[n.fn] ?? 0
  if (a.length < 1 + spec.params.length - optional || a.length > 1 + spec.params.length) return refuse('argument', n.fn)
  const params = a.slice(1).map(paramText)
  while (params.length < spec.params.length) params.push(spec.params[params.length].default)
  const keep = a.length - 1
  return withOp(convert(a[0]), { id: n.fn, params: keep < spec.params.length && optional ? params.slice(0, keep) : params })
}

function convertAggregation(n: Extract<Node, { k: 'agg' }>): BuilderState {
  const spec = specOf(n.op)
  if (!spec || (spec.kind !== 'aggregation' && !spec.grouped)) return refuse('function', n.op)
  const a = n.args
  const params: string[] = []
  let inner: Node
  if (spec.grouped) {
    if (a.length !== 2) return refuse('argument', n.op)
    params.push(paramText(a[0]))
    inner = a[1]
  } else {
    if (a.length !== 1) return refuse('argument', n.op)
    inner = a[0]
  }
  const op: Operation = { id: n.op, params, labels: n.by ? n.by.labels : [] }
  if (n.by?.without) op.without = true
  return withOp(convert(inner), op)
}

function convertBinary(n: Extract<Node, { k: 'bin' }>): BuilderState {
  if (isScalar(n.l) && isScalar(n.r)) return refuse('numberExpression')
  if (isScalar(n.l)) return refuse('scalarLeft')
  const left = convert(n.l)
  if (isScalar(n.r)) {
    // a number has no labels to match on
    if (n.match) return refuse('vectorMatching', n.match.mode)
    return withOp(left, { id: 'scalar', params: [n.op, scalarText(n.r)] })
  }
  return withOp(left, { id: 'query', params: [n.op], nested: convert(n.r), ...(n.match ? { matching: n.match } : {}) })
}

/** Whether the builder holds the query, and the state it holds it as, or why it cannot. */
export function analyze(text: string): Analysis {
  try {
    const state = convert(new Parser(lex(text)).parseAll())
    return { ok: true, state }
  } catch (e) {
    if (e instanceof Refuse) return { ok: false, reason: e.reason }
    throw e
  }
}

// ---- builder state to PromQL ----

const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`

export function selectorText(state: BuilderState): string {
  const filters = state.labels.filter((l) => l.label)
  return `${state.metric}${filters.length ? `{${filters.map((l) => `${l.label}${l.op}${quote(l.value)}`).join(', ')}}` : ''}`
}

interface Written {
  text: string
  // the operator the text ends with at its top level, for the parentheses the next operator needs
  last: string | null
}

const needsParens = (inner: Written, op: string) => inner.last !== null && (PREC[inner.last] < PREC[op] || (op === '^' && PREC[inner.last] === PREC[op]))

function write(state: BuilderState): Written {
  const offset = state.offset ? ` offset ${state.offset}` : ''
  // a range function puts the offset behind its range, any other first operation reads the selector with it
  const rangeFirst = !!state.operations[0] && specOf(state.operations[0].id)?.kind === 'range'
  let text = rangeFirst ? selectorText(state) : `${selectorText(state)}${offset}`
  let last: string | null = null
  state.operations.forEach((op, index) => {
    const spec = specOf(op.id)
    if (!spec) return
    const p = op.params
    switch (spec.kind) {
      case 'range': {
        // a range function reads the selector's samples; anywhere else it reads the vector as a subquery
        const range = p[0] || '$__rate_interval'
        const source = index === 0 ? `${text}[${range}]${offset}` : `${text}[${range}:]`
        text = op.id === 'quantile_over_time' ? `${op.id}(${p[1] ?? ''}, ${source})` : p.length > 1 ? `${op.id}(${source}, ${p[1]})` : `${op.id}(${source})`
        last = null
        break
      }
      case 'aggregation': {
        const group = op.labels && op.labels.length ? ` ${op.without ? 'without' : 'by'} (${op.labels.join(', ')}) ` : op.without ? ' without () ' : ''
        text = `${op.id}${group}(${text})`
        last = null
        break
      }
      case 'quantile': {
        if (op.id === 'histogram_quantile') text = `histogram_quantile(${p[0]}, ${text})`
        else {
          const group = op.labels && op.labels.length ? ` ${op.without ? 'without' : 'by'} (${op.labels.join(', ')}) ` : ''
          text = `${op.id}${group}(${p[0]}, ${text})`
        }
        last = null
        break
      }
      case 'function': {
        text = p.length ? `${op.id}(${[text, ...p].join(', ')})` : `${op.id}(${text})`
        last = null
        break
      }
      case 'scalar': {
        const o = p[0] || '*'
        const left = needsParens({ text, last }, o) ? `(${text})` : text
        text = `${left} ${o} ${p[1] ?? ''}`
        last = o
        break
      }
      case 'query': {
        const o = p[0] || '/'
        const left = needsParens({ text, last }, o) ? `(${text})` : text
        const right = op.nested ? write(op.nested) : { text: '', last: null }
        const rightText = right.last !== null && PREC[right.last] <= PREC[o] ? `(${right.text})` : right.text
        text = `${left} ${o}${op.matching ? ` ${matchingText(op.matching)}` : ''} ${rightText}`
        last = o
        break
      }
    }
  })
  return { text, last }
}

/** The PromQL a state is written as; empty while it has no metric. */
export function render(state: BuilderState): string {
  return state.metric ? write(state).text : ''
}

/** The states the builder writes as a query another operation reads with: complete ones only. */
export function isComplete(state: BuilderState): boolean {
  return !!state.metric && state.operations.every((o) => !o.nested || isComplete(o.nested))
}
