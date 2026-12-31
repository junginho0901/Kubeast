import { afterEach, describe, expect, it, vi } from 'vitest'

// A library item's Transfer: drawn where the service says so, sent to the item's own route, a refusal shown.

const seen = vi.hoisted(() => ({ writes: [] as string[], refuse: false }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (p: { children?: unknown; footer?: unknown }) => [p.children ?? null, p.footer ?? null] }))
vi.mock('@/services/api/client', () => ({
  client: {
    get: async () => ({ data: { people: [{ id: 'u9', name: 'New', email: '' }] } }),
    put: async (url: string, body: { owner_user_id: string }) => {
      seen.writes.push(`PUT ${url} ${body.owner_user_id}`)
      if (seen.refuse) throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'not yours' } } })
      return { data: { owner: { id: 'u9', name: 'New', email: '' }, name: 'cpu' } }
    },
  },
}))

import { createElement, Fragment, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import LibraryTransfer from './LibraryTransfer'
import { mount, type Mounted } from './renderTest'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { writes: [], refuse: false })
})

async function open(row: { id: string; name: string; can_transfer?: boolean }) {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(LibraryTransfer, { kind: 'library-panels', row })))
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const give = async (m: Mounted) => {
  await press(m, 'library-transfer')
  await m.change(m.find('person-search'), 'new')
  await press(m, 'person-search-go')
  await press(m, 'person-found-u9')
  await press(m, 'transfer-confirm')
  await m.settle()
}

describe('a library item\'s Transfer', () => {
  it('is not drawn where the service does not offer it', async () => {
    expect((await open({ id: 'l1', name: 'cpu' })).find('library-transfer')).toBeNull()
    await mounted!.unmount()
    expect((await open({ id: 'l1', name: 'cpu', can_transfer: false })).find('library-transfer')).toBeNull()
  })

  it('writes to the item\'s own route and shows a refusal in the service\'s words', async () => {
    seen.refuse = true
    const m = await open({ id: 'l1', name: 'cpu', can_transfer: true })
    await give(m)
    expect(seen.writes).toEqual(['PUT /dashboards/library-panels/l1/owner u9'])
    expect(m.find('transfer-result-l1')?.textContent).toContain('not yours')
  })

  it('keeps the results when the row says no more, and reads the lists again only once the window goes', async () => {
    const client = new QueryClient()
    const read = vi.spyOn(client, 'invalidateQueries')
    // what a later read of the row answers, and the screen being left
    function Row() {
      const [state, setState] = useState<'mine' | 'given' | 'left'>('mine')
      return createElement(Fragment, null,
        createElement('button', { 'data-testid': 'row-given', onClick: () => setState('given') }),
        createElement('button', { 'data-testid': 'row-left', onClick: () => setState('left') }),
        state === 'left' ? null : createElement(LibraryTransfer, { kind: 'library-panels', row: { id: 'l1', name: 'cpu', can_transfer: state === 'mine' } }))
    }
    mounted = await mount(createElement(QueryClientProvider, { client }, createElement(Row)))
    await give(mounted)
    await press(mounted, 'row-given')
    expect(mounted.find('transfer-result-l1')).not.toBeNull()
    expect(mounted.find('library-transfer')).toBeNull()
    expect(read).not.toHaveBeenCalled()
    await press(mounted, 'row-left')
    expect(read).toHaveBeenCalled()
  })
})
