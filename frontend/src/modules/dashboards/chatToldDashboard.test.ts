import { afterEach, describe, expect, it, vi } from 'vitest'

// What the floating chat is told of the "Why is it empty?" verdict and of address values the variables bar dropped.

const get = vi.hoisted(() => vi.fn())
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./api', () => ({ queryApi: { labels: vi.fn() }, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('@/services/api/client', () => ({ client: { get } }))

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from './renderTest'
import { createNoticeStore, NoticeContext } from './screenNotices'
import VariablesBar from './VariablesBar'
import WhyEmpty from './WhyEmpty'
import { byTestId, propsOf, type FakeNode } from './panels/fakeDom'
import type { ResolvedVariable } from './variableState'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('the chat', () => {
  it('is told the verdict of "Why is it empty?"', async () => {
    get.mockResolvedValue({ data: { available: true, targets: [{ job: 'api', instance: 'a:1', health: 'down', last_error: 'refused' }] } })
    const store = createNoticeStore()
    mounted = await mount(createElement(NoticeContext.Provider, { value: store }, createElement(QueryClientProvider, { client: new QueryClient() }, createElement(WhyEmpty, { cluster: 'c1', exprs: ['up{job="api"}'] }))))
    const container = (mounted as unknown as { container: FakeNode }).container
    await act(async () => { propsOf(byTestId(container, 'why-empty-ask')!).onClick?.({}) })
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(store.snapshot()['why-empty:c1']).toEqual({ why: 'down', down: 1, jobs: ['api'] })
  })

  it('is told which variables did not take the address\'s value, by name', async () => {
    const v = { name: 'pod', label: 'pod', kind: 'query', hide: 2, multi: false, includeAll: false, options: [{ text: 'web-0', value: 'web-0' }], value: ['web-0'], text: ['web-0'], dropped: { from: 'address', values: ['web-1'] } } as unknown as ResolvedVariable
    const store = createNoticeStore()
    mounted = await mount(createElement(NoticeContext.Provider, { value: store }, createElement(VariablesBar, { variables: [v], onChange: () => undefined })))
    expect(store.snapshot()['variables-dropped']).toEqual({ not_in_list: ['pod'] })
  })
})
