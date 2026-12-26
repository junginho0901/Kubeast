import { createElement, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { ResourceDetailContext } from '@/components/ResourceDetailContext'
import ResourceDetailDrawer from '@/components/ResourceDetailDrawer'
import { ConfirmContext } from '@/services/confirm'
import { parseResourceLink } from '@/utils/resourceLink'
import CustomResourceInstances from './custom-resources/CustomResourceInstances'
import Policies from './gateway/Policies'
import { IssuesModal } from './dashboard/modals/IssuesModal'

// The links the Custom Resources and Gateway Policies lists and a custom resource's drawer give the chat name the object
// by its Kind and API version.

type Layer = { source?: string; data?: { _link?: string; visible_items?: Array<{ _link?: string }> } } | null
const told = vi.hoisted(() => [] as unknown[])
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: unknown) => { told.push(layer) } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))

const item = { kind: 'Certificate', group: 'cert-manager.io', version: 'v1', plural: 'certificates', name: 'web', namespace: 'shop', crd_name: 'certificates.cert-manager.io', scope: 'Namespaced', targets: [] }
const certificate = { kind: 'Certificate', name: 'web', namespace: 'shop', apiVersion: 'cert-manager.io/v1' }

function draw(el: ReactElement, key?: unknown[], data?: unknown): Layer[] {
  const client = new QueryClient()
  if (key) client.setQueryData(key, data)
  told.length = 0
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, el)))
  return told as Layer[]
}
const first = (layers: Layer[]) => parseResourceLink(layers.flatMap((l) => [l?.data?._link, ...(l?.data?.visible_items ?? []).map((i) => i._link)]).find(Boolean) ?? '')

describe('the chat links of custom resources', () => {
  it('of the Custom Resources list', () => {
    expect(first(draw(createElement(CustomResourceInstances), ['custom-resources', 'instances'], { items: [item] }))).toEqual(certificate)
  })

  it('of the Gateway Policies list', () => {
    expect(first(draw(createElement(Policies), ['gateway', 'policies'], { items: [item], kinds: [] }))).toEqual(certificate)
  })

  it('of the issue list', () => {
    const issue = { kind: 'Certificate', name: 'web', namespace: 'shop', apiVersion: 'cert-manager.io/v1', severity: 'warning', title: 't' }
    const none = () => {}
    const layers = draw(createElement(IssuesModal, {
      open: true, onClose: none, includeRestartHistory: false, setIncludeRestartHistory: none, windowMinutes: null, setWindowMinutes: none, defaultWindowMinutes: 60,
      searchQuery: '', setSearchQuery: none, isLoading: false, sortedIssues: [issue] as never, issuesByKind: {} as never, kinds: [],
      issuesSummary: { total: 1, critical: 0, warning: 1, info: 0, all: 1 }, onOpenIssue: none,
    }))
    expect(first(layers.filter((l) => l?.source === 'IssuesModal'))).toEqual(certificate)
  })

  it('of the drawer', () => {
    const target = { kind: 'CustomResourceInstance', name: 'web', namespace: 'shop', rawJson: { kind: 'Certificate', group: 'cert-manager.io', version: 'v1' } }
    const layers = draw(createElement(ConfirmContext.Provider, { value: async () => true },
      createElement(ResourceDetailContext.Provider, { value: { target, open: () => {}, close: () => {}, goBack: () => {}, canGoBack: false } },
        createElement(ResourceDetailDrawer, { tabs: [] }))))
    expect(first(layers.filter((l) => l?.source === 'ResourceDetailDrawer'))).toEqual(certificate)
  })
})
