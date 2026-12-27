import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import RevisionDetailModal from './RevisionDetailModal'
import UpgradePreviewModal from './UpgradePreviewModal'
import { diffForChat, sectionForChat } from './textForChat'
import { enforceTokenBudget } from '@/utils/aiContext/tokenBudget'

vi.mock('@tanstack/react-query', async (original) => {
  const real = await original<typeof import('@tanstack/react-query')>()
  return {
    ...real,
    useMutation: () => ({ isPending: false, mutate: () => {} }),
    // the upgrade window's read of the release; the revision window reads through the client it is rendered with
    useQuery: (options: Parameters<typeof real.useQuery>[0]) => (options.queryKey[0] === 'helm-release' ? { data: undefined } : real.useQuery(options)),
    useQueryClient: () => ({ invalidateQueries: () => {} }),
  }
})
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
const aiContext = vi.fn()
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (snapshot: unknown) => aiContext(snapshot) }))
vi.mock('./DiffView', () => ({ default: () => null }))

const doc = (kind: string, name: string, extra: string[] = []) => ['---', `kind: ${kind}`, 'metadata:', `  name: ${name}`, ...extra]
const added = (lines: string[]) => lines.map((l) => `+${l}`).join('\n')
const head = ['--- ns/app@1.manifest', '+++ ns/app@next.manifest', '@@ -1,200 +1,330 @@']
// 30 added objects with their "---" lines, then a change; the header's "---" and "+++" are no change
const many = Array.from({ length: 30 }, (_, i) => doc('ConfigMap', `new-${i}`, ['data:', ...Array.from({ length: 6 }, (_, k) => `  k${k}: aaaaaaaaaaaaaaaaaaaa`)])).flat()
const diff = [...head, added(many), '@@ -900,3 +1230,3 @@', '         env:', '-        image: a:1', '+        image: a:2', ''].join('\n')

describe('a long Helm text told to the floating chat', () => {
  it('says it is cut, how much was sent, and how many lines the diff adds and removes', () => {
    const told = diffForChat(diff)
    const sent = diff.slice(0, 4096)
    expect(told).toEqual({
      diff: `${sent}\n... (truncated)`,
      diff_truncated: `the first 4096 of ${diff.length} characters; the screen shows the whole text`,
      lines_sent: sent.split('\n').length - 1,
      lines_total: head.length + many.length + 4,
      lines_added: many.length + 1,
      lines_removed: 1,
    })
    expect(diffForChat([...head, many.map((l) => `-${l}`).join('\n')].join('\n'))).toMatchObject({ lines_added: 0, lines_removed: many.length })
  })

  it('leaves a short one as it is', () => {
    expect(diffForChat('+a')).toEqual({ diff: '+a' })
    expect(sectionForChat('kind: Pod')).toEqual({ content: 'kind: Pod' })
  })

  it('cuts a long section the same way, with no list of objects', () => {
    const content = [...doc('ConfigMap', 'big', [`data: ${'a'.repeat(5000)}`]), ...doc('Service', 'web')].join('\n')
    expect(sectionForChat(content)).toEqual({
      content: `${content.slice(0, 4096)}\n... (truncated)`,
      content_truncated: `the first 4096 of ${content.length} characters; the screen shows the whole text`,
      lines_sent: 4,
      lines_total: content.split('\n').length,
    })
  })

  // the chat's layer is held to 8192 bytes: a text of Hangul (3 bytes a character) is cut by bytes, and arrives
  it.each([
    ['cut at 4096 characters', 200],
    ['shorter than 4096 characters', 60],
  ])('sends the lines it says it sent, in Korean: %s', (_, n) => {
    const content = Array.from({ length: n }, () => `${'가'.repeat(30)}${'a'.repeat(30)}`).join('\n')
    for (const [key, told] of [['content', sectionForChat(content)], ['diff', diffForChat(content)]] as [string, Record<string, unknown>][]) {
      const data = enforceTokenBudget({ source: 'HelmRevisionDetail', summary: 's', data: { release: 'app', namespace: 'ns', section: 'notes', ...told } } as never).data as Record<string, string | number>
      expect(data.__truncated__).toBeUndefined()
      const sent = String(data[key]).replace('\n... (truncated)', '')
      expect(content.startsWith(sent)).toBe(true)
      expect(data.lines_sent).toBe(sent.split('\n').length - 1)
      expect(data.lines_sent).toBeGreaterThan(30)
      expect(data[`${key}_truncated`]).toBe(`the first ${sent.length} of ${content.length} characters; the screen shows the whole text`)
    }
  })

  it('is what the upgrade preview tells', async () => {
    const i18n = i18next.createInstance()
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(UpgradePreviewModal, {
      namespace: 'ns', name: 'app', values: '', preview: { dryRun: true, fromRevision: 1, chartVersion: '1', diff }, onClose: () => {}, onApplied: () => {},
    })))
    expect(aiContext.mock.calls.filter(([c]) => c).at(-1)![0].data).toMatchObject({ diff_truncated: expect.any(String), lines_added: many.length + 1 })
  })

  it('is what the revision window tells', async () => {
    const i18n = i18next.createInstance()
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    const client = new QueryClient()
    client.setQueryData(['helm-revision-section', 'ns', 'app', 1, 'manifest'], { content: [...doc('ConfigMap', 'big', [`data: ${'a'.repeat(5000)}`]), ...doc('Service', 'web')].join('\n') })
    renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
      createElement(RevisionDetailModal, { namespace: 'ns', name: 'app', revision: 1, currentRevision: 2, onClose: () => {} }))))
    expect(aiContext.mock.calls.filter(([c]) => c).at(-1)![0].data).toMatchObject({ content_truncated: expect.any(String), lines_total: 9 })
  })
})
