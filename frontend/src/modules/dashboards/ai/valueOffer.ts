// The values a store holds for a filter of a query that found nothing, offered to the person by code: a value the label
// does not have is named, with the nearest ones it does have, each as the query with that value in its place. The values
// are never given to the model.
import type { CompletionSource } from '../explore/source'

export interface ValueOffer { ref_id: string; label: string; value: string; was: string; choices: { name: string; expr: string }[] }

export const MAX_OFFERED = 5
const MAX_FILTERS = 3
// an equality filter inside a selector: {label="value" or , label="value"
const EQUALS = /([{,]\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*")([^"\\$]+)"/g

/** The offers for one query: at most one, of the first filter whose value the label does not have. */
export async function offerValues(source: Pick<CompletionSource, 'suggest'>, ref_id: string, expr: string): Promise<ValueOffer[]> {
  const metric = /^[^{]*?([A-Za-z_:][A-Za-z0-9_:]*)\s*\{/.exec(expr)?.[1]
  for (const m of [...expr.matchAll(EQUALS)].slice(0, MAX_FILTERS)) {
    const [, head, label, value] = m
    const read = (prefix: string) => source.suggest({ kind: 'labelValue', label, metric, prefix, from: 0, to: 0 })
    const exact = await read(value)
    if (exact.failed || exact.items.some((i) => i.label === value)) continue
    const all = await read('')
    // a list the store cut is no proof that the value is not there
    if (all.failed || all.truncated || all.items.length === 0) continue
    const low = value.toLowerCase()
    const near = (name: string) => name.toLowerCase().includes(low) || low.includes(name.toLowerCase())
    const names = all.items.map((i) => i.label)
    const choices = [...names.filter(near), ...names.filter((n) => !near(n))].slice(0, MAX_OFFERED)
    const at = m.index + head.length
    return [{ ref_id, label, value, was: expr, choices: choices.map((name) => ({ name, expr: expr.slice(0, at) + name.replace(/[\\"]/g, '\\$&') + expr.slice(at + value.length) })) }]
  }
  return []
}
