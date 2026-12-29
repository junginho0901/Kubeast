// The values a store holds for a filter of a query that found nothing, offered to the person by code: a value the label
// does not have is named, with the nearest ones it does have, each as the query with that value in its place. A fix of
// that query is told only that the value was not seen (emptyValuesWhy).
import type { CompletionSource } from '../explore/source'

export interface ValueOffer { ref_id: string; label: string; value: string; was: string; choices: { name: string; expr: string }[] }

export const MAX_OFFERED = 5
const MAX_FILTERS = 3
// a selector, and an equality filter inside it: {label="value" or , label="value"
const SELECTOR = /\{(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|[^{}"'`])*\}/g
const EQUALS = /([{,]\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*")([^"\\$]+)"/g

/** The offers for one query: at most one, of the first filter whose value its metrics' label does not have. */
export async function offerValues(source: Pick<CompletionSource, 'suggest'>, ref_id: string, expr: string): Promise<ValueOffer[]> {
  // every place a filter stands, each with the metric its selector is of (a ratio asks two)
  const filters = new Map<string, { label: string; value: string; places: { at: number; metric?: string }[] }>()
  for (const selector of expr.matchAll(SELECTOR)) {
    const metric = /([A-Za-z_:][A-Za-z0-9_:]*)\s*$/.exec(expr.slice(0, selector.index))?.[1]
    for (const m of selector[0].matchAll(EQUALS)) {
      const [, head, label, value] = m
      const found = filters.get(`${label}="${value}"`) ?? { label, value, places: [] }
      found.places.push({ at: selector.index + m.index + head.length, metric })
      filters.set(`${label}="${value}"`, found)
    }
  }
  for (const { label, value, places } of [...filters.values()].slice(0, MAX_FILTERS)) {
    const read = (metric: string | undefined, prefix: string) => source.suggest({ kind: 'labelValue', label, metric, prefix, from: 0, to: 0 })
    let shared: string[] | undefined
    for (const metric of new Set(places.map((p) => p.metric))) {
      const exact = await read(metric, value)
      // a list the store cut is no proof that the value is not there
      if (exact.failed || exact.items.some((i) => i.label === value)) { shared = []; break }
      const all = await read(metric, '')
      if (all.failed || all.truncated) { shared = []; break }
      const names = all.items.map((i) => i.label)
      shared = shared ? shared.filter((n) => names.includes(n)) : names
    }
    if (!shared?.length) continue
    // written another way somewhere (a pattern, other quotes), a swap would leave that one behind
    const other = new RegExp(`(?<![A-Za-z0-9_])${label}\\s*(?:[=!]~\\s*["'\`][^"'\`]*|!=\\s*["'\`]|=\\s*['\`])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`)
    if (other.test(expr)) continue
    const low = value.toLowerCase()
    const near = (name: string) => name.toLowerCase().includes(low) || low.includes(name.toLowerCase())
    const choices = [...shared.filter(near), ...shared.filter((n) => !near(n))].slice(0, MAX_OFFERED)
    const swapped = (name: string) => [...places].sort((a, b) => b.at - a.at)
      .reduce((out, p) => out.slice(0, p.at) + name.replace(/[\\"]/g, '\\$&') + out.slice(p.at + value.length), expr)
    return [{ ref_id, label, value, was: expr, choices: choices.map((name) => ({ name, expr: swapped(name) })) }]
  }
  return []
}

// the server cuts `why` at this many characters
const WHY_CHARS = 300

// the longest a fix waits for these reads, all of them together
const WHY_WAIT_MS = 2500

/** What a fix of a query that found nothing is told of its filter values, '' for nothing to say: that a value the query holds is not there in the time range shown. No value of the store is in it, so a right query is not rewritten to another one. */
export async function emptyValuesWhy(source: Pick<CompletionSource, 'suggest' | 'labelsOfLastWeek'>, expr: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<ValueOffer[]>((resolve) => { timer = setTimeout(() => resolve([]), WHY_WAIT_MS) })
  const [offer] = await Promise.race([offerValues(source, '', expr).catch(() => []), late])
  clearTimeout(timer)
  if (!offer) return ''
  const read = source.labelsOfLastWeek ? 'the last 7 days of the time range shown' : 'the time range shown'
  const said = `${offer.label}="${offer.value}" is not among the values of ${offer.label} in ${read}. It may be right and have had no data yet.`
  return said.length > WHY_CHARS ? '' : said
}
