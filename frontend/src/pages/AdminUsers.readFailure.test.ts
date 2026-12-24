import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import AdminUsers from './AdminUsers'

// The users list: a first read that failed says so alone; a read again that failed keeps the list and says so in a line.

const data = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('./admin-users/useAdminUserData', () => ({ useAdminUserData: () => data.value }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10, fit: false }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const i18n = i18next.createInstance()
beforeAll(async () => { await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } }) })

const base = { teamOptions: [], roles: [], me: { id: 'me' }, isLoading: false }
const error = { response: { status: 502, data: { detail: 'users down' } }, message: 'x' }
const draw = (v: Record<string, unknown>) => {
  data.value = { ...base, ...v }
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: new QueryClient() }, createElement(AdminUsers)))))
}

describe('Admin users read failure', () => {
  it('a first read that failed says so and holds no list', () => {
    const html = draw({ users: undefined, isError: true, error, errorUpdatedAt: 1 })
    expect(html).toContain('users-read-failed')
  })
  it('a read again that failed keeps the list and says so in a line', () => {
    const html = draw({ users: [{ id: 'u1', name: 'Kim', email: 'kim@example.com', team: 't', role_id: 1, role_name: 'viewer' }], isError: true, error, readAgainFailed: { reason: 'users down', at: new Date(1).toISOString() } })
    expect(html).not.toContain('users-read-failed')
    expect(html).toContain('refresh-failed')
    expect(html).toContain('kim@example.com')
  })
})
