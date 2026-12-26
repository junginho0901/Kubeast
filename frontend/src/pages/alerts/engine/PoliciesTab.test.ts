import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What the Policies tab says of a save stays with the form that made it: a saved policy makes the form anew with the
// focus back on Save, a refused save's line goes when Refresh brings another person's version.

const focused = await vi.hoisted(async () => {
  const dom = await import('@/testing/fakeDom')
  dom.installFakeDom()
  const at: string[] = []
  Object.assign(dom.FakeNode.prototype, { focus(this: { attributes: Record<string, string> }) { at.push(this.attributes['data-testid']) } })
  return at
})

const calls = vi.hoisted(() => ({ policy: vi.fn(), putPolicy: vi.fn(), contactPoints: vi.fn() }))
vi.mock('@/services/api/alertEngine', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/services/api/alertEngine')>()), alertNotifyApi: calls }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { byTestId, propsOf, type FakeNode } from '@/testing/fakeDom'
import PoliciesTab from './PoliciesTab'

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

async function draw() {
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, createElement(PoliciesTab)))) })
  await settle()
  return { container, client }
}

const press = async (container: FakeNode) => {
  await act(async () => { propsOf(byTestId(container, 'engine-policy-save')!).onClick({}) })
  await settle()
}

describe('the Policies tab after a save', () => {
  it('says saved over the new form and puts the focus back on Save', async () => {
    calls.contactPoints.mockResolvedValue({ items: [{ id: 'c', name: 'c', kind: 'slack', watchdog: false }] })
    calls.policy.mockResolvedValue({ tree: { contact_point: 'c' }, version: 1 })
    calls.putPolicy.mockResolvedValue({ tree: { contact_point: 'c' }, version: 2 })
    const { container } = await draw()
    expect(focused).toEqual([])
    await press(container)
    expect(container.textContent).toContain(en.alertEngine.policy.saved)
    expect(focused).toEqual(['engine-policy-save'])
  })

  it('drops the refused line once another version is read', async () => {
    calls.contactPoints.mockResolvedValue({ items: [{ id: 'c', name: 'c', kind: 'slack', watchdog: false }] })
    calls.policy.mockResolvedValue({ tree: { contact_point: 'c' }, version: 1 })
    calls.putPolicy.mockRejectedValue(new Error('changed by another person'))
    const { container, client } = await draw()
    await press(container)
    expect(byTestId(container, 'engine-policy-failed')?.textContent).toContain('changed by another person')
    calls.policy.mockResolvedValue({ tree: { contact_point: 'c' }, version: 3 })
    await act(async () => { await client.refetchQueries() })
    await settle()
    expect(byTestId(container, 'engine-policy-failed')).toBeUndefined()
  })

  it('tells that only an Alertmanager gets alerts while no default contact point is set', async () => {
    calls.contactPoints.mockResolvedValue({ items: [{ id: 'm', name: 'm', kind: 'alertmanager', watchdog: false }] })
    calls.policy.mockResolvedValue({ tree: null, version: 0 })
    const { container } = await draw()
    expect(byTestId(container, 'engine-policy-none')?.textContent).toContain(en.alertEngine.policy.noneButAlertmanager)
  })
})
