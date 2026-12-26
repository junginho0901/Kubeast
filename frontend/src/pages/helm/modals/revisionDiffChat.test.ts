import { mount } from '@/testing/renderTest'
import { createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import RevisionDetailModal from './RevisionDetailModal'

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: unknown }) => children }))
const aiContext = vi.fn()
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (snapshot: unknown) => aiContext(snapshot) }))
vi.mock('./DiffView', () => ({ default: () => null }))

describe('the revision window\'s diff against the current revision', () => {
  it('tells the floating chat that a long one is cut, and how many lines it changes', async () => {
    const i18n = i18next.createInstance()
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    const diff = ['--- ns/app@1.manifest', '+++ ns/app@2.manifest', '@@ -1,0 +1,304 @@', '+kind: ConfigMap', '+metadata:', '+  name: big', '+data:',
      ...Array.from({ length: 300 }, (_, i) => `+  k${i}: aaaaaaaaaaaaaaaa`)].join('\n')
    client.setQueryData(['helm-revision-section', 'ns', 'app', 1, 'manifest'], { content: '' })
    client.setQueryData(['helm-revision-diff', 'ns', 'app', 1, 2], { diff })
    const screen = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
      createElement(RevisionDetailModal, { namespace: 'ns', name: 'app', revision: 1, currentRevision: 2, onClose: () => {} }))))
    const [tab] = screen.findAll((n) => n.nodeName === 'BUTTON' && n.textContent === en.helmReleaseDetail.revision.diffVsCurrent)
    await screen.click(tab)
    expect(aiContext.mock.calls.filter(([c]) => c).at(-1)![0].data).toMatchObject({ diff_truncated: expect.any(String), lines_added: 304, lines_total: 307 })
    await screen.unmount()
  })
})
