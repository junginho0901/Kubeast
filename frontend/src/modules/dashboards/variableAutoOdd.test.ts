import { describe, expect, it } from 'vitest'

import { resolveVariables, type VariableContext } from './variableState'
import type { Variable } from './model'

const ctx = (value: string): VariableContext => ({
  fromMs: Date.UTC(2026, 11, 3, 0), toMs: Date.UTC(2026, 11, 3, 6), clusters: [], scopeCluster: 'kind-a', selectedCluster: 'kind-a', selections: { iv: [value] },
})
const variables: Variable[] = [{ name: 'iv', kind: 'interval', options: [{ text: '1m', value: '1m' }, { text: '1h', value: '1h' }], current: { value: ['auto'], text: ['auto'] }, ext: { auto: true, auto_count: 30, auto_min: '7s' } } as unknown as Variable]
const read = async (value: string) => (await resolveVariables(variables, ctx(value), async () => []))[0]

describe('an interval of the address that the automatic step stands in for', () => {
  it('is said when no automatic step can be it', async () => {
    const v = await read('7m')
    expect(v.value).toEqual(['10m'])
    expect(v.dropped).toEqual({ from: 'address', values: ['7m'] })
  })
  it('is not said for a step auto gives at another range, or its own minimum', async () => {
    for (const value of ['5m', '2h', '7s', 'auto', '$__auto_interval_iv']) expect((await read(value)).dropped, value).toBeUndefined()
  })
})
