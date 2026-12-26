import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A refused "turn on" of an event rule reads in the console's words, not the server's sentence.

await vi.hoisted(async () => {
  (await import('@/testing/fakeDom')).installFakeDom()
  // the table writes its widths as CSS variables
  const doc = document as unknown as { createElement: (tag: string) => { style: Record<string, unknown> } }
  const make = doc.createElement
  doc.createElement = (tag) => {
    const node = make(tag)
    node.style.setProperty = () => undefined
    return node
  }
})

const calls = vi.hoisted(() => ({ listRules: vi.fn(), status: vi.fn(), setRuleEnabled: vi.fn() }))
vi.mock('@/services/api/alertEngine', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/services/api/alertEngine')>()), alertEngineApi: calls }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: { global: ['*'], clusters: {} }, namespacesOn: () => undefined }) }))
vi.mock('@/hooks/useKnownClusters', () => ({ useKnownClusters: () => [], clusterLabel: (_: unknown, id: string) => id }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/utils/permissions', () => ({ holdsOnAnyCluster: () => true }))
vi.mock('@/components/alertEngine/RuleEditor', () => ({ default: () => null }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { byTestId, propsOf, type FakeNode } from '@/testing/fakeDom'
import RulesTab from './RulesTab'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }

async function show() {
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, createElement(RulesTab, { cluster: 'self', onHistory: () => undefined })))) })
  await settle()
  return container
}

const metricRule = { id: 'm', cluster_id: 'self', kind: 'metric', name: 'n', enabled: true, health: 'ok', firing: 0, pending: 0, severity: '', version: 1, interval_s: 60, for_s: 0, expr: 'x > 1', store_name: '', labels: {}, annotations: {} }

describe('a rule that read no series', () => {
  it('is a quiet one when its condition is not met', async () => {
    calls.status.mockResolvedValue({ last_pass_at: null, rules: 1, missed_total: 0, stale: false, default_contact: true, watchdog: true })
    calls.listRules.mockResolvedValue({ total: 1, items: [metricRule] })
    const row = byTestId(await show(), 'engine-rule-m')!.textContent
    expect(row).toContain(en.alertEngine.rules.quiet)
    expect(row).not.toContain(en.alertEngine.health.nodata)
  })

  it('is not shown as a quiet one where the rule asks to be told of no data, and says why that may be', async () => {
    calls.status.mockResolvedValue({ last_pass_at: null, rules: 1, missed_total: 0, stale: false, default_contact: true, watchdog: true })
    calls.listRules.mockResolvedValue({ total: 1, items: [{ ...metricRule, health: 'nodata' }] })
    const row = byTestId(await show(), 'engine-rule-m')!.textContent
    expect(row).toContain(en.alertEngine.rules.noSeries)
    expect(row).not.toContain(en.alertEngine.rules.quiet)
  })
})

describe('a rule whose alerts no contact point takes', () => {
  it('says so in its row', async () => {
    calls.status.mockResolvedValue({ last_pass_at: null, rules: 1, missed_total: 0, stale: false, default_contact: true, watchdog: true })
    calls.listRules.mockResolvedValue({ total: 1, items: [{ ...metricRule, no_receiver: true }] })
    expect(byTestId(await show(), 'engine-rule-m')!.textContent).toContain(en.alertEngine.rules.noReceiver)
  })
})

describe('turning on a rule', () => {
  it('says which permissions an event rule needs when the server refuses for want of one', async () => {
    calls.status.mockResolvedValue({ last_pass_at: null, rules: 1, missed_total: 0, stale: false, default_contact: true, watchdog: true })
    calls.listRules.mockResolvedValue({ total: 1, items: [{ id: 'r', cluster_id: 'self', kind: 'event', name: 'n', enabled: false, health: 'ok', severity: '', version: 1, interval_s: 60, for_s: 0, window_s: 600, threshold: 1, expr: '', store_name: '', labels: {}, annotations: {} }] })
    calls.setRuleEnabled.mockRejectedValue({ response: { status: 403, data: { code: 'events_forbidden', detail: 'forbidden: the server sentence' } } })
    const container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, createElement(RulesTab, { cluster: 'self', onHistory: () => undefined })))) })
    await settle()
    await act(async () => { propsOf(byTestId(container, 'engine-rule-toggle')!).onClick({}) })
    await settle()
    const said = byTestId(container, 'engine-rule-toggle-failed')?.textContent
    expect(said).toContain(en.alertEngine.edit.eventsForbidden)
    expect(said).not.toContain('the server sentence')
  })
})
