import { createElement, lazy, Suspense, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import ModuleOn from './ModuleOn'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import { PageContextProvider } from '@/components/PageContextProvider'
import type { ClusterFeatures } from '@/services/api'

// What an address of a module that is not always on draws (App.tsx puts its routes behind ModuleOn), for each answer
// of /cluster/features on the selected cluster "self": the page while the answer names the module, the page of an
// unknown address once an answer leaves it out, the loading line while there is none, the reason when the read failed.

type Answer = ClusterFeatures | 'pending' | 'failed'

function draw(answer: Answer, { name = 'dashboards', before, page }: { name?: string; before?: ClusterFeatures; page?: ReactElement } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  qc.setQueryData(['clusters-accessible'], [{ id: 'self', display_name: 'self' }, { id: 'other', display_name: 'other' }])
  if (before) qc.setQueryData(['cluster-features', 'other'], before)
  if (typeof answer === 'object') qc.setQueryData(['cluster-features', 'self'], answer)
  if (answer === 'failed') {
    const q = qc.getQueryCache().build(qc, { queryKey: ['cluster-features', 'self'] })
    q.setState({ ...q.state, status: 'error', error: new Error('Request failed with status code 500'), errorUpdatedAt: Date.now(), errorUpdateCount: 1, fetchFailureCount: 1 })
  }
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/dashboards?cluster=self'] },
    createElement(PageContextProvider, null,
      createElement(QueryClientProvider, { client: qc },
        createElement(ClusterProvider, null,
          createElement(ModuleOn, { name, off: createElement('p', null, 'not found'), children: page ?? createElement('p', null, 'the page') }))))))
  const found = [html.includes('<p>the page</p>') && 'page', html.includes('<p>not found</p>') && 'off', html.includes('data-testid="route-loading"') && 'waits',
    html.includes('data-testid="modules-unread"') && html.includes('Could not read which features are on: ') && 'unread']
    .filter(Boolean)
  return found.length === 1 ? found[0] as string : `drew ${JSON.stringify(found)} in ${html}`
}

const features = (enabled?: string[]): ClusterFeatures => ({ prometheus: { enabled: true }, ...(enabled ? { modules: { enabled } } : {}) })

describe('ModuleOn', () => {
  it('draws the page while the chart has the module on, and the unknown address once it says it is off', () => {
    expect([
      draw(features(['console', 'dashboards'])),
      draw(features(['console', 'deploy'])),
      draw(features(['console'])),
      draw(features(['console', 'dashboards']), { name: 'deploy' }),
    ]).toEqual(['page', 'off', 'off', 'off'])
  })

  it('reads a server that names no modules as console alone', () => {
    expect(draw(features())).toBe('off')
  })

  it('says a read that failed, which is not the module being off, and takes an answer held from before over it', () => {
    expect([
      draw('failed'),
      draw('failed', { before: features(['console', 'dashboards']) }),
      draw('failed', { before: features(['console']) }),
    ]).toEqual(['unread', 'page', 'off'])
  })

  it('waits while no answer is in, and takes the answer of a cluster asked before meanwhile', () => {
    expect([
      draw('pending'),
      draw('pending', { before: features(['console', 'dashboards']) }),
      draw('pending', { before: features(['console']) }),
    ]).toEqual(['waits', 'page', 'off'])
  })

  it('fetches no page of a module that is off or not yet known, and the page once it is on', () => {
    let fetched = 0
    const Page = lazy(() => {
      fetched += 1
      return new Promise<{ default: () => null }>(() => {})
    })
    const page = createElement(Suspense, { fallback: createElement('p', null, 'the page') }, createElement(Page))
    draw(features(['console']), { page })
    draw('pending', { page })
    draw('failed', { page })
    expect(fetched).toBe(0)
    draw(features(['console', 'dashboards']), { page })
    expect(fetched).toBe(1)
  })
})
