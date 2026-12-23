// A dashboard's variables written into its queries, titles and links the way Grafana 13.3.0 does: scenes 9.0.0's
// sceneInterpolator with the formats of formatRegistry, and for a Prometheus query the data source's
// applyTemplateVariables and interpolateQueryExpr. A port of dashboards-service's internal/variables, held to the
// same answers Grafana's own code gave (variables.test.ts reads that package's testdata).
//
// A reference is left as it is, and listed, where Grafana needs what this file does not have: a field path
// (${var.key}), a date pattern other than ms, seconds or iso, the queryparam format, the screen's built-in variables
// other than __dashboard and __user (which the view fills) and an unknown variable. __url_time_range and
// __all_variables are written only into a title and a link's address (interpolate, interpolateAddress); a query,
// a text panel and a query variable leave them, as dashboards-service's internal/variables does.
//
// What the screens send and show goes further than Grafana in two places: a query takes a textbox's value as text of
// the string it stands in (interpolatePromQL, interpolateLogQL), and outside every string only when it is a number, a
// duration or a name, else the query is not sent; and a text panel takes every value as words (interpolateText);
// interpolate and interpolatePrometheus stay Grafana's answers.

/** The value of the All option. */
export const ALL = '$__all'

// The kinds whose value the address gives unchecked (variableState: a textbox takes any var-<name>).
const FREE_TEXT = new Set(['textbox', 'adhoc'])

// A value held out of a text until the text around it is read: OPEN, its index, CLOSE (U+E000 and U+E001, characters
// PromQL, LogQL and Markdown give no meaning). A link address holds them percent-encoded (Markdown writes it so).
const OPEN = String.fromCharCode(0xe000)
const CLOSE = String.fromCharCode(0xe001)
const HELD = new RegExp(`(?:${OPEN}|%EE%80%80)(\\d+)(?:${CLOSE}|%EE%80%81)`, 'gi')
const HOLDER_AT = new RegExp(`^${OPEN}(\\d+)${CLOSE}`)
const HOLDER_CHARS = new RegExp(`[${OPEN}${CLOSE}]`, 'g')
const holder = (i: number) => `${OPEN}${i}${CLOSE}`

interface Held {
  // what Grafana writes for the reference: its format's text, or the data source's for none
  grafana: string
  // the value as the reference asks for it: the value itself for no format, else the format's text
  text: string
  // no format: in a regex string the value is regex-escaped too
  plain: boolean
  // the free-text variable it is the value of (a query's holding)
  name?: string
  // a variable of several values (LogsQL's holding): they stand only in a regex string, joined with |
  items?: string[]
  // several items are written (a|b) in a regex
  grouped?: boolean
  // a value of any other kind: written as it is, and only checked where it stands in a by/without/on/ignoring list
  raw?: boolean
  // the format itself percent-encodes the value (percentencode, customqueryparam): an address does not encode it again
  encoded?: boolean
  // a raw value of a query variable: a data source's answer, so outside a string and a label list it must be BARE_VALUE
  fromData?: boolean
  // a raw value a repeat or a pin set alone: regex-escaped in a regex string, written as it is elsewhere
  one?: boolean
}

// What an interpolation holds apart: the free-text values (a query's), or every value (a text panel's).
// each: every variable's value is held, not only a textbox's (LogsQL's).
// group: several free values are written (a|b) in a regex, as that language writes the values of a variable that takes
// no typed values (PromQL and LogsQL group them, LogQL joins them bare), so a variable's query does not change with it.
interface Holding {
  values: Held[]
  all: boolean
  each?: boolean
  group?: boolean
}

export interface ScopeVariable {
  name: string
  // 'constant' and 'textbox' hold one plain value; a constant's own references are written in
  kind: string
  multi?: boolean
  includeAll?: boolean
  // the custom all value, written raw (its own references written in)
  allValue?: string
  // the chosen values: one unless multi; [ALL] for All
  value: string[]
  text: string[]
  // the option values, which All stands for without a custom all value
  options: string[]
  // a query variable whose options could not be read and that holds no value: a query naming it is not sent
  unread?: boolean
  // a variable marked "must choose" (ext.required) that holds no value: a query naming it is not sent until one is chosen
  unchosen?: boolean
  // the viewer may type a value (allowCustom): its values are free text, held and written as text of the string they stand in
  free?: boolean
  // set to one value by a repeated panel or a pinned value (oneValue)
  one?: boolean
  // what an address holds for the variable where it is not `value`: a filter variable's own filters, without the dashboard's base ones (the receiving dashboard adds those itself)
  addressValue?: string[]
}

/** The first variable without a value (its options could not be read) that a query's text names, as $name, ${name} or [[name]]. */
export function unreadVariable(expr: string, scope: Pick<Scope, 'variables'>): string | undefined {
  return namedVariable(expr, scope, 'unread')
}

/** The first required variable with no value chosen that a query's text names. */
export function unchosenVariable(expr: string, scope: Pick<Scope, 'variables'>): string | undefined {
  return namedVariable(expr, scope, 'unchosen')
}

function namedVariable(expr: string, scope: Pick<Scope, 'variables'>, flag: 'unread' | 'unchosen'): string | undefined {
  for (const v of scope.variables) {
    if (!v[flag]) continue
    const name = v.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`\\$\\{?${name}(?![A-Za-z0-9_])|\\[\\[${name}(?![A-Za-z0-9_])`).test(expr)) return v.name
  }
  return undefined
}

export interface Scope {
  variables: ScopeVariable[]
  fromMs: number
  toMs: number
  // $__interval: the screen's interval (screenInterval)
  interval: string
  intervalMs: number
  // values the screen knows: __dashboard, __user
  builtIns?: Record<string, string>
  // the range as the dashboard sets it, given only while it is relative (now-6h to now): __url_time_range writes it as it is
  range?: { from: string; to: string }
}

// Grafana's variable syntax (scenes VARIABLE_REGEX): $var, [[var]], [[var:format]], ${var}, ${var:format}, ${var<field path>}.
// A dotted part of the path is taken whole (the lookahead) and a format or a [part] holds at most 256 characters
// and a path 32 parts, so references left open are given up in time linear in the text.
export const REFERENCE = /\$(\w+)|\[\[(\w+?)(?::(\w+))?\]\]|\$\{(\w+)((?:\.[^:^{}[\]]+(?![^:^{}[\]])|\["[^"]*"\]|\['[^']*'\]|\[[^\]"']{0,256}\]){0,32})(?::([^}]{1,256}))?\}/g

interface Value {
  list: boolean
  items: string[]
  custom?: string
}

const one = (s: string): Value => ({ list: false, items: [s] })
const str = (v: Value) => v.items.join(',')

type Formatter = (v: Value, multi: boolean, includeAll: boolean) => string

const MAX_DEPTH = 8

class Interp {
  left: string[] = []
  private vars = new Map<string, ScopeVariable>()
  // the reference being written was left
  private leftNow = false
  // links: the names only a title and a link's address write (__url_time_range, __all_variables); a query leaves them
  constructor(private scope: Scope, private scoped: Record<string, string>, private def?: Formatter, private holding?: Holding, private links = false) {
    for (const v of scope.variables) this.vars.set(v.name, v)
  }

  run(target: string, depth: number): string {
    return target.replace(REFERENCE, (match, v1?: string, v2?: string, f2?: string, v4?: string, path?: string, f4?: string) => {
      this.leftNow = false
      const out = this.reference(match, (v1 ?? '') + (v2 ?? '') + (v4 ?? ''), (f2 ?? '') + (f4 ?? ''), path ?? '', depth)
      return this.holding?.all && !this.leftNow ? this.hold({ grafana: out, text: out, plain: false }) : out
    })
  }

  private hold(h: Held): string {
    const values = (this.holding as Holding).values
    values.push(h)
    return holder(values.length - 1)
  }

  private leave(match: string): string {
    this.leftNow = true
    this.left.push(match)
    return match
  }

  // a constant's or a custom all value's own references: a free-text value among them is held too (a text panel holds
  // the whole written value instead)
  private sub(target: string, depth: number): string {
    const sub = new Interp(this.scope, this.scoped, undefined, this.holding && !this.holding.all ? this.holding : undefined, this.links)
    const out = sub.run(target, depth)
    this.left.push(...sub.left)
    return out
  }

  private reference(match: string, name: string, format: string, fieldPath: string, depth: number): string {
    if (fieldPath !== '' || depth > MAX_DEPTH) return this.leave(match)
    let v: Value
    let multi = false
    let includeAll = false
    let texts: (() => string) | undefined
    let free = false
    const variable = this.vars.get(name)
    if (Object.prototype.hasOwnProperty.call(this.scoped, name)) v = one(this.scoped[name])
    else if (variable) {
      multi = !!variable.multi
      includeAll = !!variable.includeAll
      free = FREE_TEXT.has(variable.kind) || !!variable.free
      ;[v, texts] = this.valueOf(variable, depth)
      // a Group by variable writes a label list: csv unless the reference asks for another format
      if (variable.kind === 'groupby' && format === '') format = 'csv'
    } else if (name === '__from' || name === '__to') {
      if (format === 'text') return this.leave(match)
      v = one(String(name === '__from' ? this.scope.fromMs : this.scope.toMs))
    } else if (this.links && format === '' && (name === '__url_time_range' || name === '__all_variables')) {
      return name === '__url_time_range' ? timeRangeQuery(this.scope) : allVariablesQuery(this.scope.variables)
    } else return this.leave(match)
    if (v.custom !== undefined) {
      let raw = v.custom
      if (format === 'text') raw = 'All'
      else if (format === 'percentencode') raw = encodeComponent(raw)
      else if (format === 'queryparam') return this.leave(match)
      return this.sub(raw, depth + 1)
    }
    if (this.holding?.each && format === '') {
      const items = v.list && v.items.length !== 1 ? v.items : undefined
      const text = items ? items.join(',') : str(v)
      return this.hold({ grafana: text, text, plain: true, name, items, grouped: true })
    }
    const out = format === '' && this.def ? this.def(v, multi, includeAll) : formatValue(v, format, name, texts)
    if (out === undefined) return this.leave(match)
    if (free && this.holding && !this.holding.all) {
      // a variable of several values that takes the viewer's own values holds each one, joined with | in a regex string
      const items = v.list && v.items.length !== 1 ? v.items : undefined
      return this.hold({ grafana: out, text: format === '' ? (items ? items.join(',') : str(v)) : out, plain: format === '', name, items, grouped: !!this.holding.group, encoded: /^(?:percentencode|customqueryparam)(?::|$)/.test(format) })
    }
    if (this.holding && !this.holding.all && !this.holding.each) {
      const alone = !!variable?.one && format === ''
      return this.hold({ grafana: out, text: alone ? str(v) : out, plain: false, name, raw: true, one: alone, fromData: variable?.kind === 'query' })
    }
    return out
  }

  private valueOf(vr: ScopeVariable, depth: number): [Value, (() => string) | undefined] {
    if (vr.kind === 'constant' || vr.kind === 'textbox' || vr.kind === 'date') {
      let s = vr.value[0] ?? ''
      if (vr.kind === 'constant') s = this.sub(s, depth + 1)
      return [one(s), undefined]
    }
    const all = vr.value[0] === ALL
    const texts = () => (all ? 'All' : vr.multi ? vr.text.join(' + ') : vr.text[0] ?? '')
    if (all) {
      if (vr.allValue) return [{ list: false, items: [], custom: vr.allValue }, texts]
      return [{ list: true, items: [...vr.options] }, texts]
    }
    if (vr.multi) return [{ list: true, items: [...vr.value] }, texts]
    return [one(vr.value[0] ?? ''), texts]
  }
}

/** The variables written in with Grafana's default format (glob): a title, a link, a query of a store that takes them so. */
export function interpolate(target: string, scope: Scope, links = false): { text: string; left: string[] } {
  const scoped = { __interval: scope.interval, __interval_ms: String(scope.intervalMs), ...(scope.builtIns ?? {}) }
  const interp = new Interp(scope, scoped, undefined, undefined, links)
  const text = interp.run(target, 0)
  return { text, left: interp.left }
}

/**
 * A Prometheus query as the data source sends it: a variable without a format escaped for a quoted string (one
 * value) or for a regex and joined as (a|b) (several, or All), the whole done twice; $__interval and $__interval_ms
 * stay for the data source (promInterpolate).
 */
export function interpolatePrometheus(expr: string, scope: Scope): { text: string; left: string[] } {
  return prometheus(expr, scope)
}

/**
 * A query as the screens send it, or `refused`, the textbox whose value stands outside a quoted string and is neither
 * a number, a duration nor a name (BARE_VALUE): then the query is not sent.
 */
export interface QueryText {
  text: string
  left: string[]
  refused?: string
}

/**
 * A PromQL query as the screens send it: interpolatePrometheus, but a textbox's value is held through both passes and
 * written as text of the string it stands in (placeValues), so a value from the address adds no matcher, operator or
 * expression.
 */
export function interpolatePromQL(expr: string, scope: Scope): QueryText {
  const holding: Holding = { values: [], all: false, group: true }
  const { text, left } = prometheus(expr, scope, holding)
  return { ...placeValues(text, holding.values), left }
}

function prometheus(expr: string, scope: Scope, holding?: Holding): { text: string; left: string[] } {
  const scoped = { __interval: '$__interval', __interval_ms: '$__interval_ms', ...(scope.builtIns ?? {}) }
  const interp = new Interp(scope, scoped, prometheusFormat, holding)
  const once = interp.run(expr, 0)
  interp.left = []
  const text = interp.run(once, 0)
  return { text, left: interp.left }
}

/**
 * A LogQL query as the screens send it: as Grafana's Loki data source writes it (interpolateQueryExpr, lokiFormat),
 * once, with the screen's $__interval, and a textbox's value written as text of the string it stands in (placeValues).
 */
export function interpolateLogQL(expr: string, scope: Scope): QueryText {
  const holding: Holding = { values: [], all: false }
  const scoped = { __interval: scope.interval, __interval_ms: String(scope.intervalMs), ...(scope.builtIns ?? {}) }
  const interp = new Interp(scope, scoped, lokiFormat, holding)
  const text = interp.run(expr, 0)
  return { ...placeValues(text, holding.values), left: interp.left }
}

// A string opened after =~, !~ or :~ (a regex match) or a bare ~ holds a regex in LogsQL.
const LOGSQL_REGEX_BEFORE = /~\s*$/

/**
 * A LogsQL query as the screens send it: every variable's value is written as text of the string it stands in (the
 * escapes of that string's quote, a regex string's value regex-escaped first), the values of a variable of several
 * only in a regex string, joined with |. Outside every string a value stands only as a number, a duration or a name,
 * and a variable of several does not stand there at all; else `refused` names it and the query is not sent. No Loki
 * escape (lokiRegularEscape) is written: VictoriaLogs reads "…" with Go's quoted-string rules, where \' is not valid.
 */
export function interpolateLogsQL(expr: string, scope: Scope): QueryText {
  const holding: Holding = { values: [], all: false, each: true }
  const scoped = { __interval: scope.interval, __interval_ms: String(scope.intervalMs), ...(scope.builtIns ?? {}) }
  const interp = new Interp(scope, scoped, undefined, holding)
  const text = interp.run(expr, 0)
  return { ...placeValues(text, holding.values, LOGSQL_REGEX_BEFORE), left: interp.left }
}

/** A text with each written value held apart (U+E000 index U+E001 in text, the values beside it). */
export interface HeldText {
  text: string
  values: string[]
}

/**
 * A text panel's content with the variables written in (Grafana's default format), each value held apart, so that the
 * panel reads the Markdown first and puts the values in as words after (TextPanel): no value adds Markdown, HTML or a
 * link of its own. A holder character the content holds itself is dropped.
 */
export function interpolateText(target: string, scope: Scope): HeldText {
  const holding: Holding = { values: [], all: true }
  const scoped = { __interval: scope.interval, __interval_ms: String(scope.intervalMs), ...(scope.builtIns ?? {}) }
  const text = new Interp(scope, scoped, undefined, holding).run(target.replace(HOLDER_CHARS, ''), 0)
  return { text, values: holding.values.map((h) => h.text) }
}

/**
 * A link's address with the variables written in: a free-text value (a textbox's, or a variable that takes the viewer's
 * own values) is percent-encoded as one part of the address, so it cannot add a host, a path, a query parameter or a
 * fragment; every other variable is written as interpolate writes it.
 */
export function interpolateAddress(target: string, scope: Scope): string {
  const holding: Holding = { values: [], all: false }
  const scoped = { __interval: scope.interval, __interval_ms: String(scope.intervalMs), ...(scope.builtIns ?? {}) }
  const text = new Interp(scope, scoped, undefined, holding, true).run(target.replace(HOLDER_CHARS, ''), 0)
  return text.replace(HELD, (_, i: string) => {
    const h = holding.values[Number(i)]
    return h ? (h.raw || h.encoded ? h.grafana : encodeURIComponent(h.text)) : ''
  })
}

/** A held text's values put back, each as `as` writes it (as it is by default). */
export function putValues(text: string, values: string[], as: (value: string) => string = (v) => v): string {
  return text.replace(HELD, (_, i: string) => as(values[Number(i)] ?? ''))
}

const WHOLE_HELD = new RegExp(`^${HELD.source}$`, 'i')

/** The value a held text is made of when the text is nothing but one held value (a link address that is one variable), else undefined. */
export function wholeValue(text: string, values: string[]): string | undefined {
  const m = WHOLE_HELD.exec(text)
  return m ? values[Number(m[1])] : undefined
}

// ---- a held value in a query ----

// A string opened after =~, !~ (a label matcher, LogQL's line filter), |~ (LogQL's line filter) or LogQL's regexp
// parser holds a regex.
const REGEX_BEFORE = /(?:[=!|]~|\bregexp)\s*$/

// What a value may be where it stands outside every string and comment of a query: a number (0x and hex digits too), a
// duration as PromQL and LogQL write it (one or more digits and a unit of ms, s, m, h, d, w, y: 5m, 1h30m), or a name
// that starts with a letter or _ ([a-zA-Z_][a-zA-Z0-9_:]*, a recording rule's job:rate5m), so :5m after a range's
// duration ([1h$step]) cannot make it a subquery.
const BARE_VALUE = /^(?:-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|0x[0-9a-fA-F]+|(?:\d+(?:ms|[smhdwy]))+|[a-zA-Z_][a-zA-Z0-9_:]*)$/

/**
 * The query with each held value written for where it stands, read as PromQL and LogQL read a query (strings in ", '
 * or ` with no escape in the last, # to the end of the line a comment): in a quoted string as text of it (\, the quote
 * and control characters escaped, as \n or \uXXXX; with no format, in a regex string regex-escaped first), in a raw
 * string without its backticks (a regex one writes \x60 for each), in a comment on one line, anywhere else as Grafana
 * writes it when that is a number, a duration or a name (BARE_VALUE); for any other value there, `refused` names the
 * first such variable, and the query is not to be sent.
 */
function placeValues(text: string, held: Held[], regexBefore: RegExp = REGEX_BEFORE): { text: string; refused?: string } {
  if (held.length === 0) return { text }
  let out = ''
  let quote = ''
  let regex = false
  let comment = false
  // between the ( of a by, without, on, ignoring, group_left or group_right and its ), counted by the scan, not by a window
  let inList = false
  let refused: string | undefined
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const m = c === OPEN ? HOLDER_AT.exec(text.slice(i, i + 24)) : null
    if (m) {
      const h = held[Number(m[1])]
      // nothing chosen in a by, without, on, ignoring, group_left or group_right list: the list is written without it and without the comma that joined it to the next name
      // (or, last in the list, to the one before), so `by ($g)` is `by ()` and `by (job, $g, pod)` is `by (job, pod)`; the check of a value that is written is not loosened
      // (a variable of several with none chosen writes `()`, which no list takes: it is the same nothing)
      if (inList && !quote && !comment && h && /^(?:\(\))?$/.test(h.grafana.trim())) {
        const next = /^\s*,\s*/.exec(text.slice(i + m[0].length))
        if (next) i += next[0].length
        else out = out.replace(/,\s*$/, '')
        i += m[0].length - 1
        continue
      }
      // a backslash the author left alone in front of a value (\$pod) is a backslash of the text, not an escape of the value's first character
      if (quote && quote !== '`' && !comment && /(?:^|[^\\])(?:\\\\)*\\$/.test(out)) out += '\\'
      if (h?.raw) {
        if (!quote && !comment) {
          if (inList ? !LABEL_LIST.test(h.grafana) : h.fromData && !BARE_VALUE.test(h.grafana)) refused ??= h.name ?? ''
        }
      } else if (h && !quote && !comment && !BARE_VALUE.test(h.grafana)) refused ??= h.name ?? ''
      else if (h?.items && quote && !regex) refused ??= h.name ?? ''
      out += placed(h, quote, regex, comment)
      i += m[0].length - 1
      continue
    }
    if (!comment && !quote) {
      if (c === '(' && LABEL_LIST_KEYWORD.test(out)) inList = true
      else if (c === ')') inList = false
    }
    out += c
    if (comment) {
      if (c === '\n') comment = false
    } else if (quote) {
      if (c === '\\' && quote !== '`' && i + 1 < text.length && text[i + 1] !== OPEN) out += text[++i]
      else if (c === quote) quote = ''
    } else if (c === '#') {
      comment = true
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c
      regex = regexBefore.test(out.slice(Math.max(0, out.length - 33), -1))
    }
  }
  return refused === undefined ? { text: out } : { text: out, refused }
}

const STRING_ESCAPES: Record<string, string> = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' }

// Inside a by, without, on, ignoring, group_left or group_right list a value must be label names and commas.
const LABEL_LIST_KEYWORD = /\b(?:by|without|on|ignoring|group_left|group_right)\s*$/
const LABEL_LIST = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}(?:\s*,\s*[a-zA-Z_][a-zA-Z0-9_]{0,127})*$/

function placed(h: Held | undefined, quote: string, regex: boolean, comment: boolean): string {
  if (!h) return ''
  if (h.raw && !(h.one && quote && regex && !comment)) return comment ? h.grafana.replace(/[\r\n]+/g, ' ') : h.grafana
  if (comment) return h.grafana.replace(/[\r\n]+/g, ' ')
  if (!quote) return h.grafana
  const quoteMeta = (v: string) => v.replace(/[\\.+*?()|[\]{}^$]/g, '\\$&')
  // several values are grouped, as the variables that are not free are, so a suffix such as -.* reaches each of them
  const s = regex && (h.plain || h.one) ? (h.items ? (h.grouped && h.items.length > 1 ? `(${h.items.map(quoteMeta).join('|')})` : h.items.map(quoteMeta).join('|')) : quoteMeta(h.text)) : h.text
  if (quote === '`') return regex ? s.replaceAll('`', '\\x60') : s.replaceAll('`', '')
  return s.replace(/[\\"'\p{Cc}]/gu, (c) => {
    if (c === '"' || c === "'") return c === quote ? `\\${c}` : c
    return STRING_ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  })
}

// ---- the formats (scenes formatRegistry) ----

function each(items: string[], sep: string, f: (x: string) => string): string {
  return items.map(f).join(sep)
}

function formatValue(v: Value, rawFormat: string, name: string, texts?: () => string): string | undefined {
  let format = rawFormat
  let args: string[] = []
  const parts = rawFormat.split(':')
  if (parts.length > 1) [format, ...args] = parts
  const { items, list } = v
  const s = str(v)
  switch (format) {
    case 'lucene':
      if (!list) return luceneEscape(s)
      if (items.length === 0) return '__empty__'
      return `(${each(items, ' OR ', (x) => `"${luceneEscape(x)}"`)})`
    case 'raw':
      return s
    case 'regex':
      if (!list) return escapeRegex(s)
      if (items.length === 1) return escapeRegex(items[0])
      return `(${each(items, '|', escapeRegex)})`
    case 'pipe':
      return list ? items.join('|') : s
    case 'distributed':
      if (!list) return s
      return items.map((x, i) => (i > 0 ? `${name}=${x}` : x)).join(',')
    case 'csv':
      return s
    case 'html':
      return escapeHtml(list ? items.join(', ') : s)
    case 'json':
      return list ? `[${each(items, ',', (x) => JSON.stringify(x))}]` : s
    case 'percentencode':
      return list ? encodeComponent(`{${s}}`) : encodeComponent(s)
    case 'singlequote':
      return list ? each(items, ',', (x) => `'${x.replaceAll("'", "\\'")}'`) : `'${s.replaceAll("'", "\\'")}'`
    case 'doublequote':
      return list ? each(items, ',', (x) => `"${x.replaceAll('"', '\\"')}"`) : `"${s.replaceAll('"', '\\"')}"`
    case 'sqlstring': {
      const quote = (x: string) => `'${x.replace(/['"]/g, (c) => (c === "'" ? "''" : '\\"'))}'`
      return list ? each(items, ',', quote) : quote(s)
    }
    case 'join':
      return list ? items.join(args.length > 0 ? args[0] : ',') : s
    case 'date':
      return date(v, args)
    case 'text':
      return texts ? texts() : s
    case 'customqueryparam': {
      const n = args[0] || name
      const prefix = args[1] ?? ''
      const param = (x: string) => `${encodeComponent(n)}=${encodeComponent(prefix)}${encodeComponent(x)}`
      return list ? each(items, '&', param) : param(s)
    }
    case 'uriencode':
      return list ? encodeUri(`{${s}}`) : encodeUri(s)
    case 'queryparam':
      return undefined
    default:
      return list && items.length > 1 ? `{${s}}` : s
  }
}

// The date format: the value as milliseconds written as ms, seconds or (the default) an ISO time in UTC; anything
// that is no number writes NaN.
function date(v: Value, args: string[]): string | undefined {
  if (v.list) return 'NaN'
  const m = /^[ \t\n\r\v\f]*([+-]?\d+)/.exec(str(v))
  if (!m) return 'NaN'
  const n = parseInt(m[1], 10)
  const pattern = args[0] ?? 'iso'
  if (pattern === 'ms') return str(v)
  if (pattern === 'seconds') return String(Math.round(n / 1000))
  if (pattern === 'iso' && args.length <= 1) return new Date(n).toISOString()
  return undefined
}

/** @grafana/data escapeRegex. */
export function escapeRegex(s: string): string {
  return s.replace(/[\\^$*+?.()|[\]{}/]/g, '\\$&')
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c] as string)
}

function luceneEscape(s: string): string {
  if (!Number.isNaN(+s)) return s
  return s.replace(/[!*+\-=<>&|()[\]{}^~?:\\/"\s]/g, '\\$&')
}

// encodeURIComponentStrict and encodeURIStrict: RFC 3986, every byte but the kept ones written as %XX.
function percent(s: string, keep: string): string {
  let out = ''
  for (const byte of new TextEncoder().encode(s)) {
    const c = String.fromCharCode(byte)
    if (byte < 0x80 && (/[A-Za-z0-9]/.test(c) || keep.includes(c))) out += c
    else out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}
const encodeComponent = (s: string) => percent(s, '-_.~')

/** `${__url_time_range}`: the dashboard's range as it is set while it is relative (from=now-6h&to=now), else absolute milliseconds. */
function timeRangeQuery(scope: Scope): string {
  const r = scope.range
  if (r && /^now(?:[-+/][\w/]*)?$/.test(r.from) && /^now(?:[-+/][\w/]*)?$/.test(r.to)) return `from=${encodeComponent(r.from)}&to=${encodeComponent(r.to)}`
  return `from=${scope.fromMs}&to=${scope.toMs}`
}

/** `${__all_variables}`: each variable's chosen values as var-<name>=<value>, one pair per value (a filter variable's as key|op|value), every part percent-encoded; a constant and a variable with no value are left out. */
function allVariablesQuery(variables: ScopeVariable[]): string {
  const pairs: string[] = []
  for (const v of variables) {
    if (v.kind === 'constant') continue
    for (const value of v.addressValue ?? v.value) pairs.push(`var-${encodeComponent(v.name)}=${encodeComponent(value)}`)
  }
  return pairs.join('&')
}
const encodeUri = (s: string) => percent(s, '-_.~;/?:@&=+$,#')

// The Prometheus data source's interpolateQueryExpr (Grafana 13.3.0's default, prometheusSpecialCharsInLabelValues off).
function prometheusFormat(v: Value, multi: boolean, includeAll: boolean): string {
  if (!multi && !includeAll) return str(v).replace(/[\\']/g, (c) => (c === '\\' ? '\\\\' : "\\\\'"))
  if (!v.list) return promRegexEscape(str(v))
  if (v.items.length === 1) return promRegexEscape(v.items[0])
  return `(${each(v.items, '|', promRegexEscape)})`
}

function promRegexEscape(s: string): string {
  return s.replace(/[\\$^*{}[\]+?.()|]/g, (c) => (c === '\\' ? '\\\\\\\\' : `\\\\${c}`))
}

// The Loki data source's interpolateQueryExpr (Grafana 13.3.0): one value of a variable neither multi nor includeAll
// with its ' escaped (lokiRegularEscape), else each value escaped for a regex in a quoted string and joined with |, with
// no brackets (lokiSpecialRegexEscape): All without a custom all value is every option so.
function lokiFormat(v: Value, multi: boolean, includeAll: boolean): string {
  if (!multi && !includeAll) return lokiRegularEscape(str(v))
  if (!v.list) return lokiRegexEscape(str(v))
  return each(v.items, '|', lokiRegexEscape)
}

const lokiRegularEscape = (s: string) => s.replaceAll("'", "\\\\'")

const lokiRegexEscape = (s: string) => lokiRegularEscape(promRegexEscape(s))

/** The names, of those given, that one panel's text names ($name, ${name}, [[name]]): what its header counts as filters it takes. */
export function variablesNamedBy(panel: unknown, names: string[]): string[] {
  const text = JSON.stringify(panel) ?? ''
  return names.filter((name) => new RegExp(`(?:\\$|\\$\\{|\\[\\[)${name.replace(/[^A-Za-z0-9_]/g, '')}(?![A-Za-z0-9_])`).test(text))
}

/** The panels that name each variable ($name, ${name}, [[name]]), found on the panels' text, each by its title (else its name): the list the bar shows beside the variable. */
export function variableUsage(panels: Record<string, unknown>, names: string[]): Record<string, string[]> {
  const rows = Object.entries(panels).map(([key, p]) => ({ text: JSON.stringify(p) ?? '', title: String((p as { title?: unknown } | null)?.title || key) }))
  const out: Record<string, string[]> = {}
  for (const name of names) {
    // $pod must not count $pods: the name ends where a word character does not follow
    const re = new RegExp(`(?:\\$|\\$\\{|\\[\\[)${name.replace(/[^A-Za-z0-9_]/g, '')}(?![A-Za-z0-9_])`)
    out[name] = rows.filter((r) => re.test(r.text)).map((r) => r.title)
  }
  return out
}
