// A place table that cannot be read: one try per answer, said on the screen, and no reload of the page. The country
// table's chunk throws here; vi.resetModules gives each test its own tables.

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { PanelResult } from '../panels/common'

vi.mock('./places/countries', () => { throw new Error('the chunk is gone') })
// the two airport chunks fail one after the other: the second waits until the test lets it
const second = vi.hoisted(() => ({ release: () => {}, gate: Promise.resolve() }))
vi.mock('./places/airports', () => { throw new Error('the chunk is gone') })
vi.mock('./places/airports2', async () => {
  await second.gate
  throw new Error('the chunk is gone')
})

// what each quiet import was rejected with
const thrown = vi.hoisted(() => [] as unknown[])
vi.mock('../../../utils/quietImport', async (original) => {
  const real = await original<typeof import('../../../utils/quietImport')>()
  return { ...real, quietImport: (load: () => Promise<unknown>) => real.quietImport(load).catch((e: unknown) => { thrown.push(e); throw e }) }
})

const frames = [{ refId: 'A', name: 'x', labels: { cc: 'KR' }, times: [1], values: [1] }]
const answer = (readAt: number): PanelResult => ({ frames: [...frames], readKey: String(readAt) }) as unknown as PanelResult
const steps = [{ id: 'fieldLookup', options: { lookupField: 'cc' } }]
// a table panel's Format: Table query, so that the labels are columns
const queries = [{ refId: 'A', expr: 'x', ext: { format: 'table' } }] as never
const drawn = (index: typeof import('./index'), readAt: number, transforms: { id: string; options: Record<string, unknown> }[] = steps) => index.transformResult(answer(readAt), transforms, 'table', queries)

beforeEach(() => {
  vi.resetModules()
  thrown.length = 0
  // a tab that has not reloaded yet (utils/quietImport)
  vi.stubGlobal('window', { sessionStorage: { getItem: () => null, setItem: () => {} } })
  vi.stubGlobal('document', { querySelector: () => null })
})

const fresh = async () => ({ index: await import('./index'), places: await import('./places'), quiet: await import('../../../utils/quietImport') })
const settled = () => new Promise((r) => setTimeout(r, 20))

describe('a table that cannot be read', () => {
  it('is tried once per answer, however often the panel draws', async () => {
    const { index, places } = await fresh()
    const readAt = Date.now() - 1000
    expect(drawn(index, readAt).run?.waiting).toEqual(['countries'])
    await settled()
    expect(places.placesVersion()).toBe(1)
    // the frames array is new at each draw: that must not start another load
    for (let i = 0; i < 20; i++) {
      const got = drawn(index, readAt)
      expect(got.run?.waiting).toBeUndefined()
      expect(got.run?.why?.map((w) => w.reason)).toEqual(['tableFailed'])
    }
    await settled()
    expect(places.placesVersion()).toBe(1)
    // a second panel with an older answer does not ask either
    expect(drawn(index, readAt - 500).run?.waiting).toBeUndefined()
    // the next refresh asks once
    const later = Date.now() + 1000
    expect(drawn(index, later).run?.waiting).toEqual(['countries'])
    await settled()
    expect(places.placesVersion()).toBe(2)
  })

  it('does not reload the page', async () => {
    const { places, quiet } = await fresh()
    const reload = vi.fn()
    await places.loadPlaces(['countries'])
    expect(thrown).toHaveLength(1)
    quiet.onPreloadError(thrown[0], reload)
    await settled()
    expect(reload).not.toHaveBeenCalled()
    // any other chunk that fails still reloads
    quiet.onPreloadError(new Error('another chunk'), reload)
    await settled()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload the page while the other chunk of a table is still on its way', async () => {
    second.gate = new Promise<void>((done) => { second.release = done })
    const { places, quiet } = await fresh()
    const reload = vi.fn()
    // settles with the first failure
    await places.loadPlaces(['airports'])
    expect(thrown).toHaveLength(1)
    second.release()
    await settled()
    expect(thrown).toHaveLength(2)
    for (const e of thrown) quiet.onPreloadError(e, reload)
    await settled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('is not asked for at all by a panel with nothing that needs it', async () => {
    const { index, places } = await fresh()
    drawn(index, 1, [])
    expect(drawn(index, 1, [{ id: 'limit', options: { limitField: 1 } }]).run?.ran).toEqual(['limit'])
    await settled()
    expect(places.placesVersion()).toBe(0)
  })
})
