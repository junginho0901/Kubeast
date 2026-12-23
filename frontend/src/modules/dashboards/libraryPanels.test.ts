import { describe, expect, it, vi } from 'vitest'

import { dashboardLayer } from './dashboardLayer'
import { asLinks, contentOf, contentToKeep, inUseCount, linkedPanels, saveToLibrary, unlinked } from './libraryPanels'
import type { Dashboard, Panel } from './model'

// Library panels as the page sees them: which panels of a dashboard are linked, what unlinking leaves, and what the
// floating chat is told about them.

const ID = '00000000-0000-4000-8000-000000000001'
const LIB = '00000000-0000-4000-8000-0000000000aa'

function doc(panels: Record<string, Panel>): Pick<Dashboard, 'spec'> {
  return { spec: { panels } } as unknown as Pick<Dashboard, 'spec'>
}

const linked = { kind: 'timeseries', title: 'CPU', libraryPanel: { id: LIB, name: 'CPU by pod', version: 3, uses: 2 } } as unknown as Panel
const plain = { kind: 'stat', title: 'Pods' } as unknown as Panel

describe('the panels of a dashboard that are library panels', () => {
  it('lists only the linked ones, by key, with the name and the use count the service gave', () => {
    expect(linkedPanels(doc({ b: linked, a: plain, c: { ...linked, libraryPanel: { id: LIB, missing: true } } as unknown as Panel }))).toEqual([
      { key: 'b', id: LIB, name: 'CPU by pod', uses: 2, missing: false },
      { key: 'c', id: LIB, name: '', uses: 0, missing: true },
    ])
    expect(linkedPanels(doc({ a: plain }))).toEqual([])
  })

  it('unlinking keeps the content and drops the link', () => {
    const out = unlinked(linked)
    expect(out).not.toHaveProperty('libraryPanel')
    expect(out).toMatchObject({ kind: 'timeseries', title: 'CPU' })
  })

  it('reads the in-use refusal of a delete as a count', () => {
    expect(inUseCount(new Error('boom'))).toBeNull()
    expect(inUseCount(undefined)).toBeNull()
    expect(inUseCount({ response: { status: 409, data: { uses: 3 } } })).toBe(3)
    expect(inUseCount({ response: { status: 500, data: { uses: 3 } } })).toBeNull()
  })

  it('what the library keeps is the content, not the dashboard\'s link, repeat or show rule', () => {
    const out = contentOf({ ...linked, repeat: { variable: 'pod' }, show: { variable: 'x' } } as unknown as Panel)
    expect(out).toEqual({ kind: 'timeseries', title: 'CPU' })
  })
})

describe('what the floating chat is told of them', () => {
  const base = { id: ID, title: 'Web', cluster: 'c1', from: 'now-1h', to: 'now', panels: 2, state: 'shown' as const }

  it('names each library panel and how many dashboards use it', () => {
    const layer = dashboardLayer({ ...base, libraryPanels: linkedPanels(doc({ b: linked, a: plain })) }, {})
    expect(layer.summary).toContain('1 library panels (CPU by pod used by 2)')
    expect(layer.data).toMatchObject({ library_panels: [{ panel: 'b', library: 'CPU by pod', used_by_dashboards: 2 }] })
  })

  it('says nothing of them when there are none', () => {
    const layer = dashboardLayer(base, {})
    expect(layer.summary).not.toContain('library')
    expect(layer.data).not.toHaveProperty('library_panels')
  })
})

describe('what a save sends of a linked panel', () => {
  const big = { kind: 'text', title: 'notes', options: { content: 'x'.repeat(400_000) }, libraryPanel: { id: LIB, name: 'notes', version: 4, uses: 3 }, repeat: { variable: 'ns' } } as unknown as Panel
  const filled = { spec: { time: { from: 'now-6h', to: 'now' }, panels: { a: big, b: big, c: big, own: plain }, layout: { items: [] } } } as unknown as Dashboard

  it('is the link alone, so a read of three big panels saves back well under a save\'s size', () => {
    const sent = asLinks(filled)
    expect(sent.spec.panels.a).toEqual({ kind: 'text', libraryPanel: { id: LIB, version: 4 }, repeat: { variable: 'ns' } })
    expect(sent.spec.panels.own).toBe(plain)
    expect(JSON.stringify(filled).length).toBeGreaterThan(1_200_000)
    expect(JSON.stringify(sent).length).toBeLessThan(2_000)
  })

  it('leaves a dashboard with no linked panel as it is', () => {
    const d = { spec: { panels: { own: plain } } } as unknown as Dashboard
    expect(asLinks(d)).toBe(d)
  })
})

describe('"save to the library panel"', () => {
  const current = { id: LIB, name: 'n', folder: '', cluster: 'c1', visibility: 'shared', version: 7, uses: 1, panel: plain, owner_user_id: 'u' }
  it('saves at the version the panel was opened at, not the latest, so another person\'s change is a 409', async () => {
    const api = { get: vi.fn(async () => current), update: vi.fn(async () => ({ ...current, version: 8 })) }
    await saveToLibrary(api as never, { id: LIB, version: 3 }, plain)
    expect(api.update).toHaveBeenCalledWith(LIB, expect.objectContaining({ version: 3 }))
  })
  it('never saves over a library panel whose content was not read (tooLarge, missing)', async () => {
    const api = { get: vi.fn(async () => current), update: vi.fn(async () => current) }
    await expect(saveToLibrary(api as never, { id: LIB, version: 3, tooLarge: true }, plain)).rejects.toThrow()
    await expect(saveToLibrary(api as never, { id: LIB, missing: true }, plain)).rejects.toThrow()
    expect(api.update).not.toHaveBeenCalled()
  })
  it('unlinks a tooLarge link with the content read from the library panel, and a link that holds its content with none to read', async () => {
    const api = { get: vi.fn(async () => ({ ...current, panel: { ...plain, title: 'Pods', libraryPanel: { id: LIB } } })) }
    expect(await contentToKeep(api as never, { id: LIB, tooLarge: true })).toEqual({ kind: 'stat', title: 'Pods' })
    expect(await contentToKeep(api as never, { id: LIB, version: 2 })).toBeNull()
    expect(api.get).toHaveBeenCalledTimes(1)
    const failing = { get: vi.fn(async () => { throw new Error('forbidden') }) }
    await expect(contentToKeep(failing as never, { id: LIB, tooLarge: true })).rejects.toThrow('forbidden')
  })
  it('falls back to the current version only for a link that holds none', async () => {
    const api = { get: vi.fn(async () => current), update: vi.fn(async () => current) }
    await saveToLibrary(api as never, { id: LIB }, plain)
    expect(api.update).toHaveBeenCalledWith(LIB, expect.objectContaining({ version: 7 }))
  })
})
