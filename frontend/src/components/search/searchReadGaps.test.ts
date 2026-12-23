import { describe, expect, it } from 'vitest'
import { earlierItems, mergeStoppedList, searchReadGaps, searchReadGapsText } from './searchReadGaps'

// Advanced Search's toolbar says "N failed" (each type's reason on hover) and "the first N only"; the floating chat was
// told the results as if every object had been read. It is told the same gaps beside the results.

describe('what a read of Advanced Search left out, told to the floating chat', () => {
  it('nothing for a whole read, so the results stand as complete', () => {
    expect(searchReadGaps({ errors: [], cut: [] })).toEqual({})
    expect(searchReadGaps(undefined)).toEqual({})
    expect(searchReadGapsText({ errors: [], cut: [] })).toBe('')
  })

  it('the types that failed, with the reason the notice shows and how many came before a list stopped', () => {
    const read = { errors: [{ type: 'secrets', error: 'secrets is forbidden' }, { type: 'pods', error: 'etcdserver: request timed out', loaded: 500 }], cut: [] }
    expect(searchReadGaps(read)).toEqual({
      complete: false,
      failed_types: [{ type: 'secrets', reason: 'secrets is forbidden' }, { type: 'pods', reason: 'etcdserver: request timed out', read_before_failure: 500 }],
      cut_types: undefined,
    })
    expect(searchReadGapsText(read)).toBe(' · kinds failed: 2 (secrets, pods)')
  })

  it('the types cut at the limit, as the first N of how many when the server counted them', () => {
    const read = { errors: [], cut: [{ type: 'pods', limit: 10_000, remaining: 2_500 }, { type: 'events', limit: 10_000 }] }
    expect(searchReadGaps(read)).toEqual({
      complete: false,
      failed_types: undefined,
      cut_types: [{ type: 'pods', first: 10_000, of: 12_500 }, { type: 'events', first: 10_000 }],
    })
    expect(searchReadGapsText(read)).toBe(' · kinds read only up to the first 10000: pods, events')
  })

  it('both at once', () => {
    const read = { errors: [{ type: 'secrets', error: 'secrets is forbidden' }], cut: [{ type: 'pods', limit: 100, remaining: 1 }] }
    expect(searchReadGaps(read)).toMatchObject({ complete: false, failed_types: [{ type: 'secrets' }], cut_types: [{ type: 'pods', first: 100, of: 101 }] })
    expect(searchReadGapsText(read)).toBe(' · kinds failed: 1 (secrets) · kinds read only up to the first 100: pods')
  })
})

describe('earlierItems', () => {
  const earlier = { byType: { pods: [{ a: 1 }, { a: 2 }], services: [] } }
  it('keeps the earlier objects of a type whose read failed', () => {
    expect(earlierItems(earlier, 'pods', { response: { status: 502 } })).toHaveLength(2)
  })
  it('keeps none for a type not read before, an empty one, or a refusal', () => {
    expect(earlierItems(earlier, 'nodes', new Error('x'))).toBeNull()
    expect(earlierItems(earlier, 'services', new Error('x'))).toBeNull()
    expect(earlierItems(earlier, 'pods', { response: { status: 403 } })).toBeNull()
    expect(earlierItems(undefined, 'pods', new Error('x'))).toBeNull()
  })
  it('tells the chat the objects are from the earlier read', () => {
    const read = { errors: [{ type: 'pods', error: 'timeout', kept: 2 }], cut: [] }
    expect(searchReadGaps(read)).toMatchObject({ complete: false, failed_types: [{ type: 'pods', not_read_again: true, objects_from_earlier_read: 2 }] })
    expect(searchReadGapsText(read)).toContain('2 objects kept from the earlier read')
  })
})

describe('a list that stopped on a later page', () => {
  it('keeps the pages just read and the earlier objects they did not repeat', () => {
    const o = (name: string) => ({ metadata: { namespace: 'a', name } })
    const r = mergeStoppedList([o('p1'), o('p2')], [o('p1'), o('p2'), o('p3'), o('p4')])
    expect(r.items.map((x) => x.metadata.name)).toEqual(['p1', 'p2', 'p3', 'p4'])
    expect(r.kept).toBe(2)
  })
  it('uses no earlier object when the stop was a refusal', () => {
    const earlier = { byType: { pods: [{ a: 1 }] } }
    expect(earlierItems(earlier, 'pods', 'pods is forbidden')).toBeNull()
    expect(earlierItems(earlier, 'pods', 'etcd timeout')).toHaveLength(1)
  })
})

describe('a list that stopped on a later page: what lay past the stop', () => {
  const o = (name: string) => ({ metadata: { namespace: 'a', name } })
  it('does not bring back an object that was in the pages just read and is gone', () => {
    const r = mergeStoppedList([o('p1'), o('p3')], [o('p1'), o('p2'), o('p3'), o('p4')])
    expect(r.items.map((x) => x.metadata.name)).toEqual(['p1', 'p3', 'p4'])
    expect(r.kept).toBe(1)
  })
  it('keeps every earlier object when nothing was read before the stop', () => {
    expect(mergeStoppedList([], [o('p1'), o('p2')]).kept).toBe(2)
  })
})

describe('the order of a list that stopped on a later page', () => {
  const at = (namespace: string, name: string) => ({ metadata: { namespace, name } })
  const names = (r: { items: ReturnType<typeof at>[] }) => r.items.map((x) => `${x.metadata.namespace}/${x.metadata.name}`)
  it('is the text of namespace/name as the API server lists it: monitoring-alpha comes before monitoring', () => {
    // stopped in monitoring-alpha: what was not read yet is the rest of it and monitoring, not an object before the stop
    const earlier = [at('monitoring-alpha', 'a'), at('monitoring-alpha', 'z'), at('monitoring', 'm')]
    expect(names(mergeStoppedList([at('monitoring-alpha', 'a')], earlier))).toEqual(['monitoring-alpha/a', 'monitoring-alpha/z', 'monitoring/m'])
    // stopped in monitoring: monitoring-alpha lies before the stop, so an object of it that was not read again is gone
    expect(names(mergeStoppedList([at('monitoring', 'm')], earlier))).toEqual(['monitoring/m'])
  })
  it('is the grant\'s own order for a grant limited to namespaces, whatever the text order is', () => {
    const grant = ['zeta', 'alpha']
    const earlier = [at('zeta', 'a'), at('zeta', 'b'), at('alpha', 'a')]
    expect(names(mergeStoppedList([at('zeta', 'a')], earlier, grant))).toEqual(['zeta/a', 'zeta/b', 'alpha/a'])
    expect(names(mergeStoppedList([at('alpha', 'a')], earlier, grant))).toEqual(['alpha/a'])
  })
})
