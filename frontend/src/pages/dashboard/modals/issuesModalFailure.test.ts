import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { IssuesModal } from './IssuesModal'

// The Issues window that could not read the issues told the floating chat "all 0", the words of a cluster with none.

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
type Layer = { source?: string; summary?: string; data?: Record<string, unknown> }
const chat: { current: Layer | null } = { current: null }
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input?.source === 'IssuesModal') chat.current = input } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { chat.current = null })

const none = () => {}
const draw = (readError?: unknown) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(IssuesModal, {
  open: true, onClose: none, includeRestartHistory: false, setIncludeRestartHistory: none, windowMinutes: null, setWindowMinutes: none,
  defaultWindowMinutes: 30, searchQuery: '', setSearchQuery: none, isLoading: false, readError, error: readError ? 'etcd timed out' : undefined,
  sortedIssues: [], issuesByKind: {} as never, kinds: [], issuesSummary: { total: 0, critical: 0, warning: 0, info: 0, all: 0 }, onOpenIssue: none,
})))

describe('what the chat is told of the Issues window', () => {
  it.each([[500, 'could not be read'], [403, 'no permission to view']])('a read that answered %i is not told as 0', (status, words) => {
    draw({ response: { status, data: { detail: 'etcd timed out' } }, message: 'failed' })
    expect(chat.current?.summary).toBe(`cluster problem list — ${words}: etcd timed out`)
    expect(Object.keys(chat.current?.data ?? {})).not.toContain('visible_items')
  })

  it('a read that found none is told as 0', () => {
    draw()
    expect(chat.current?.summary).toBe('cluster problem list — all 0 (critical 0, warning 0, info 0)')
    expect(chat.current?.data).not.toHaveProperty('failed')
  })
})
