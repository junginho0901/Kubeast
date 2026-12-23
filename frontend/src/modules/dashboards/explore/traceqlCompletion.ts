// TraceQL's completion: the words of the language and the OpenTelemetry attribute names every trace store knows, found
// from the text alone (traceqlItems: a keystroke asks nothing). traceqlItemsRead adds the names and values the trace
// store holds, read through the source's kept reads (a minute) at a scope typed, a value begun or a list a person opened.

import type { EditorItem } from './queryLanguages'
import type { TraceNames } from './source'

// TraceQL documentation (https://grafana.com/docs/tempo/latest/traceql/construct-traceql-queries/, read 2026-12-13):
// the intrinsic fields with their scope, and the three the page writes without one
const INTRINSICS: Array<[string, string]> = [
  ['duration', 'span'], ['name', 'span'], ['status', 'span'],
  ['span:status', 'span'], ['span:statusMessage', 'span'], ['span:duration', 'span'], ['span:name', 'span'], ['span:kind', 'span'],
  ['span:id', 'span'], ['span:parentID', 'span'], ['span:childCount', 'span'],
  ['trace:duration', 'trace'], ['trace:rootName', 'trace'], ['trace:rootService', 'trace'], ['trace:id', 'trace'],
  ['event:name', 'event'], ['event:timeSinceStart', 'event'],
  ['link:spanID', 'link'], ['link:traceID', 'link'],
  ['instrumentation:name', 'instrumentation'], ['instrumentation:version', 'instrumentation'],
]

// OpenTelemetry semantic conventions, the attributes instrumentation libraries set most
const ATTRIBUTES = [
  'span.http.method', 'span.http.status_code', 'span.http.url', 'span.http.route', 'span.db.system', 'span.db.statement',
  'span.rpc.service', 'span.messaging.system', 'resource.service.name', 'resource.k8s.namespace.name', 'resource.k8s.pod.name',
  'resource.k8s.deployment.name', 'resource.deployment.environment',
]

const OPERATORS = ['=', '!=', '>', '>=', '<', '<=', '=~', '!~']
const STATUS_VALUES = ['error', 'ok', 'unset']
const KIND_VALUES = ['server', 'client', 'producer', 'consumer', 'internal', 'unspecified']
const DURATIONS = ['10ms', '100ms', '500ms', '1s', '5s', '30s']

const PIPES: Array<[string, string]> = [
  ['count()', 'spans in the trace'], ['avg(duration)', 'mean span duration'], ['max(duration)', 'longest span'],
  ['min(duration)', 'shortest span'], ['sum(duration)', 'total span time'], ['rate()', 'spans per second'],
  ['count_over_time()', 'spans per step'], ['quantile_over_time(duration, .9)', 'p90 span duration'], ['by(resource.service.name)', 'group by'],
]

export type TraceqlPlace =
  | { kind: 'attribute'; prefix: string; from: number }
  | { kind: 'operator'; prefix: string; from: number }
  | { kind: 'value'; prefix: string; from: number; attribute: string }
  | { kind: 'pipe'; prefix: string; from: number }

/** What is being written at `caret`: an attribute name, an operator after one, its value, or what follows a `|`. */
export function traceqlPlaceAt(text: string, caret: number): TraceqlPlace | null {
  const end = Math.max(0, Math.min(caret, text.length))
  let depth = 0
  let braceAt = -1
  let quote = ''
  let quoteAt = -1
  for (let i = 0; i < end; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === '`') { quote = c; quoteAt = i; continue }
    if (c === '{') { depth++; braceAt = i } else if (c === '}' && depth > 0) depth--
  }
  if (quote) {
    // a value begun in a quote after `attribute operator` is a place for the values; any other string is not
    const head = /([A-Za-z_.][A-Za-z0-9_.:-]*)\s*(?:=~|!~|!=|>=|<=|=|>|<)\s*$/.exec(text.slice(0, quoteAt))
    const rest = text.slice(quoteAt + 1, end)
    return depth > 0 && quote === '"' && head && /^[^"\\\n]*$/.test(rest) ? { kind: 'value', prefix: rest, from: quoteAt, attribute: head[1] } : null
  }
  if (depth === 0) {
    const m = /\|\s*([A-Za-z_.]*)$/.exec(text.slice(0, end))
    return m ? { kind: 'pipe', prefix: m[1], from: end - m[1].length } : null
  }
  // the part of the current condition: after the last `{`, `&&`, `||` or `(` in the braces
  const inside = text.slice(braceAt + 1, end)
  const cut = Math.max(inside.lastIndexOf('&&') + 2, inside.lastIndexOf('||') + 2, inside.lastIndexOf('(') + 1, 0)
  const item = inside.slice(cut)
  const name = /^\s*([A-Za-z_.][A-Za-z0-9_.:-]*)?$/.exec(item)
  if (name) {
    const prefix = name[1] ?? ''
    return { kind: 'attribute', prefix, from: end - prefix.length }
  }
  const op = /^\s*([A-Za-z_.][A-Za-z0-9_.:-]*)\s*([=!<>~]{0,2})$/.exec(item)
  if (op) return { kind: 'operator', prefix: op[2], from: end - op[2].length }
  const val = /^\s*([A-Za-z_.][A-Za-z0-9_.:-]*)\s*(?:=~|!~|!=|>=|<=|=|>|<)\s*("?)([A-Za-z0-9_.-]*)$/.exec(item)
  if (val) {
    const prefix = val[3]
    return { kind: 'value', prefix, from: end - prefix.length - val[2].length, attribute: val[1] }
  }
  return null
}

const item = (label: string, kind: EditorItem['kind'], from: number, to: number, snippet: string, i: number, detail?: string): EditorItem => ({
  label, kind, detail, filterText: label, sortText: String(i).padStart(4, '0'), from, to, snippet, next: false,
})

const escapeSnippet = (s: string) => s.replace(/[\\$}]/g, '\\$&')
const startsWith = (prefix: string) => (w: string) => w.toLowerCase().startsWith(prefix.toLowerCase())

// A bare caret asks only when `force` or a mark that opens a place was typed.
function opened(place: TraceqlPlace, text: string, caret: number, force: boolean): boolean {
  const last = text.charAt(caret - 1)
  return force || place.prefix !== '' || '{=!<>~.|(&'.includes(last) || last === ' '
}

const MOST_STORE_ITEMS = 200

/**
 * The list at a caret with the names and values the trace store holds: the text-only list (traceqlItems) first, then, at
 * an attribute name, the store's names of the scope typed (`span.`, `resource.`; both when the person opened the list)
 * and, at a value, the values of a `span.` / `resource.` attribute or `name`. Each read is kept a minute by the source.
 * Nothing is read at a bare caret a keystroke made, and a read that fails leaves the text-only list and says why.
 */
export async function traceqlItemsRead(text: string, caret: number, force: boolean, names?: TraceNames): Promise<{ items: EditorItem[]; failed?: string } | null> {
  const items = traceqlItems(text, caret, force)
  const place = traceqlPlaceAt(text, caret)
  if (!names || !place || !opened(place, text, caret, force)) return items.length > 0 ? { items } : null
  const out = [...items]
  const seen = new Set(out.map((i) => i.label))
  let failed: string | undefined
  const match = startsWith(place.prefix)
  const add = (label: string, kind: EditorItem['kind'], snippet: string, filterText = label) => {
    if (out.length >= MOST_STORE_ITEMS || seen.has(label)) return
    seen.add(label)
    out.push({ ...item(label, kind, place.from, caret, snippet, out.length), filterText })
  }
  if (place.kind === 'attribute') {
    const typed = /^(span|resource)\./.exec(place.prefix)?.[1] as 'span' | 'resource' | undefined
    const scopes: Array<'span' | 'resource'> = typed ? [typed] : force ? ['span', 'resource'] : []
    for (const scope of scopes) {
      const answer = await names.tagNames(scope)
      if (answer.failed) failed = answer.failed
      for (const n of answer.names) {
        const full = `${scope}.${n}`
        if (match(full)) add(full, 'label', `${escapeSnippet(full)}$0`)
      }
    }
  } else if (place.kind === 'value' && /^(?:(?:span|resource)\.[A-Za-z_]|name$)/.test(place.attribute)) {
    const answer = await names.tagValues(place.attribute)
    if (answer.failed) failed = answer.failed
    const quoted = text.charAt(place.from) === '"'
    for (const v of answer.names) {
      if (!match(v)) continue
      const q = `"${v.replace(/["\\]/g, '\\$&')}"`
      add(v, 'value', `${escapeSnippet(q)}$0`, quoted ? `"${v}` : v)
    }
  }
  return out.length > 0 || failed ? { items: out, failed } : null
}

/** The list at a caret; empty where nothing fits. A bare caret asks only when `force` or a mark that opens a place was typed. */
export function traceqlItems(text: string, caret: number, force: boolean): EditorItem[] {
  const place = traceqlPlaceAt(text, caret)
  if (!place) return []
  if (!opened(place, text, caret, force)) return []
  const to = caret
  const out: EditorItem[] = []
  const push = (label: string, kind: EditorItem['kind'], snippet: string, detail?: string) => out.push(item(label, kind, place.from, to, snippet, out.length, detail))
  const match = startsWith(place.prefix)
  if (place.kind === 'attribute') {
    for (const [n, scope] of INTRINSICS) if (match(n)) push(n, 'keyword', `${escapeSnippet(n)}$0`, scope)
    for (const a of ATTRIBUTES) if (match(a)) push(a, 'label', `${escapeSnippet(a)}$0`)
    for (const s of ['span.', 'resource.', 'event.', 'link.', 'instrumentation.']) if (match(s)) push(s, 'label', `${s}$0`, 'attribute scope')
  } else if (place.kind === 'operator') {
    for (const o of OPERATORS) if (o.startsWith(place.prefix)) push(o, 'keyword', `${escapeSnippet(o)} $0`)
  } else if (place.kind === 'value') {
    const a = place.attribute
    const words = /^(span:)?status$/.test(a) ? STATUS_VALUES : a === 'span:kind' ? KIND_VALUES : /duration$/i.test(a) ? DURATIONS : []
    for (const w of words) if (match(w)) push(w, 'value', `${escapeSnippet(w)}$0`)
  } else {
    for (const [p, detail] of PIPES) if (match(p)) push(p, 'function', escapeSnippet(p).replace('()', '($0)'), detail)
  }
  return out
}
