import { mount } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

const got = vi.hoisted(() => ({ status: 403 }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ isPending: false, isPlaceholderData: false, data: { networkPath: { enabled: true } } }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/services/api', () => ({ api: { getNetworkPath: () => Promise.reject(Object.assign(new Error('x'), { response: { status: got.status, data: { detail: 'ingresses is forbidden' } } })) } }))
import NetworkPath from './NetworkPath'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

async function traced() {
  const view = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(MemoryRouter, { initialEntries: ['/cluster/network-path'] }, createElement(NetworkPath)))))
  await view.change(view.find('path-namespace'), 'shop')
  await view.change(view.find('path-name'), 'web')
  const form = view.findAll((n) => !!view.props(n).onSubmit)[0]
  await act(async () => { (view.props(form).onSubmit as (e: unknown) => void)({ preventDefault() {} }) })
  await view.settle()
  return view
}

describe('a trace the server does not answer', () => {
  it.each([[403, 'path-refused', 'path-error'], [500, 'path-error', 'path-refused']])('%s is drawn as %s', async (status, shown, hidden) => {
    got.status = status
    const view = await traced()
    expect(view.find(shown)?.textContent).toContain('ingresses is forbidden')
    expect(view.find(hidden)).toBeNull()
    await view.unmount()
  })
})
