import { describe, expect, it } from 'vitest'

import { RUN_TRANSFORMS } from '../../transforms'
import { labelOfTransform, searchTransforms } from './transformChoices'
import { FORM_IDS } from './transformEdit'

const all = [...FORM_IDS, ...RUN_TRANSFORMS.filter((id) => !(FORM_IDS as readonly string[]).includes(id))].map((id) => ({ value: id, label: labelOfTransform(id) }))

describe('transformation list search', () => {
  it('names the ids Grafana names and falls back to the id', () => {
    expect(labelOfTransform('reduce')).toBe('Reduce')
    expect(labelOfTransform('smoothing')).toBe('Smoothing (JSON)')
    expect(labelOfTransform('noop')).toBe('noop (JSON)')
  })

  it('keeps every entry for a blank search', () => {
    expect(searchTransforms(all, '  ')).toHaveLength(all.length)
  })

  it('matches the name or the id in any case, every word', () => {
    expect(searchTransforms(all, 'nested').map((c) => c.value)).toEqual(['groupToNestedTable'])
    expect(searchTransforms(all, 'SERIES rows').map((c) => c.value)).toEqual(['seriesToRows'])
    expect(searchTransforms(all, 'trendline').map((c) => c.value)).toEqual(['regression'])
    expect(searchTransforms(all, 'zzz')).toEqual([])
  })
})
