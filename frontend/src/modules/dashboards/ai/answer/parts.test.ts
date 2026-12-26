import { describe, expect, it } from 'vitest'

import cases from './parts.cases.json'
import { partsOf, readParts, type QueryParts } from './parts'
import type { QueryStore } from '../../explore/completion'

const rows = cases as unknown as { store: QueryStore; query: string; parts: QueryParts }[]

describe('the parts of a query', () => {
  it.each(rows)('$store: $query', async ({ store, query, parts }) => {
    const got = await readParts(store, query)
    expect(got).toEqual(parts)
    const words = [...got!.what, ...got!.conditions, ...got!.grouping, ...got!.window, ...got!.other, ...got!.calc.flatMap((c) => [c.name, ...c.args])]
    for (const w of words) expect(query).toContain(w)
  })

  it('has ten cases or more of each language', () => {
    for (const store of ['prometheus', 'loki', 'victorialogs', 'tempo']) expect(rows.filter((r) => r.store === store).length, store).toBeGreaterThanOrEqual(10)
  })

  it('says it could not read a blank query, a syntax error or one past the limit', async () => {
    for (const [store, query] of [
      ['prometheus', ''], ['prometheus', 'sum(rate(x[5m])'], ['loki', '{a='], ['tempo', '{ duration > }'], ['victorialogs', 'a:"b'],
      ['prometheus', `up{a="${'x'.repeat(9000)}"}`],
    ] as const) expect(await readParts(store, query), query.slice(0, 40)).toBeNull()
    expect(partsOf('prometheus', 'up', null)).toBeNull()
  })

  it('reads a query of 4000 characters', async () => {
    const query = `sum by (pod) (up{job=~"${'a|'.repeat(1980)}b"})`
    expect(query.length).toBeGreaterThan(3900)
    expect((await readParts('prometheus', query))!.grouping).toEqual(['pod'])
  })
})
