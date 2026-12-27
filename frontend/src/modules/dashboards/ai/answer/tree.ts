// A parsed query as plain nodes, shared by the reading of its parts, of its unit and of what is wrong with its answer.
// The positions are the query's own (variables are masked by words of the same length before the parse).

import type { LRParser } from '@lezer/lr'

import { CHECK_LANG, checkQuery, loadParser, maskVariables, type CheckLang } from '../../explore/queryCheck'
import type { QueryStore } from '../../explore/completion'
import { REFERENCE } from '../../variables'

/** What the store says of metrics, by name. */
export type MetricMeta = Record<string, { type?: string; unit?: string }>

export interface Node {
  name: string
  from: number
  to: number
  kids: Node[]
}

/** The longest query that is read (the AI's own are at most 4000 characters). */
export const READ_MAX_CHARS = 8000

/** The tree of a query, or null where it is blank, too long, not valid or there is no parser to read it with. */
export function readTree(store: QueryStore, query: string, parser: LRParser | null): Node | null {
  const lang: CheckLang = CHECK_LANG[store]
  if (!parser || lang === 'logsql' || !query.trim() || query.length > READ_MAX_CHARS) return null
  if (checkQuery(query, parser, lang).length > 0) return null
  const root: Node = { name: '', from: 0, to: query.length, kids: [] }
  const stack: Node[] = [root]
  // a variable is masked by a shorter word and spaces: what ends inside one ends where it does
  const variables = [...query.matchAll(REFERENCE)].map((m) => [m.index, m.index + m[0].length])
  const end = (to: number) => variables.find(([from, after]) => to > from && to < after)?.[1] ?? to
  parser.parse(maskVariables(query, lang)).iterate({
    enter(n) {
      // a `#` comment is no part of the query: left in, it would stand where an operator or an operand is looked for
      if (n.name === 'LineComment') return false
      const node: Node = { name: n.name, from: n.from, to: end(n.to), kids: [] }
      stack[stack.length - 1].kids.push(node)
      stack.push(node)
      return undefined
    },
    leave() {
      stack.pop()
    },
  })
  return root.kids[0] ?? null
}

/** The parser a store's queries are read with, loaded on the first ask (null for LogsQL). */
export const parserFor = (store: QueryStore): Promise<LRParser | null> => loadParser(CHECK_LANG[store])

export const kid = (n: Node, name: string): Node | undefined => n.kids.find((k) => k.name === name)

/** Every node of the name under (and including) n, outermost first. */
export function all(n: Node, name: string | RegExp, out: Node[] = []): Node[] {
  if (typeof name === 'string' ? n.name === name : name.test(n.name)) out.push(n)
  for (const k of n.kids) all(k, name, out)
  return out
}

/** A label value or a metric name as written, without its quotes. */
export const unquote = (s: string): string => (/^(["'`]).*\1$/s.test(s) ? s.slice(1, -1) : s)

/** A Prometheus or LogQL duration in seconds, null when it is not one (a variable, a number alone). */
export function seconds(text: string): number | null {
  const unit: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, w: 604800, y: 31536000 }
  if (!/^(?:\d+(?:ms|s|m|h|d|w|y))+$/.test(text)) return null
  let total = 0
  for (const m of text.matchAll(/(\d+)(ms|s|m|h|d|w|y)/g)) total += Number(m[1]) * unit[m[2]]
  return total
}
