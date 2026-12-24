import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('../PanelFrame', () => ({ default: ({ panel }: { panel: { queries?: { expr?: string }[] } }) => createElement('i', { 'data-expr': panel.queries?.[0]?.expr }) }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import RelatedPanels from './RelatedPanels'
import { describedAddresses } from './related'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (client: QueryClient, el: ReactElement) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, el)))
const node = { kind: 'Node', name: 'n1', cluster: 'c' }

describe("a Node's related panels find the address", () => {
  it('in the describe answer the Info tab reads (same key, no read of its own when cached)', () => {
    expect(describedAddresses({ addresses: [{ type: 'InternalIP', address: '10.0.0.5' }, { type: 'Hostname', address: 'n1' }] })).toEqual(['10.0.0.5'])
    const client = new QueryClient()
    client.setQueryData(['cluster', 'nodes', 'describe', 'n1'], { addresses: [{ type: 'InternalIP', address: '10.0.0.5' }] })
    const html = draw(client, createElement(RelatedPanels, node))
    expect(html).toContain('(?:n1|10\\\\.0\\\\.0\\\\.5)')
    expect(html.split('data-expr').length - 1).toBe(3)
  })

  it('says the address is not known instead of drawing "no data", and draws nothing while it is read', () => {
    const loading = draw(new QueryClient(), createElement(RelatedPanels, node))
    expect(loading).toContain('related-node-address')
    expect(loading).not.toContain('data-expr')
    const none = new QueryClient()
    none.setQueryData(['cluster', 'nodes', 'describe', 'n1'], { addresses: [] })
    expect(draw(none, createElement(RelatedPanels, node))).toContain("This node&#x27;s metrics address is not known")
  })

  it('does not read describe when the row holds the address, nor for a Pod', () => {
    const client = new QueryClient()
    draw(client, createElement(RelatedPanels, { ...node, rawJson: { status: { addresses: [{ type: 'InternalIP', address: '10.0.0.5' }] } } }))
    draw(client, createElement(RelatedPanels, { kind: 'Pod', name: 'p', namespace: 'a', cluster: 'c' }))
    const opts = client.getQueryCache().findAll({ queryKey: ['cluster', 'nodes', 'describe'] }).map((q) => (q.options as { enabled?: boolean }).enabled)
    expect(opts.every((e) => e === false)).toBe(true)
  })

  it('reads describe once for a Node whose row holds no address', () => {
    const client = new QueryClient()
    draw(client, createElement(RelatedPanels, node))
    const q = client.getQueryCache().find({ queryKey: ['cluster', 'nodes', 'describe', 'n1'] })
    expect((q?.options as { enabled?: boolean }).enabled).toBe(true)
  })
})
