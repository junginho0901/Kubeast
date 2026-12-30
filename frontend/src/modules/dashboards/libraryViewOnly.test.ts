import { afterEach, describe, expect, it, vi } from 'vitest'

// "View only" on library panels and variables: who is offered "Others can" in the lists, the refusals, and what
// Settings says is still open to others.

const seen = vi.hoisted(() => ({ updates: [] as Array<{ id: string; body: Record<string, unknown> }>, refuse: false, manage: false, unread: false, closed: false, conflict: false, linked: null as null | { ready: boolean; closed?: string | null } }))
const panel = (id: string, facts: object) => ({ id, name: `panel ${id}`, folder: '', cluster: 'c1', kind: 'stat', visibility: 'shared', owner_user_id: 'u1', version: 3, uses: 1, updated_at: '2026-12-01T00:00:00Z', edit_access: 'inherit', can_edit: true, ...facts })
const rows = vi.hoisted(() => ({ panels: [] as object[], variables: [] as object[] }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./edit/VariableEditor', () => ({ default: (props: { linked: { ready: boolean; closed?: string | null } }) => { seen.linked = props.linked; return null } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write', ...(seen.manage ? ['resource.dashboard.manage'] : [])] } }) } }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('./libraryPanels', async (original) => ({
  ...(await original<typeof import('./libraryPanels')>()),
  libraryPanelsApi: {
    remove: async () => { throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } }) },
    list: async () => {
      if (seen.unread) throw new Error('down')
      return { items: rows.panels, more: false }
    },
    get: async (id: string) => ({ ...panel(id, { version: 4 }), panel: { kind: 'stat' } }),
    update: async (id: string, body: Record<string, unknown>) => {
      if (seen.conflict) throw Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'moved' } } })
      if (seen.refuse) throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } })
      seen.updates.push({ id, body })
    },
  },
}))
vi.mock('./libraryVariables', async (original) => ({
  ...(await original<typeof import('./libraryVariables')>()),
  libraryVariablesApi: {
    list: async () => ({ items: rows.variables, more: false }),
    get: async (id: string) => ({ ...panel(id, { version: 5, ...(seen.closed ? { edit_access: 'owner', can_edit: false } : {}) }), variable: { name: 'job', kind: 'custom' } }),
    update: async (id: string, body: Record<string, unknown>) => { seen.updates.push({ id, body }) },
    remove: async () => { throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } }) },
  },
}))

import { createElement, type ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { libraryClosed, linkOpenness } from './access'
import OpenLinks from './edit/OpenLinks'
import LibraryPicker from './edit/LibraryPicker'
import LibrarySection from './edit/LibrarySection'
import LinkedVariableEditor from './edit/LinkedVariableEditor'
import LibraryPanelsTab from './LibraryPanelsTab'
import LibraryVariablesTab from './LibraryVariablesTab'
import { mount, type Mounted } from './renderTest'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.updates = []
  seen.refuse = false
  seen.manage = false
  seen.unread = false
  seen.closed = false
  seen.conflict = false
  seen.linked = null
  rows.panels = []
  rows.variables = []
})

async function open(el: ReactElement) {
  mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, el)))
  await mounted.settle()
  await mounted.settle()
  return mounted
}

describe('a library item others may change', () => {
  it("is the owner's own open one, any of another person, or one not known", () => {
    const items = [
      { owner_user_id: 'u1', visibility: 'private', edit_access: 'inherit' as const },
      { owner_user_id: 'u1', visibility: 'shared', edit_access: 'owner' as const },
      { owner_user_id: 'u1', visibility: 'shared', edit_access: 'inherit' as const },
      { owner_user_id: 'u2', visibility: 'shared', edit_access: 'owner' as const },
      undefined,
    ]
    expect(items.map((i) => linkOpenness(i, 'u1'))).toEqual([null, null, 'own', 'other', 'unknown'])
  })

  it('is called "view only" only where its value says so', () => {
    expect([{ can_edit: false, edit_access: 'owner' as const }, { can_edit: false, edit_access: 'inherit' as const }, { can_edit: true, edit_access: 'owner' as const }, undefined].map(libraryClosed))
      .toEqual(['libraryAsk', 'libraryNoWrite', null, null])
  })

  const doc = {
    metadata: {}, spec: {
      panels: { a: { kind: 'stat', title: 'A', libraryPanel: { id: 'closed' } }, b: { kind: 'stat', title: 'B', libraryPanel: { id: 'open' } }, c: { kind: 'stat', title: 'C', libraryPanel: { id: 'gone' } } },
      variables: [{ name: 'job', kind: 'query', libraryVariable: { id: 'var' } }, { name: 'own', kind: 'custom' }],
    },
  }
  const links = (m: Mounted, group: string) => m.find(`settings-open-links-${group}`)?.textContent ?? ''

  it('is named under "View only" in Settings by what can be done about it, the closed one of the owner not', async () => {
    rows.panels = [panel('closed', { edit_access: 'owner' }), panel('open', {})]
    rows.variables = [panel('var', { owner_user_id: 'u2', edit_access: 'owner' })]
    const m = await open(createElement(OpenLinks, { doc: doc as never, owner: 'u1' }))
    expect(m.findAll((n) => n.attributes?.['data-testid'] === 'settings-open-link')).toHaveLength(3)
    expect(links(m, 'own')).toContain('"at":"B"')
    expect(links(m, 'own')).toContain('dashboards.viewOnly.linksUnlinkOwn')
    expect(links(m, 'other')).toContain('"at":"$job"')
    expect(links(m, 'other')).toContain('dashboards.viewOnly.linksUnlinkOthers')
    expect(links(m, 'unknown')).toContain('"at":"C"')
    expect(links(m, 'unknown')).not.toContain('linksUnlink')
  })

  it('says it could not check where a list is not read', async () => {
    seen.unread = true
    const m = await open(createElement(OpenLinks, { doc: doc as never, owner: 'u1' }))
    expect(m.find('settings-open-links-unread')).not.toBeNull()
  })
})

describe('"Others can" in the library lists', () => {
  it('is chosen by the owner, and saved with the content the panel holds now', async () => {
    rows.panels = [panel('p1', {})]
    const m = await open(createElement(LibraryPanelsTab))
    await m.click(m.find('library-access-view'))
    await m.settle()
    expect(seen.updates).toEqual([{ id: 'p1', body: expect.objectContaining({ edit_access: 'owner', version: 4, panel: { kind: 'stat' } }) }])
  })

  it('is a mark alone to another, and nothing where the server answers none', async () => {
    rows.panels = [panel('p1', { owner_user_id: 'u2', edit_access: 'owner', can_edit: false }), panel('p2', { edit_access: undefined, can_edit: undefined })]
    const m = await open(createElement(LibraryPanelsTab))
    expect(m.find('library-view-only')).not.toBeNull()
    expect(m.find('library-access')).toBeNull()
  })

  it('says a change refused because "view only" was turned on in the console\'s words', async () => {
    rows.panels = [panel('p1', {})]
    seen.refuse = true
    const m = await open(createElement(LibraryPanelsTab))
    await m.click(m.find('library-access-view'))
    await m.settle()
    expect(m.find('library-panels-error')?.textContent).toBe(`dashboards.library.failed ${JSON.stringify({ reason: 'dashboards.viewOnly.libraryAsk' })}`)
  })

  it('offers no delete of a variable closed to the person, and says a refused one', async () => {
    rows.variables = [panel('closed', { owner_user_id: 'u2', edit_access: 'owner', can_edit: false }), panel('open', { owner_user_id: 'u2' })]
    const m = await open(createElement(LibraryVariablesTab))
    const buttons = m.findAll((n) => n.attributes?.['data-testid'] === 'library-variables-delete')
    expect(buttons).toHaveLength(1)
    await m.click(buttons[0])
    await m.settle()
    expect(m.find('library-variables-error')?.textContent).toBe(`dashboards.library.failed ${JSON.stringify({ reason: 'dashboards.viewOnly.libraryDelete' })}`)
  })

  it("is not chosen by a writer on another person's open item, and is by an administrator", async () => {
    rows.panels = [panel('p1', { owner_user_id: 'u2' })]
    const m = await open(createElement(LibraryPanelsTab))
    expect(m.find('library-access')).toBeNull()
    await m.unmount()
    seen.manage = true
    const admin = await open(createElement(LibraryPanelsTab))
    expect(admin.find('library-access')).not.toBeNull()
  })

  it('is saved from the variables tab too', async () => {
    rows.variables = [panel('v1', {})]
    const m = await open(createElement(LibraryVariablesTab))
    await m.click(m.find('library-access-view'))
    await m.settle()
    expect(seen.updates).toEqual([{ id: 'v1', body: expect.objectContaining({ edit_access: 'owner', version: 5, variable: { kind: 'custom' } }) }])
  })
})

describe('the editor\'s library screens', () => {
  const buttons = (m: Mounted) => m.findAll((n) => n.attributes?.['data-testid'] === 'library-delete')

  it('offers no delete of a panel closed to the person in the picker, and says a refused one', async () => {
    rows.panels = [panel('closed', { owner_user_id: 'u2', edit_access: 'owner', can_edit: false }), panel('open', { owner_user_id: 'u2', uses: 0 })]
    const m = await open(createElement(LibraryPicker, { onPick: () => {}, onClose: () => {} }))
    expect(buttons(m)).toHaveLength(1)
    await m.click(buttons(m)[0])
    await m.settle()
    expect(m.find('library-error')?.textContent).toBe(`dashboards.library.failed ${JSON.stringify({ reason: 'dashboards.viewOnly.libraryDelete' })}`)
  })

  it('says a panel save refused because "view only" was turned on', async () => {
    seen.refuse = true
    const m = await open(createElement(LibrarySection, {
      link: { id: 'p1', name: 'Big', version: 3, uses: 5 }, written: { kind: 'stat', title: 'x' } as never, changed: true, cluster: 'c1', defaultName: 'n',
      onLink: () => {}, onUnlink: () => {}, onSaved: () => {},
    }))
    await m.click(m.find('library-save-changes'))
    await m.settle()
    expect(m.find('library-message')?.textContent).toBe('dashboards.viewOnly.libraryAsk')
  })
})

describe('wiring of the library refusals', () => {
  it('passes a closed linked variable to the editor as not ready, with the reason', async () => {
    seen.closed = true
    await open(createElement(LinkedVariableEditor, { variable: { name: 'job', kind: 'custom', libraryVariable: { id: 'v1' } } as never, otherNames: [], cluster: 'c1', onApply: () => {}, onClose: () => {} }))
    expect(seen.linked).toMatchObject({ ready: false, closed: 'libraryAsk' })
  })

  it("says a choice that another save overtook in the console's words", async () => {
    rows.panels = [panel('p1', {})]
    seen.conflict = true
    const m = await open(createElement(LibraryPanelsTab))
    await m.click(m.find('library-access-view'))
    await m.settle()
    expect(m.find('library-panels-error')?.textContent).toBe(`dashboards.library.failed ${JSON.stringify({ reason: 'dashboards.viewOnly.libraryMoved' })}`)
  })
})
