import { mount, type Mounted } from '../testing/renderTest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, useState } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import RequireAuth from './RequireAuth'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/services/api', () => ({ api: { me: () => new Promise(() => {}) } }))

const REDIRECT = 'kubeast:redirect-after-login'
const kept: Record<string, string> = {}
Object.assign(window, {
  sessionStorage: {
    getItem: (k: string) => kept[k] ?? null,
    setItem: (k: string, v: string) => { kept[k] = v },
    removeItem: (k: string) => { delete kept[k] },
  },
})

const user = (id: string) => ({ id, permissions_matrix: {}, token_ttl_minutes: 0 })

// a page that keeps what it read when it was first drawn, as the screens with lists do
let drawn = 0
function Page() {
  const [n] = useState(() => ++drawn)
  return createElement('main', { 'data-testid': 'page' }, `drawing ${n}`)
}

function client(state: { data?: unknown; error?: unknown }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retryOnMount: false, refetchOnMount: false } } })
  const query = qc.getQueryCache().build(qc, { queryKey: ['me'] })
  query.setState({
    ...query.state,
    data: state.data,
    dataUpdatedAt: state.data === undefined ? 0 : Date.now(),
    status: state.error ? 'error' : 'success',
    error: (state.error ?? null) as Error | null,
  })
  return qc
}

const tree = (qc: QueryClient) =>
  createElement(MemoryRouter, { initialEntries: ['/explore?q=up'] },
    createElement(QueryClientProvider, { client: qc },
      createElement(Routes, null,
        createElement(Route, { path: '/login', element: createElement('p', null, 'sign in') }),
        createElement(Route, { path: '/', element: createElement('p', null, 'home') }),
        createElement(Route, { path: '*', element: createElement(RequireAuth, null, createElement(Page)) }))))

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  for (const k of Object.keys(kept)) delete kept[k]
  drawn = 0
})

describe('RequireAuth and whose page it is', () => {
  it('does not draw a page another person\'s session ended on, and draws the same person\'s', async () => {
    kept[REDIRECT] = JSON.stringify({ path: '/explore?q=up', owner: 'a' })
    mounted = await mount(tree(client({ data: user('b') })))
    expect(mounted.find('page')).toBeNull()
    expect(mounted.text()).toBe('home')
    await mounted.unmount()
    kept[REDIRECT] = JSON.stringify({ path: '/explore?q=up', owner: 'a' })
    mounted = await mount(tree(client({ data: user('a') })))
    expect(mounted.find('page')).not.toBeNull()
  })

  it('keeps whose page a 401 ended, from what the tab last read when this load read nobody', async () => {
    kept['kubeast:tab-person'] = 'a'
    mounted = await mount(tree(client({ error: { response: { status: 401 } } })))
    expect(JSON.parse(kept[REDIRECT])).toEqual({ path: '/explore?q=up', owner: 'a' })
  })

  it('draws the page anew for another person, and not for the same one read again', async () => {
    const qc = client({ data: user('a') })
    mounted = await mount(tree(qc))
    await act(async () => { qc.setQueryData(['me'], { ...user('a'), name: 'read again' }) })
    await mounted.settle()
    expect(mounted.text()).toContain('drawing 1')
    await act(async () => { qc.setQueryData(['me'], user('b')) })
    await mounted.settle()
    expect(mounted.text()).toContain('drawing 2')
  })
})
