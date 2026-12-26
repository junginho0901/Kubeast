import { describe, expect, it } from 'vitest'

import { engineSeedOf } from './engineSeed'

describe('the engine rule window filled from a panel', () => {
  it('compares the query with the threshold the panel draws', () => {
    expect(engineSeedOf({ title: 'T', expr: 'sum(up)', threshold: { op: '>', value: 0.5 }, from: 'panel' })).toEqual({ name: 'T', expr: '(sum(up)) > 0.5' })
  })

  it('keeps the query alone without one', () => {
    expect(engineSeedOf({ title: 'T', expr: 'sum(up)', from: 'panel' })).toEqual({ name: 'T', expr: 'sum(up)' })
  })
})
