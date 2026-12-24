import { describe, expect, it } from 'vitest'

import { profilesLayer, type ProfilesLayerInput } from './layer'
import { changedFunctions } from './model'
import { withLabelValue } from './split'

const rows = (r: Record<string, number>) => Object.entries(r).map(([name, total]) => ({ name, self: total, total }))

describe('the profile of one value of a label', () => {
  const base = { type: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', service: 'api', labels: ['env=prod'] }
  it('sets the pod and the service in their own fields and any other label as name=value, in place of an earlier one', () => {
    expect(withLabelValue({ ...base, pod: 'old' }, 'pod', 'web-1')).toEqual({ ...base, pod: 'web-1' })
    expect(withLabelValue(base, 'service_name', 'cart')).toEqual({ ...base, service: 'cart' })
    expect(withLabelValue(base, 'version', 'v2')).toEqual({ ...base, labels: ['env=prod', 'version=v2'] })
    expect(withLabelValue({ ...base, labels: ['version=v1', 'env=prod'] }, 'version', 'v2')).toEqual({ ...base, labels: ['env=prod', 'version=v2'] })
  })
  it('does not change the filter it was given, so the two values of a comparison differ only in that label', () => {
    const f = { ...base, labels: ['env=prod'] }
    const a = withLabelValue(f, 'version', 'v1')
    const b = withLabelValue(f, 'version', 'v2')
    expect(f.labels).toEqual(['env=prod'])
    expect(a.labels).toEqual(['env=prod', 'version=v1'])
    expect(b.labels).toEqual(['env=prod', 'version=v2'])
  })
})

describe('the functions that grew and shrank between two profiles', () => {
  it('names the five that grew most and the five that shrank most by their share, none that stayed, and no number', () => {
    const a = rows({ main: 100, stay: 50, grow1: 10, grow2: 5, gone: 20, shrink1: 40 })
    const b = rows({ main: 100, stay: 50, grow1: 30, grow2: 20, new1: 15, shrink1: 10 })
    const got = changedFunctions(a, 225, b, 225)
    expect(got.grew).toEqual(['grow1', 'grow2', 'new1'])
    expect(got.shrank).toEqual(['shrink1', 'gone'])
    // names only: every entry is a string, nothing else is carried
    expect(Object.keys(got).sort()).toEqual(['grew', 'shrank'])
    expect([...got.grew, ...got.shrank].every((n) => typeof n === 'string')).toBe(true)
  })
  it('holds each side to n names and orders ties by name; an empty profile changes nothing it has no share of', () => {
    const many = rows(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${String(i).padStart(2, '0')}`, 10])))
    expect(changedFunctions([], 0, many, 120).grew).toEqual(['f00', 'f01', 'f02', 'f03', 'f04'])
    expect(changedFunctions(many, 120, [], 0).shrank).toHaveLength(5)
    expect(changedFunctions([], 0, [], 0)).toEqual({ grew: [], shrank: [] })
  })
})

describe('what the floating chat is told of the split and the comparison of values', () => {
  const run: ProfilesLayerInput = {
    applied: true, cluster: 'c1', type: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', typeName: 'process_cpu', compare: true, compareBy: 'value', compareValues: { by: 'pod', a: 'web-1', b: 'web-2' },
    changed: { grew: ['a', 'b', 'c', 'd', 'e', 'f'], shrank: ['x'] }, reading: false, failed: false, hasData: true, hasTree: true, cut: false, functions: 10, top: ['m'],
  }
  it('says what is compared, the two values, and names of the functions that grew and shrank (five each)', () => {
    const l = profilesLayer(run)
    expect(l.data).toMatchObject({ compare: true, compare_by: 'value', compare_values: { by: 'pod', a: 'web-1', b: 'web-2' }, grew: ['a', 'b', 'c', 'd', 'e'], shrank: ['x'] })
  })
  it('a comparison of ranges says so and names no values; with no comparison none of it is told', () => {
    const l = profilesLayer({ ...run, compareBy: 'range', compareValues: undefined })
    expect(l.data).toMatchObject({ compare_by: 'range' })
    expect(l.data).not.toHaveProperty('compare_values')
    const one = profilesLayer({ ...run, compare: false, compareBy: 'range', compareValues: undefined, changed: undefined })
    expect(one.data).not.toHaveProperty('compare_by')
    expect(one.data).not.toHaveProperty('grew')
  })
  it('the split says reading, failed with its reason, empty, values only and ok; with the values picked and the count, never a share', () => {
    const base = { ...run, applied: false }
    const at = (state: 'reading' | 'failed' | 'empty' | 'ok' | 'no_totals', extra: object = {}) => profilesLayer({ ...base, split: { by: 'pod', state, count: 3, picked: ['web-1'], ...extra } })
    expect(at('reading').data).toMatchObject({ split: { by: 'pod', state: 'reading', values: 3, picked: ['web-1'] } })
    const failed = at('failed', { failed: { status: 403, reason: 'refused' } })
    expect(failed.data).toMatchObject({ split: { state: 'failed', failed: { status: 403, reason: 'refused' } } })
    expect(failed.summary).toContain('split by pod: failed: refused')
    expect(at('empty').summary).toContain('split by pod: empty')
    expect(at('no_totals').summary).toContain('values only, no shares')
    expect(JSON.stringify(at('ok').data)).not.toMatch(/pct|total|share/)
  })
  it('the split tells the chat when the list is the largest values and the store has more, as the screen does', () => {
    const at = (more: boolean) => profilesLayer({ ...run, applied: false, split: { by: 'pod', state: 'ok', count: 50, more, picked: [] } })
    expect(at(true).data).toMatchObject({ split: { values: 50, more: true } })
    expect(at(true).summary).toContain('the largest 50 values, the store has more')
    expect((at(false).data as { split: object }).split).not.toHaveProperty('more')
    expect(at(false).summary).not.toContain('has more')
  })
  it('is as it was without a split or a comparison of values', () => {
    const plain = profilesLayer({ applied: true, cluster: 'c1', type: 't', typeName: 'n', compare: false, reading: false, failed: false, hasData: true, hasTree: true, cut: false, functions: 1, top: [] })
    expect(plain.data).toEqual({ screen: 'profiles', cluster: 'c1', type: 't', compare: false, state: 'ok', cut: false, top: [] })
  })
})
