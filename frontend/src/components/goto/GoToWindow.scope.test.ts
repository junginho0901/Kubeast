import { afterEach, describe, expect, it, vi } from 'vitest'

// "No pod" in the Go to window is about the pods the person may view, and says so.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string; group?: string }) => o?.defaultValue?.replace('{{group}}', o.group ?? '') ?? key }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a', setCurrentCluster: () => {} }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/components/ui/Dialog', () => ({ DialogOverlay: ({ children }: { children?: unknown }) => children }))
vi.mock('@/components/ui/DialogSurface', () => ({ DialogSurface: ({ children }: { children?: unknown }) => children }))
vi.mock('./podSearch', () => ({ readPods: async () => [] }))

import en from '@/i18n/locales/en.json'
import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import GoToWindow from './GoToWindow'
import { POD_WAIT_MS } from './sources'

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

describe('Go to window without a matching pod', () => {
  it('says it looked among the pods the person may view', async () => {
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(GoToWindow, { screens: [], moduleSources: [], onClose: () => {} })))
    const input = mounted.find('goto-input')
    await mounted.change(input, 'zz')
    await act(async () => { await new Promise((r) => setTimeout(r, POD_WAIT_MS + 50)) })
    await mounted.settle()
    const said = mounted.find('goto-note-pods')?.textContent ?? ''
    expect(said).toContain('you may view')
    expect(en.goto.noPod).toBe(said)
  })
})

describe('Go to window with a module whose list cannot be read', () => {
  it.each([
    ['its file', new TypeError('Failed to fetch dynamically imported module: https://x/assets/goTo-1.js'), en.goto.listFailed.replace('{{group}}', 'Dashboards')],
    ['a cut connection', new AxiosError('Network Error', 'ERR_NETWORK'), 'Network Error'],
    ['a time out', new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED'), 'timeout of 30000ms exceeded'],
    ['an answer of the server', new AxiosError('500', 'ERR_BAD_RESPONSE', undefined, null, { status: 500, data: { detail: 'the store is down' } } as never), 'the store is down'],
  ])('says it for %s', async (_, error, words) => {
    const source = { module: 'm', group: 'Dashboards', permission: 'p', load: () => Promise.reject(error) }
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(GoToWindow, { screens: [], moduleSources: [source], onClose: () => {} })))
    await mounted.change(mounted.find('goto-input'), 'z')
    for (let i = 0; i < 5; i++) await mounted.settle()
    expect(mounted.find('goto-note-module:m')?.textContent).toBe(words)
  })
})
