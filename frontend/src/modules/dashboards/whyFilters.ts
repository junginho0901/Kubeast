// Whether the viewer's ad hoc filters are why a panel is empty, read from the label values of the metric the panel's first query selects
// (the filters left out of it). The reads are made only when the person presses "Why is it empty?", one label key at a time, at most
// ADHOC_MAX of them and one more for the metric itself; the answer is one of fixed sentences, no model.

import { ADHOC_MAX, injectPromQL, matchers, sendable, valuesOf, type AdhocFilter } from './adhoc'

/**
 * How far back the label reads look: the label store counts back from now, so a range that ended in the past (last week) is covered
 * from its start to now, never by its length alone (which would read this hour's labels and say what they hold of last week).
 */
export function whySince(fromMs: number, toMs: number, nowMs: number): string {
  const back = Math.max(toMs - fromMs, nowMs - fromMs)
  // whole minutes: the read's key moves once a minute at most, not with each render
  return `${Math.max(1, Math.ceil(back / 60_000)) * 60}s`
}

/** At most this many of a label's values are written in an answer. */
export const WHY_VALUES_SHOWN = 5

export type FilterWhy =
  // the metric has no such label, so the filter on it keeps nothing
  | { kind: 'labelMissing'; key: string }
  // the label is there but no value is the filter's
  | { kind: 'noMatch'; key: string; filter: AdhocFilter; values: string[] }
  // each filter keeps something alone, none keeps something together
  | { kind: 'together' }
  // the filters are not the reason (or cannot be judged): the scrape targets are looked at
  | { kind: 'none' }

export interface LabelRead {
  available: boolean
  values?: string[]
  truncated?: boolean
}

/** One read of the label values of a selector (label `__name__` for the metric names it matches). */
export type ReadLabel = (label: string, selector: string) => Promise<LabelRead>

const NAME_CHAR = /[a-zA-Z0-9_:]/

function stringEnd(s: string, i: number): number {
  const q = s[i]
  let j = i + 1
  while (j < s.length) {
    if (s[j] === '\\' && q !== '`') j += 2
    else if (s[j] === q) return j + 1
    else j += 1
  }
  return s.length
}

function braceEnd(s: string, i: number): number {
  let j = i + 1
  while (j < s.length) {
    const c = s[j]
    if (c === '"' || c === "'" || c === '`') j = stringEnd(s, j)
    else if (c === '}') return j
    else j += 1
  }
  return -1
}

/**
 * The first vector selector of a query the filters were written into, as it was before they were: the name and its own matchers.
 * Null where the filters stand in no selector (a query of numbers, a filter that was not sent).
 */
export function firstSelector(injected: string, filters: AdhocFilter[]): string | null {
  const add = matchers(filters)
  if (!add) return null
  let i = 0
  while (i < injected.length) {
    const c = injected[i]
    if (c === '"' || c === "'" || c === '`') { i = stringEnd(injected, i); continue }
    if (c === '[') { const e = injected.indexOf(']', i); i = e < 0 ? injected.length : e + 1; continue }
    if (c !== '{') { i += 1; continue }
    const end = braceEnd(injected, i)
    if (end < 0) return null
    const block = injected.slice(i, end + 1)
    if (block.endsWith(`${add}}`)) {
      let from = i
      while (from > 0 && NAME_CHAR.test(injected[from - 1])) from -= 1
      const inner = block.slice(1, block.length - add.length - 1).replace(/,\s*$/, '').trim()
      const name = injected.slice(from, i)
      const own = inner === '' ? '' : `{${inner}}`
      return name + own === '' ? null : name + own
    }
    i = end + 1
  }
  return null
}

// punctuation JavaScript's u mode lets a backslash stand before; before any other, RE2 reads the mark itself and u mode refuses
const JS_SYNTAX = /[\^$\\.*+?()[\]{}|/]/

function reOf(source: string): RegExp | null {
  const plain = source.replace(/\\([\s\S])/g, (all, c: string) => (c.charCodeAt(0) < 128 && !/[A-Za-z0-9]/.test(c) && !JS_SYNTAX.test(c) ? `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}` : all))
  try { return new RegExp(`^(?:${plain})$`, 'u') } catch { return null }
}

// `[[:alpha:]]`, and a `]` first in a class (`[]a]`, `[^][]`), which JavaScript reads as an empty class
const OTHER_CLASS = /\[\[:|\[\^?\]/

/** Whether this browser reads the filter as the store does: (?i) it cannot read, and some classes it reads another way. */
export const judged = (f: AdhocFilter): boolean => !/^(=~|!~)$/.test(f.operator) || (!OTHER_CLASS.test(f.value.replace(/\\[\s\S]/g, '_')) && reOf(f.value) !== null)

/** Whether a filter keeps a series whose label has this value (a label a series lacks reads as the empty text, as the store reads it). A regex this browser does not read as the store does (judged) keeps it. */
export function keeps(f: AdhocFilter, value: string): boolean {
  switch (f.operator) {
    case '=': return value === f.value
    case '!=': return value !== f.value
    case '=~': return !judged(f) || (reOf(f.value) as RegExp).test(value)
    case '!~': return !judged(f) || !(reOf(f.value) as RegExp).test(value)
    case '=|': return valuesOf(f).includes(value)
    case '!=|': return !valuesOf(f).includes(value)
    default: return true
  }
}

/**
 * Why the filters leave a panel empty, from at most ADHOC_MAX reads (one label key each, in order), one of the metric itself when the first key
 * answers nothing, and one more of the selector with a filter alone for each filter whose label has more values than one read lists and none
 * of the listed is the filter's, or whose empty text none of the listed values covers; of the filters this browser cannot judge, only the first
 * is asked that way, and with a filter left unasked or its own read unanswered "together" is never said. With two filters or more, one last read of the selector with every filter, whose answer decides "together". `selector` is the first selector of the panel's query without the filters.
 */
export async function whyFilters(selector: string, filters: AdhocFilter[], read: ReadLabel): Promise<FilterWhy> {
  const sent = sendable(filters).ok
  if (sent.length === 0) return { kind: 'none' }
  const keys = [...new Set(sent.map((f) => f.key))].slice(0, ADHOC_MAX)
  let unjudgedAsked = false
  // a filter not known to keep something by itself: "together" would claim it does
  let left = false
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k]
    const answer = await read(key, selector)
    if (!answer.available) return { kind: 'none' }
    const values = answer.values ?? []
    if (values.length === 0 && k === 0) {
      // nothing under the first key: the metric itself may be what is empty
      const base = await read('__name__', selector)
      if (!base.available || (base.values ?? []).length === 0) return { kind: 'none' }
    }
    for (const f of sent.filter((x) => x.key === key)) {
      const told = judged(f)
      if (told && (values.length === 0 ? [''] : values).some((v) => keeps(f, v))) continue
      if (!told) {
        // one read for each such filter would have no limit of its own
        if (unjudgedAsked) { left = true; continue }
        unjudgedAsked = true
      }
      // a filter that keeps the empty text also keeps series without the label, which the values do not list
      if (!told || ((answer.truncated === true || keeps(f, '')) && values.length > 0)) {
        // the read lists only some of the values, or this browser cannot tell: the selector with this filter alone does
        const alone = await read(keeps(f, '') ? '__name__' : key, injectPromQL(selector, [f]).expr)
        if (!alone.available) left = true
        if (!alone.available || (alone.values ?? []).length > 0) continue
      }
      return values.length === 0 ? { kind: 'labelMissing', key } : { kind: 'noMatch', key, filter: f, values: values.slice(0, WHY_VALUES_SHOWN) }
    }
  }
  // a filter left unasked, or unanswered, may be the one that keeps nothing by itself
  if (sent.length < 2 || left) return { kind: 'none' }
  // each filter keeps something alone: say "together" only when the selector with all of them keeps nothing (a panel such as up == 0 can be empty for its own reason)
  const all = await read('__name__', injectPromQL(selector, sent).expr)
  if (!all.available) return { kind: 'none' }
  return (all.values ?? []).length === 0 ? { kind: 'together' } : { kind: 'none' }
}
