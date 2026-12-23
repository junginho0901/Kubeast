import { describe, expect, it } from 'vitest'

import { hourChoices, hourLabel, isTemporary, mayAskLimits } from './temporary'

describe('the hours a new dashboard may last', () => {
  it('offers the usual steps below the most and the most itself', () => {
    expect(hourChoices(168)).toEqual([1, 4, 24, 72, 168])
    expect(hourChoices(48)).toEqual([1, 4, 24, 48])
    expect(hourChoices(24)).toEqual([1, 4, 24])
    expect(hourChoices(1)).toEqual([1])
  })

  it('offers none when the service names no usable most', () => {
    expect(hourChoices(0)).toEqual([])
    expect(hourChoices(Number.NaN)).toEqual([])
    expect(hourChoices(-5)).toEqual([])
  })

  it('reads whole days as days and the rest as hours', () => {
    expect(hourLabel(1)).toEqual({ key: 'choice', count: 1 })
    expect(hourLabel(36)).toEqual({ key: 'choice', count: 36 })
    expect(hourLabel(72)).toEqual({ key: 'choiceDays', count: 3 })
    expect(hourLabel(168)).toEqual({ key: 'choiceDays', count: 7 })
  })

  it('knows a temporary row by the end the service names', () => {
    expect(isTemporary({ expires_at: '2026-12-12T00:00:00Z' })).toBe(true)
    expect(isTemporary({})).toBe(false)
  })
})

describe('when the new-dashboard screen asks for the limits', () => {
  it('asks only for a new dashboard while the features name the switch', () => {
    expect(mayAskLimits(true, { names: ['console', 'dashboards', 'dashboards-temporary'], known: true }, true)).toBe(true)
    expect(mayAskLimits(false, { names: ['console', 'dashboards', 'dashboards-temporary'], known: true }, true)).toBe(false)
  })
  it('makes no read with the switch off, the list not in, or no list', () => {
    expect(mayAskLimits(true, { names: ['console', 'dashboards'], known: true }, true)).toBe(false)
    expect(mayAskLimits(true, { names: [], known: false }, true)).toBe(false)
    expect(mayAskLimits(true, { names: ['dashboards-temporary'], known: false }, true)).toBe(false)
  })
  it('are not asked for a person who may write no dashboard, whom the service would refuse', () => {
    expect(mayAskLimits(true, { names: ['console', 'dashboards', 'dashboards-temporary'], known: true }, false)).toBe(false)
  })
})
