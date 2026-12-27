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
}

export type KindGroup = 'counter' | 'gauge' | 'histogram' | 'summary' | 'mixed'
const GROUPS: readonly string[] = ['counter', 'gauge', 'histogram', 'summary']
const HELP_NAMES = 20
const HELP_CHARS = 80
const MADE_FROM_CHARS = 300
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
  for (const m of i.info ?? []) {
    if (!sent.has(m.name)) continue
    const type = (m.type ?? '').toLowerCase()
    if (GROUPS.includes(type)) types.set(m.name, (types.get(m.name) ?? new Set()).add(type))
    if (m.help) helps.set(m.name, (helps.get(m.name) ?? new Set()).add(m.help.slice(0, HELP_CHARS)))
  }
  const kinds: Partial<Record<KindGroup, string[]>> = {}
  for (const [name, set] of types) {
    const group = (set.size > 1 ? 'mixed' : [...set][0]) as KindGroup
    ;(kinds[group] ??= []).push(name)
  }
  if (types.size > 0) out.metric_kinds = kinds
  // two texts for one name go as two entries, which the server says disagree
  const help = i.names.filter((n) => helps.has(n)).slice(0, HELP_NAMES).flatMap((name) => [...helps.get(name)!].map((text) => ({ name, help: text })))
  if (help.length > 0) out.metric_help = help
  if (i.madeFrom?.trim()) out.made_from = i.madeFrom.trim().slice(0, MADE_FROM_CHARS)
  const tried = (i.tried ?? []).filter((q) => q.length <= TRIED_CHARS).slice(-2)
  if (tried.length > 0) out.tried = tried
  if (i.why && out.result && out.result.rows === 0) out.result = { ...out.result, why: i.why.slice(0, MADE_FROM_CHARS) }
  // over the limit of the facts, what is only a help goes first
  for (const key of ['metric_help', 'metric_kinds', 'tried'] as const) if (bytes(out) > FACTS_MAX) delete out[key]
  return out
}

/** The verdict of "Why is it empty?" as one line for the model. */
export function whyText(why: ConditionWhy): string {
  switch (why.kind) {
    case 'noValue': return `${why.condition} matches nothing. Values of ${why.label} there are: ${why.values.join(', ')}`
    case 'labelMissing': return `there is no label ${why.label}, so ${why.condition} matches nothing`
    case 'noLabel': return `no line has the label ${why.label}, so ${why.condition} matches nothing`
    case 'noSeries': return `${why.selector} reads no series`
    case 'step': return `the conditions match, nothing is left after ${why.step}`
    case 'filters': return `lines exist, none is left after ${why.filters.join(' ')}`
    case 'condition': return `without ${why.condition} a trace is found`
    case 'calculation': return 'spans match the conditions, what follows them leaves nothing'
    case 'together': return 'each condition matches alone, none match together'
    case 'noLines': return 'no line matches in this time range'
    default: return ''
  }
}

/** Why this query was found empty, if the person pressed "Why is it empty?" for it: read from what that press kept. */
export function keptWhy(queryClient: Pick<QueryClient, 'getQueriesData'>, cluster: string, query: string): string {
  const found = queryClient.getQueriesData?.<ConditionWhy>({ queryKey: ['dashboards', 'why-conditions', cluster] }) ?? []
  const hit = found.find(([key, data]) => !!data && key[7] === query)
  return hit?.[1] ? whyText(hit[1]) : ''
}
