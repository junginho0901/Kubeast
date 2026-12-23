import { describe, expect, it } from 'vitest'

import { profilesLayer, type ProfilesLayerInput } from './layer'

const base: ProfilesLayerInput = {
  applied: true, cluster: 'c1', type: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', typeName: 'process_cpu', compare: false,
  reading: false, failed: false, hasData: true, hasTree: true, cut: false, functions: 812, top: ['a', 'b', 'c', 'd', 'e', 'f'],
}

describe('profilesLayer', () => {
  it('says it is not run before a Run, and why its type list is missing', () => {
    expect(profilesLayer({ ...base, applied: false })).toMatchObject({ summary: 'profiles · not run yet', data: { state: 'not_run' } })
    expect(profilesLayer({ ...base, applied: false, types: { failed: { status: 500, reason: 'boom' } } })).toMatchObject({ summary: 'profiles · the profile types could not be read', data: { types_failed: { status: 500, reason: 'boom' } } })
    expect(profilesLayer({ ...base, applied: false, types: { none: true } })).toMatchObject({ summary: 'profiles · no profile types', data: { types_none: true } })
  })
  it('names the state of a read in flight, a failed read and an empty answer, with no function names', () => {
    for (const [patch, state] of [[{ reading: true }, 'reading'], [{ failed: true }, 'failed'], [{ hasTree: false }, 'empty']] as const) {
      const l = profilesLayer({ ...base, ...patch })!
      expect(l.data).toEqual({ screen: 'profiles', cluster: 'c1', type: base.type, compare: false, state })
      expect(l.summary).toBe(`profiles · process_cpu · ${state}`)
    }
  })
  it('a failed Run carries the status and the reason the screen shows', () => {
    const l = profilesLayer({ ...base, failed: true, failure: { status: 502, reason: 'store down' } })
    expect(l.data).toMatchObject({ state: 'failed', failed: { status: 502, reason: 'store down' } })
    expect(l.summary).toBe('profiles · process_cpu · failed: store down')
  })
  it('the notices beside the choices are told before and after a Run: types, range and compare range', () => {
    const before = profilesLayer({ ...base, applied: false, rangeBad: true, types: { failed: { status: 500, reason: 'boom' } } })
    expect(before.data).toMatchObject({ state: 'not_run', range_bad: true, types_failed: { status: 500, reason: 'boom' } })
    expect(before.summary).toBe('profiles · the profile types could not be read · the time range could not be read')
    const after = profilesLayer({ ...base, hasTree: false, hasData: false, compareBad: true, types: { none: true } })
    expect(after.data).toMatchObject({ compare_range_bad: true, types_none: true })
    expect(after.summary).toContain('the compare range could not be read')
  })
  it('a failed read wins over one still counted as reading', () => {
    expect(profilesLayer({ ...base, failed: true, reading: true })!.data.state).toBe('failed')
  })
  it('gives the whole function count, the first five names and whether the answer was cut', () => {
    const l = profilesLayer({ ...base, cut: true })!
    expect(l.summary).toBe('profiles · process_cpu · 812 functions · deepest levels cut')
    expect(l.data).toMatchObject({ state: 'ok', cut: true, top: ['a', 'b', 'c', 'd', 'e'] })
    expect(profilesLayer(base)!.summary).toBe('profiles · process_cpu · 812 functions')
  })
})
