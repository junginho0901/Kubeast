import { describe, expect, it, vi } from 'vitest'
import { client } from '@/services/api/client'
import type { ObsSources } from '@/utils/obsSources'
import { NAMESPACE_BYTES_MAX, otherSignals, queryScope, readNamespaceList } from './queryScope'

const obs = (over: Record<string, unknown> = {}) =>
  ({ write: 'on', metrics: { state: 'on' }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'namespace' } }, traces: { state: 'off', readable: true }, ...over }) as unknown as ObsSources

describe('the other kinds of data that can be asked for', () => {
  it('lists them beside the store\'s own', () => {
    expect(otherSignals(obs(), 'prometheus')).toEqual(['logs'])
  })

  it('says nothing while a state or the permission to ask is not known', () => {
    expect(otherSignals(obs({ logs: { state: 'unknown', stores: [] } }), 'prometheus')).toBeUndefined()
    expect(otherSignals(obs({ write: 'unknown' }), 'prometheus')).toBeUndefined()
  })
})

describe('the namespace list that is read and sent', () => {
  const names = (n: number, length: number) => Array.from({ length: n }, (_, i) => ({ name: `${i}-`.padEnd(length, 'n') }))

  it('sends no more bytes of names than the cap, and says the list was cut', async () => {
    const rows = names(400, 60)
    const scope = await queryScope({ getQueryData: () => rows as never, fetchQuery: (async () => rows) as never }, 'c1', obs(), 'prometheus')
    expect(scope.namespaces!.length).toBeLessThan(400)
    expect(new TextEncoder().encode(JSON.stringify(scope.namespaces)).length).toBeLessThanOrEqual(NAMESPACE_BYTES_MAX + 2)
    expect(scope.namespaces_truncated).toBe(true)
  })

  it('asks for names only', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: [] })
    await readNamespaceList({ getQueryData: () => undefined, fetchQuery: ((q: { queryFn: () => unknown }) => q.queryFn()) as never }, 'c1')
    expect(get.mock.calls.map((c) => (c[1] as { params: unknown }).params)).toEqual([{ cluster: 'c1', names_only: 1 }])
    get.mockRestore()
  })

  it('reads again a list a screen has held for a minute or more', async () => {
    const held = { getQueryData: () => [{ name: 'old' }] as never, fetchQuery: (async () => [{ name: 'new' }]) as never }
    const at = (age: number) => readNamespaceList({ ...held, getQueryState: (() => ({ dataUpdatedAt: Date.now() - age })) as never }, 'c1')
    expect(await at(59_000)).toEqual(['old'])
    expect(await at(61_000)).toEqual(['new'])
  })
})
