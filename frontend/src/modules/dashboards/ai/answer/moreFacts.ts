// The facts about a query that go beside factsOf's (ai/facts.ts), in the shapes the server takes: what kind each metric
// is and what it says of itself, the words that made the box's query, the queries already turned down, and why the last
// run drew nothing. Everything here was already read or typed: nothing is asked of a store.

import type { QueryClient } from '@tanstack/react-query'

import { FACTS_MAX, type Facts } from '../facts'
import type { ConditionWhy } from './whyConditions'

export interface MetricSaid {
  name: string
  type?: string
  help?: string
  // what k8s-service says of a name that reads differently from target to target
  types_differ?: boolean
  help_differs?: boolean
}

export type KindGroup = 'counter' | 'gauge' | 'histogram' | 'summary' | 'mixed'
const GROUPS: readonly string[] = ['counter', 'gauge', 'histogram', 'summary']
const HELP_NAMES = 20
// more than the server keeps (80 of a help, 300 of the others): it masks a secret whole before it cuts, which half a token would pass
const SENT_CHARS = 1000
const TRIED_CHARS = 1000

export type MoreFacts = Facts & {
  metric_kinds?: Partial<Record<KindGroup, string[]>>
  metric_help?: { name: string; help: string }[]
  made_from?: string
  tried?: string[]
  result?: Facts['result'] & { why?: string }
}

export interface MoreInput {
  // the names sent with the press, the best first
  names: readonly string[]
  // what the store said of them
  info?: readonly MetricSaid[]
  madeFrom?: string
  tried?: readonly string[]
  why?: string
}

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

export function moreFacts(facts: Facts, i: MoreInput): MoreFacts {
  const out: MoreFacts = { ...facts }
  const sent = new Set(i.names)
  const types = new Map<string, Set<string>>()
  const helps = new Map<string, Set<string>>()
  const helpDiffers = new Set<string>()
  for (const m of i.info ?? []) {
    if (!sent.has(m.name)) continue
    const type = (m.type ?? '').toLowerCase()
    if (GROUPS.includes(type)) types.set(m.name, (types.get(m.name) ?? new Set()).add(type))
    if (m.types_differ) types.set(m.name, (types.get(m.name) ?? new Set()).add('mixed'))
    if (m.help_differs) helpDiffers.add(m.name)
    // a longer one is not cut here: half a secret would pass the server's mask
    if (m.help && m.help.length <= SENT_CHARS) helps.set(m.name, (helps.get(m.name) ?? new Set()).add(m.help))
  }
  // in the order of the names, the best first: what has to go goes from the end
  const ranked = [...new Set(i.names)].filter((n) => types.has(n)).map((name) => {
    const set = types.get(name)!
    return { name, group: (set.size > 1 || set.has('mixed') ? 'mixed' : [...set][0]) as KindGroup }
  })
  const kindsOf = () => {
    const kinds: Partial<Record<KindGroup, string[]>> = {}
    for (const { name, group } of ranked) (kinds[group] ??= []).push(name)
    return kinds
  }
  if (ranked.length > 0) out.metric_kinds = kindsOf()
  // two texts for one name go as two entries, which the server says disagree
  const help = i.names.filter((n) => helps.has(n) && !helpDiffers.has(n)).slice(0, HELP_NAMES).flatMap((name) => [...helps.get(name)!].map((text) => ({ name, help: text })))
  if (help.length > 0) out.metric_help = help
  // an empty one says the words are not known
  if (i.madeFrom !== undefined) out.made_from = i.madeFrom.trim().slice(0, SENT_CHARS)
  const tried = (i.tried ?? []).filter((q) => q.length <= TRIED_CHARS).slice(-2)
  if (tried.length > 0) out.tried = tried
  if (i.why && i.why.length <= SENT_CHARS && out.result && out.result.rows === 0) out.result = { ...out.result, why: i.why }
  // over the limit of the facts: helps from the last name, then kinds from the last name, then the older queries tried
  const over = () => bytes(out) > FACTS_MAX
  while (over() && help.length > 0) {
    help.pop()
    if (help.length === 0) delete out.metric_help
  }
  while (over() && ranked.length > 0) {
    ranked.pop()
    if (ranked.length === 0) delete out.metric_kinds
    else out.metric_kinds = kindsOf()
  }
  while (over() && out.tried) {
    if (out.tried.length > 1) out.tried = out.tried.slice(1)
    else delete out.tried
  }
  return out
}

// Nothing here is cut: the server masks a secret whole, which a part of one would pass. What does not fit is left out.
const fits = (text: string) => (text.length <= SENT_CHARS ? text : '')

// `head` with as many of the items as fit, the rest counted; none where not even the first does
function listed(head: string, items: readonly string[], sep: string): string {
  let out = ''
  for (let n = 1; n <= items.length; n++) {
    const next = `${head}${items.slice(0, n).join(sep)}${n < items.length ? ` and ${items.length - n} more` : ''}`
    if (next.length > SENT_CHARS) break
    out = next
  }
  return out
}

/** The verdict of "Why is it empty?" as one line for the model. */
export function whyText(why: ConditionWhy): string {
  // a condition too long to send is named by its label
  const of = (condition: string, label?: string) => (condition.length <= SENT_CHARS / 2 ? condition : label ? `a condition on ${label}` : '')
  switch (why.kind) {
    case 'noValue': {
      const said = `${of(why.condition, why.label)} matches nothing`
      return fits(listed(`${said}. Values of ${why.label} there are: `, why.values, ', ') || said)
    }
    case 'labelMissing': return fits(`there is no label ${why.label}, so ${of(why.condition, why.label)} matches nothing`)
    case 'noLabel': return fits(`no line has the label ${why.label}, so ${of(why.condition, why.label)} matches nothing`)
    case 'noSeries': return fits(`${why.selector} reads no series`)
    case 'step': return fits(`the conditions match, nothing is left after ${why.step}`)
    case 'filters': return listed('lines exist, none is left after ', why.filters, ' ')
    case 'condition': return of(why.condition) ? fits(`without ${why.condition} a trace is found`) : ''
    case 'calculation': return 'spans match the conditions, what follows them leaves nothing'
    case 'together': return 'each condition matches alone, none match together'
    case 'noLines': return 'no line matches in this time range'
    default: return ''
  }
}

// what the person read the query in: a verdict of another store, Namespace or time says nothing of this one
export interface WhyOf {
  source?: string
  namespace?: string
  fromMs?: number
  toMs?: number
}

// the read's ends are aligned to its step
const sameTime = (of: WhyOf, start: unknown, end: unknown) => {
  if (of.fromMs === undefined || of.toMs === undefined) return true
  const slack = Math.max(120_000, (of.toMs - of.fromMs) / 20)
  return Math.abs(Date.parse(String(start)) - of.fromMs) <= slack && Math.abs(Date.parse(String(end)) - of.toMs) <= slack
}

/** Why this query was found empty, if the person pressed "Why is it empty?" for it: read from what that press kept. */
export function keptWhy(queryClient: Pick<QueryClient, 'getQueriesData'>, cluster: string, query: string, of: WhyOf = {}): string {
  const found = queryClient.getQueriesData?.<ConditionWhy>({ queryKey: ['dashboards', 'why-conditions', cluster] }) ?? []
  const hit = found.find(([key, data]) => !!data && key[7] === query
    && (of.source === undefined || key[3] === of.source) && (of.namespace === undefined || key[4] === of.namespace) && sameTime(of, key[8], key[9]))
  return hit?.[1] ? whyText(hit[1]) : ''
}
