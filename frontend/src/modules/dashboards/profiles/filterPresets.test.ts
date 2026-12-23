import { describe, expect, it } from 'vitest'

import { deleteFilterPreset, FILTER_PRESET_MAX, FILTER_PRESET_NAME_MAX, readFilterPresets, saveFilterPreset, type KV } from './filterPresets'

// The Profiles screen's saved filters: kept in the browser, by name, and only the service, the pod and the labels.

const memory = (): KV & { mem: Map<string, string> } => {
  const mem = new Map<string, string>()
  return { mem, getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }
}
const fields = { service: 'checkout', pod: 'checkout-7d9', labels: ['env=prod', 'team=pay'] }

describe('the saved profile filters', () => {
  it('saves a filter under a name and reads it back in the order saved', () => {
    const s = memory()
    expect(saveFilterPreset(s, 'checkout prod', fields)).toMatchObject({ ok: true })
    expect(saveFilterPreset(s, 'api', { service: 'api', pod: '', labels: [] })).toMatchObject({ ok: true })
    expect(readFilterPresets(s)).toEqual([{ name: 'checkout prod', ...fields }, { name: 'api', service: 'api', pod: '', labels: [] }])
  })

  it('replaces a filter saved under the same name', () => {
    const s = memory()
    saveFilterPreset(s, 'a', fields)
    saveFilterPreset(s, ' a ', { service: 'other', pod: '', labels: [] })
    expect(readFilterPresets(s)).toEqual([{ name: 'a', service: 'other', pod: '', labels: [] }])
  })

  it('refuses a blank name, a filter with nothing typed, and a full list', () => {
    const s = memory()
    expect(saveFilterPreset(s, '  ', fields)).toEqual({ ok: false, why: 'name' })
    expect(saveFilterPreset(s, 'x', { service: '', pod: '', labels: [] })).toEqual({ ok: false, why: 'empty' })
    for (let i = 0; i < FILTER_PRESET_MAX; i++) expect(saveFilterPreset(s, `f${i}`, fields)).toMatchObject({ ok: true })
    expect(saveFilterPreset(s, 'one more', fields)).toEqual({ ok: false, why: 'full' })
    expect(saveFilterPreset(s, 'f3', fields)).toMatchObject({ ok: true })
  })

  it('cuts a long name, and says so when the browser will not keep it', () => {
    const s = memory()
    const out = saveFilterPreset(s, 'n'.repeat(200), fields)
    expect(out.ok && out.presets[0].name.length).toBe(FILTER_PRESET_NAME_MAX)
    const full: KV = { getItem: () => null, setItem: () => { throw new Error('quota') } }
    expect(saveFilterPreset(full, 'a', fields)).toEqual({ ok: false, why: 'storage' })
  })

  it('deletes by name and leaves the others', () => {
    const s = memory()
    saveFilterPreset(s, 'a', fields)
    saveFilterPreset(s, 'b', fields)
    expect(deleteFilterPreset(s, 'a').map((p) => p.name)).toEqual(['b'])
    expect(readFilterPresets(s).map((p) => p.name)).toEqual(['b'])
  })

  it('reads nothing wrong from what is in the store: not JSON, not a list, a label that is not name=value', () => {
    const s = memory()
    s.mem.set('kubeast.dashboards.profileFilters', 'not json')
    expect(readFilterPresets(s)).toEqual([])
    s.mem.set('kubeast.dashboards.profileFilters', '{"a":1}')
    expect(readFilterPresets(s)).toEqual([])
    s.mem.set('kubeast.dashboards.profileFilters', JSON.stringify([{ name: 'ok', service: 's', labels: ['bad', 'a=b', 3] }, { service: 'noname' }, 7]))
    expect(readFilterPresets(s)).toEqual([{ name: 'ok', service: 's', pod: '', labels: ['a=b'] }])
  })
})
