import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { parseResourceLink } from '@/utils/resourceLink'
import { searchLayer } from '@/components/search/searchShown'
import CustomResourceInstanceInfo from './CustomResourceInstanceInfo'

// What the chat is told of a custom resource's window and of a search's results: a link that names the object by its
// Kind and API version, so a Kind the console has too (Knative's Service) does not open the core one.

const told = vi.hoisted(() => [] as Array<{ data?: { _link?: string } } | null>)
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: { data?: { _link?: string } } | null) => { told.push(layer) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const knative = { kind: 'Service', name: 'web', namespace: 'shop', apiVersion: 'serving.knative.dev/v1' }

describe("a custom resource's chat link", () => {
  it('is named by its group and version in its window', () => {
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null,
      createElement(CustomResourceInstanceInfo, { name: 'web', namespace: 'shop', rawJson: { kind: 'Service', group: 'serving.knative.dev', version: 'v1', crd_name: 'services.serving.knative.dev' } }))))
    expect(parseResourceLink(told.map((l) => l?.data?._link).find(Boolean) ?? '')).toEqual(knative)
  })

  it('carries the version of a search result that has a group, and none for a core one', () => {
    const results = [['serving.knative.dev/v1', 'web'], ['v1', 'core']].map(([apiVersion, name]) => ({ kind: 'Service', name, namespace: 'shop', raw: { apiVersion } }))
    const read = { items: [{}] }
    const layer = searchLayer({ query: 'q', over: read, namespace: '', types: [], results: results as never, timeMs: 1 }, 'q', { namespace: '', types: [], read }) as { data: { top_results: Array<{ _link: string }> } }
    expect(layer.data.top_results.map((r) => parseResourceLink(r._link)?.apiVersion)).toEqual(['serving.knative.dev/v1', undefined])
  })
})
