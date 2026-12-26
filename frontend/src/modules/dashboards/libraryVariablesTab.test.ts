import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ deleted: [] as string[], asked: 0, grants: { '*': ['*'] } as Record<string, string[]> }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, v?: { count?: number }) => (v?.count === undefined ? key : `${key}:${v.count}`) }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ permissions_matrix: seen.grants }) } }))
vi.mock('@/components/TableEmptyRow', () => ({ TableEmptyRow: () => null }))
vi.mock('@/services/api/client', () => ({
  client: {
    get: async () => ({ data: { items: [{ id: 'lib1', name: 'ns', kind: 'custom', folder: '', cluster: '*', visibility: 'shared', uses: 2, updated_at: '2026-12-01T00:00:00Z' }], more: false } }),
    delete: async (url: string) => {
      seen.deleted.push(url)
      throw Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'in use', uses: 2 } } })
    },
  },
}))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import { ConfirmContext } from '@/services/confirm'
import LibraryVariablesTab from './LibraryVariablesTab'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.deleted = []
  seen.grants = { '*': ['*'] }
})

async function tab() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null,
    createElement(ConfirmContext.Provider, { value: async () => { seen.asked++; return true } }, createElement(LibraryVariablesTab)))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}

describe('deleting a library variable', () => {
  it('asks first, and says how many dashboards keep it when the service refuses', async () => {
    const m = await tab()
    await m.click(m.find('library-variables-delete'))
    await m.settle()
    expect(seen.asked).toBe(1)
    expect(seen.deleted).toEqual(['/dashboards/library-variables/lib1'])
    expect(m.find('library-variables-error')?.textContent).toBe('dashboards.libraryVariables.inUse:2')
  })

  it('is not offered to a person without the write key on its cluster', async () => {
    seen.grants = { c1: ['resource.dashboard.read', 'resource.dashboard.write'] }
    const m = await tab()
    expect(m.find('library-variables-delete')).toBeNull()
  })
})
