import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'

const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { told.layers.push(input ?? null) } }))
import { ClusterContext } from '@/contexts/ClusterContext'
import { addDashboardsStrings } from './strings'
import TemplatesTab from './TemplatesTab'
import type { Template } from './templates'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const tpl = (id: string, requires: string[]): Template => ({
  id, title: `T ${id}`, description: `about ${id}`, tags: [], requires, panels: 3,
  dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { name: id, title: `T ${id}`, tags: [`template:${id}`], scope: { cluster: '*' } }, spec: { time: { from: 'now-1h', to: 'now' }, panels: {}, layout: {} } },
})
const LIST = { items: [tpl('have', ['up']), tpl('none', ['up', 'm1', 'm2', 'm3', 'm4']), tpl('used', ['zzz'])], tag_prefix: 'template:' }
const WRITE = { id: 'u', permissions_matrix: { '*': ['resource.dashboard.read', 'resource.dashboard.write'] } }
const READ = { id: 'u', permissions_matrix: { '*': ['resource.dashboard.read'] } }

function draw(me: unknown, names: unknown, cluster = 'c1', list: unknown = LIST, usedTag = 'template:used'): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['dashboards', 'templates'], list)
  qc.setQueryData(['me'], me)
  if (names) qc.setQueryData(['dashboards', 'templates', 'names', cluster], names)
  qc.setQueryData(['dashboards', 'list', '', []], { items: [{ id: 'd1', name: 'mine', title: 'My used', tags: [usedTag], folder: '', scope: { cluster: '*' }, visibility: 'private', owner_user_id: 'u', version: 1, updated_at: '' }], total: 1, more: false })
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
    createElement(ClusterContext.Provider, { value: { currentCluster: cluster, setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } }, createElement(TemplatesTab))))))
}

const card = (html: string, id: string) => { const i = html.indexOf(`data-template="${id}"`); return html.slice(i, html.indexOf('</li>', i)) }

describe('the Templates tab', () => {
  let html = ''
  beforeAll(() => { html = draw(WRITE, { available: true, values: ['up'] }) })
  it('says has data, no data and in use for each card, from the names read once', () => {
    expect(card(html, 'have')).toContain('data-state="have"')
    expect(card(html, 'have')).toContain('Has data')
    expect(card(html, 'none')).toContain('No data')
    expect(card(html, 'used')).toContain('In use')
    expect(card(html, 'used')).toContain('My used')
  })
  it('lists three missing metrics and counts the rest, and disables use for a template with no data only', () => {
    expect(card(html, 'none')).toContain('m1, m2, m3')
    expect(card(html, 'none')).toContain('and 1 more')
    expect(card(html, 'none')).toMatch(/<button[^>]*disabled=""[^>]*data-testid="template-use"|data-testid="template-use"[^>]*disabled=""|disabled=""[^>]*template-use/)
    expect(card(html, 'have')).not.toMatch(/disabled=""/)
  })
  it('says not checked when the names were not read, and every card stays usable', () => {
    const h = draw(WRITE, null)
    expect(card(h, 'none')).toContain('Not checked')
    expect(card(h, 'none')).not.toMatch(/disabled=""/)
  })
  it('treats a cluster with no metrics store as no data for all but the ones in use', () => {
    const h = draw(WRITE, { available: false, metrics: [] })
    expect(card(h, 'have')).toContain('No data')
  })
  it('keeps the card of a variant in use beside the other that has data, and still leaves out one without', () => {
    const list = { items: [{ ...tpl('a', ['up']), variant: 'svc' }, { ...tpl('b', ['other']), variant: 'svc' }], tag_prefix: 'template:' }
    const both = draw(WRITE, { available: true, values: ['up', 'other'] }, 'c1', list, 'template:a')
    expect(card(both, 'a')).toContain('data-state="inUse"')
    expect(card(both, 'b')).toContain('data-state="have"')
    const one = draw(WRITE, { available: true, values: ['up'] }, 'c1', list, 'template:a')
    expect(card(one, 'a')).toContain('data-state="inUse"')
    expect(one).not.toContain('data-template="b"')
  })
  it('names what the cluster lacks on the card of a template in use too', () => {
    const list = { items: [{ ...tpl('a', ['up']), variant: 'svc' }, { ...tpl('b', ['other']), variant: 'svc' }], tag_prefix: 'template:' }
    const h = draw(WRITE, { available: true, values: ['other'] }, 'c1', list, 'template:a')
    expect(card(h, 'a')).toContain('data-state="inUse"')
    expect(card(h, 'a')).toContain('template-missing')
    expect(card(h, 'b')).not.toContain('template-missing')
  })
  it('tells the floating chat each card\'s state as the screen shows it', () => {
    told.layers.length = 0
    draw(WRITE, { available: true, values: ['up'] })
    expect(told.layers.at(-1)).toMatchObject({ source: 'TemplatesTab', data: { tab: 'templates', templates: [{ id: 'have', state: 'have' }, { id: 'none', state: 'none' }, { id: 'used', state: 'inUse' }] } })
  })
  it('tells a template list that could not be read with its reason, and no cards', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
    const q = qc.getQueryCache().build(qc, { queryKey: ['dashboards', 'templates'] })
    q.setState({ ...q.state, status: 'error', error: Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'templates down' } } }), errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
    told.layers.length = 0
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
      createElement(ClusterContext.Provider, { value: { currentCluster: 'c1', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } }, createElement(TemplatesTab))))))
    expect(html).toContain('templates down')
    expect(told.layers.at(-1)).toMatchObject({ source: 'TemplatesTab', data: { failed: { status: 502, reason: 'templates down' } } })
  })
  it('says that the dashboards could not be read, so no card claiming "not in use" passes for one', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
    qc.setQueryData(['dashboards', 'templates'], LIST)
    qc.setQueryData(['me'], WRITE)
    const q = qc.getQueryCache().build(qc, { queryKey: ['dashboards', 'list', '', []] })
    q.setState({ ...q.state, status: 'error', error: Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'list down' } } }), errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
    told.layers.length = 0
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
      createElement(ClusterContext.Provider, { value: { currentCluster: 'c1', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } }, createElement(TemplatesTab))))))
    expect(html).toContain('data-testid="templates-mine-unread"')
    expect(html).toContain('list down')
    expect(told.layers.at(-1)).toMatchObject({ source: 'TemplatesTab', data: { dashboards_unread: true } })
  })
  it('offers no use button to a person who may not write dashboards', () => {
    expect(draw(READ, { available: true, values: ['up'] })).not.toContain('template-use')
  })
})
