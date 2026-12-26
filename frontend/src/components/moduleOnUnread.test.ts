import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'

import ModuleOn from '@/modules/ModuleOn'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import { PageContextProvider } from '@/components/PageContextProvider'
import { appQueryClient } from '@/services/refusedDown'
import { mount } from '@/testing/renderTest'

// A features read that keeps failing, with the app's own query client: the address says so, and the server is asked no
// more than the one read and its one retry. A line that read the features itself would ask again each time it showed.

const server = vi.hoisted(() => ({ asked: 0 }))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  const getClusterFeatures = () => {
    server.asked += 1
    return Promise.reject(Object.assign(new Error('503'), { isAxiosError: true, response: { status: 503, data: { detail: 'starting' } } }))
  }
  return { ...real, api: { ...real.api, getClusterFeatures } }
})
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, listClusters: async () => [{ id: 'self', display_name: 'self' }] } }
})

it('asks twice and then stands saying it could not read, and a Retry asks twice more', async () => {
  const client = appQueryClient()
  client.setQueryData(['clusters-accessible'], [{ id: 'self', display_name: 'self' }])
  const page = await mount(createElement(MemoryRouter, { initialEntries: ['/dashboards?cluster=self'] },
    createElement(PageContextProvider, null, createElement(QueryClientProvider, { client }, createElement(ClusterProvider, null,
      createElement('main', null, createElement(ModuleOn, { name: 'dashboards', off: createElement('p', null, 'off'), children: createElement('p', null, 'the page') })))))))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
  await wait(4000)
  expect(server.asked).toBe(2)
  expect(page.find('modules-unread')).toBeTruthy()
  const retry = page.find('modules-unread-retry')!
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await page.click(retry)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  await wait(4000)
  expect(server.asked).toBe(4)
  expect(page.find('modules-unread')).toBeTruthy()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await page.unmount()
  client.clear()
}, 30_000)
