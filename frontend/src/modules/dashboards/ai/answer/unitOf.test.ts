import { describe, expect, it } from 'vitest'

import cases from './unitOf.cases.json'
import { readUnit, type MetricMeta } from './unitOf'
import { unitInfo } from '../../edit/unit/units'
import type { QueryStore } from '../../explore/completion'

const rows = cases as unknown as { store: QueryStore; query: string; unit: string; meta?: MetricMeta }[]

describe('the unit of a query', () => {
  it.each(rows)('$store: $query is "$unit"', async ({ store, query, unit, meta }) => {
    expect(await readUnit(store, query, meta)).toBe(unit)
  })

  it('gives only units the editor lists', () => {
    for (const unit of new Set(rows.map((r) => r.unit).filter(Boolean))) expect(unitInfo(unit), unit).toBeDefined()
  })
})
