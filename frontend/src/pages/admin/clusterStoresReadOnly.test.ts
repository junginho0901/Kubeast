import { createElement, type ReactNode } from 'react'
import { mount, type Mounted } from '@/testing/renderTest'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ClusterProvider } from '@/contexts/ClusterProvider'
import ClusterStores from './ClusterStores'

// the window's layer needs a real DOM to move focus into; the test reads what the window holds
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))

// The stores of a cluster are listed for admin.clusters.list; adding, changing, deleting and defaulting ask
// admin.clusters.update, so a person with the list alone sees them without buttons the server refuses.

const cluster = { id: 'c1', display_name: 'one' } as never
const items = [{ signal: 'logs', name: 'loki-a', kind: 'loki', url: 'http://x', is_default: false, auth: false }]

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

async function draw(perms: string[], rows: object[] = items) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['cluster-stores', 'c1'], { items: rows, maxPerSignal: 5 })
  qc.setQueryData(['me'], { permissions_matrix: { '*': perms } })
  mounted = await mount(createElement(MemoryRouter, null,
    createElement(QueryClientProvider, { client: qc }, createElement(ClusterProvider, null, createElement(ClusterStores, { cluster, onClose: () => undefined })))))
  await mounted.settle()
  return mounted
}

const BUTTONS = ['cluster-stores-add-logs', 'cluster-stores-add-traces', 'cluster-store-edit-logs/loki-a', 'cluster-store-delete-logs/loki-a', 'cluster-store-default-logs/loki-a']

const parca = { signal: 'profiles', name: 'p', kind: 'parca', url: 'http://parca:7070', cluster_value: 'c', is_default: true, auth: false }

describe('a Parca profile store in the Stores window', () => {
  it('names its kind on its line, and its form warns about the cluster label and asks for no Service', async () => {
    const m = await draw(['*'], [parca])
    expect(m.find('cluster-store-profiles/p')!.textContent).toContain('p · parca · http://parca:7070')
    expect(m.find('cluster-store-parca-note')).toBeNull()
    await m.click(m.find('cluster-store-edit-profiles/p'))
    expect(m.find('cluster-store-parca-note')).not.toBeNull()
    expect(m.find('cluster-store-url')).not.toBeNull()
    expect(m.find('cluster-store-service')).toBeNull()
  })
})

describe('the Stores window by permission', () => {
  it('shows the list alone without a button that changes anything', async () => {
    const m = await draw(['admin.clusters.list'])
    expect(m.find('cluster-store-logs/loki-a')).not.toBeNull()
    for (const id of BUTTONS) expect(m.find(id), id).toBeNull()
  })

  it('shows every button to one who may update clusters', async () => {
    for (const perms of [['admin.clusters.list', 'admin.clusters.update'], ['*']]) {
      const m = await draw(perms)
      for (const id of BUTTONS) expect(m.find(id), id).not.toBeNull()
      await m.unmount()
      mounted = null
    }
  })
})
