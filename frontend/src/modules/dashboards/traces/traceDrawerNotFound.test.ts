import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, type Mounted } from '../renderTest'
import { TraceView } from './TraceDrawer'

// The trace drawer says "not found" only for the store's own answer: a 404 about the store itself shows as a failed read.

const seen = vi.hoisted(() => ({ detail: '' }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('../api', () => ({ queryApi: { trace: async () => { throw Object.assign(new Error('x'), { response: { status: 404, data: { detail: seen.detail } } }) } } }))

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

async function drawn(detail: string) {
  seen.detail = detail
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(TraceView, { cluster: 'kind-a', traceId: 'ab12' }))))
  await mounted.settle()
  return mounted
}

describe('the trace drawer on a 404', () => {
  it('says the trace is not found when the store answered so', async () => {
    const m = await drawn('trace not found')
    expect(m.find('trace-view-not-found')).not.toBeNull()
  })

  it('says the failure when the 404 is about the store', async () => {
    const m = await drawn('trace store "gone" is not registered on this cluster (it has: main)')
    expect(m.find('trace-view-not-found')).toBeNull()
    expect(m.find('trace-view-error')).not.toBeNull()
  })
})
