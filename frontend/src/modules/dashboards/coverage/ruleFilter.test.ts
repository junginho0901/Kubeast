import { describe, expect, it } from 'vitest'
import { rowHasRule, rowsOfRule, ruleParam } from './ruleFilter'
import type { Cell, Row } from './model'

const via = 'name' as never
const gap: Cell = { panels: [], rules: [], state: 'gap' }
const covered = (...names: string[]): Cell => ({ panels: [], rules: names.map((name) => ({ name, via })), state: 'covered' })
const row = (name: string, cells: Partial<Row['cells']>): Row => ({
  workload: { namespace: 'shop', name },
  gaps: 0,
  cells: { requests: gap, errors: gap, latency: gap, saturation: gap, logs: gap, dependencies: gap, ...cells },
})

describe('rowsOfRule', () => {
  const rows = [row('web', { errors: covered('HighErrors', 'Other') }), row('api', { latency: covered('Slow') }), row('db', {})]

  it('keeps the rows a rule of that name covers, in any signal', () => {
    expect(rowsOfRule(rows, 'HighErrors').map((r) => r.workload.name)).toEqual(['web'])
    expect(rowsOfRule(rows, 'Slow').map((r) => r.workload.name)).toEqual(['api'])
    expect(rowsOfRule(rows, 'Missing')).toEqual([])
  })

  it('returns every row with no name', () => {
    expect(rowsOfRule(rows, '')).toBe(rows)
    expect(rowHasRule(rows[2], 'Slow')).toBe(false)
  })
})

describe('ruleParam', () => {
  it('is empty without the parameter and holds a long one to 200 characters', () => {
    expect(ruleParam(null)).toBe('')
    expect(ruleParam('x'.repeat(500))).toHaveLength(200)
  })
})
