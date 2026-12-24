import { createElement, type ReactNode } from 'react'
import { BUTTONS, ICON_BUTTONS, tagsOf } from '@/testing/sourceTags'
import { srcSources } from '@/testing/srcFiles'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { ResourceModal } from '@/pages/dashboard/modals/ResourceModal'

// A button that shows only the X icon (close a window or a panel, clear a search, cancel an edit) has a name a screen
// reader says and a test finds it by: the icon is aria-hidden, so without aria-label the button is "button". The
// Dashboard's list windows closed with such a button.

vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const X_ICON = /<(X|XIcon|XCircle|CircleX)\b[^>]*\/>/
const NAMED = /\saria-label(ledby)?=|\stitle=|\sremoveLabel=/

// each button of a file whose only content is an X icon (a part takes its icon in a prop as well), and whether it has an
// aria-label, aria-labelledby or title
function xOnly(src: string): { line: number; named: boolean }[] {
  return tagsOf(src, BUTTONS).flatMap(({ name, open, inner, line }) => {
    if (inner.includes('<button') || !X_ICON.test(open + inner)) return []
    const text = inner.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/<[A-Z][\w.]*\b[^>]*\/>/g, '').trim()
    return text === '' || ICON_BUTTONS.includes(name) ? [{ line, named: NAMED.test(open) }] : []
  })
}

const i18n = { en: i18next.createInstance(), ko: i18next.createInstance() }
beforeAll(async () => {
  await i18n.en.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  await i18n.ko.use(initReactI18next).init({ lng: 'ko', resources: { ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

// the Pods window of the Dashboard with a search typed
const windowOf = (lng: 'en' | 'ko') =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n: i18n[lng] }, createElement(ResourceModal, {
    selectedResourceType: 'pods', onClose: () => {}, selectedStat: undefined, isLoading: false, resourceCount: 1,
    searchQuery: 'web', setSearchQuery: () => {}, filteredResources: [], serverPage: { total: 0, page: 1, setPage: () => {} },
  })))

// the window's buttons drawn with the X icon, each as its aria-label or "(none)"
const xButtons = (html: string) => [...html.matchAll(/<button([^>]*)>(?:(?!<\/button>).)*data-icon="x"(?:(?!<\/button>).)*<\/button>/g)]
  .map((b) => b[1].match(/aria-label="([^"]*)"/)?.[1] ?? '(none)')

describe('buttons that show only the X icon', () => {
  it('name what they do in every source file', () => {
    const buttons = srcSources().filter((f) => f.rel.endsWith('.tsx')).flatMap((f) => xOnly(f.text).map((b) => ({ ...b, at: `${f.rel}:${b.line}` })))
    expect(buttons.filter((b) => !b.named).map((b) => b.at)).toEqual([])
    expect(buttons.length, 'buttons with only an X were read').toBeGreaterThan(5)
  })

  it('are found as a raw button and as a part, its icon in a prop or inside it', () => {
    const read = (src: string) => xOnly(src).map((b) => b.named)
    expect(read('<button type="button" onClick={() => close()}><X className="h-4 w-4" /></button>')).toEqual([false])
    expect(read('<button aria-label={t("a")} onClick={() => close()}><X /></button>')).toEqual([true])
    expect(read('<IconButton icon={<X className="h-4 w-4" />} onClick={() => close()} />')).toEqual([false])
    expect(read('<IconButton aria-label={t("a")} icon={<X />} />')).toEqual([true])
    expect(read('<ActionButton size="small" prefixIcon={<X />} />')).toEqual([false])
    expect(read('<ActionButton prefixIcon={<X />}>{t("cancel")}</ActionButton>')).toEqual([])
  })

  it('the Dashboard list window names its close and its search clearing, in English and Korean', () => {
    expect(xButtons(windowOf('en'))).toEqual([en.common.close, en.ui.clear])
    expect(xButtons(windowOf('ko'))).toEqual([ko.common.close, ko.ui.clear])
  })
})
