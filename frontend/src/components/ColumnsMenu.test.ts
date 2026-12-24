import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import { tagsOf } from '@/testing/sourceTags'
import { ListPager } from './ui/TablePagination'
import { hiddenColumnsSummary } from '@/utils/tableColumns'

// Every list that shows the rows-per-page choice also has the Columns choice, under an id of its own, so a table is
// never left out (a new list that forgets it fails here).
const sources = import.meta.glob('../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const pagers = Object.entries(sources)
  .filter(([path]) => !path.endsWith('.test.tsx') && !path.endsWith('/TablePagination.tsx'))
  .flatMap(([path, src]) => tagsOf(src, ['ListPager']).map((p) => ({ path, tag: p.open })))

describe('Columns on every list', () => {
  it('finds the lists', () => {
    expect(pagers.length).toBeGreaterThan(70)
  })

  it('gives every footer that shows the rows-per-page choice a columns id', () => {
    const missing = pagers.filter(({ tag }) => !/showPageSize=\{false\}/.test(tag) && !/columnsId=/.test(tag)).map((p) => p.path)
    expect(missing).toEqual([])
  })

  it('gives no two the same id, and writes it as the address without its leading slash', () => {
    const ids = pagers.flatMap(({ path, tag }) => {
      const m = /columnsId="([^"]+)"/.exec(tag)
      return m ? [{ path, id: m[1] }] : []
    })
    expect(ids.length).toBeGreaterThan(70)
    const seen = new Map<string, string>()
    const same: string[] = []
    for (const { path, id } of ids) {
      if (seen.has(id)) same.push(`${id}: ${seen.get(id)} and ${path}`)
      seen.set(id, path)
    }
    expect(same).toEqual([])
    expect(ids.filter(({ id }) => !/^[a-z0-9][a-z0-9/-]*(#[a-z0-9-]+)?$/.test(id))).toEqual([])
  })

  it('lists a window or a drawer table with no columns id: its footer has no rows-per-page choice', () => {
    for (const { tag } of pagers.filter((p) => /showPageSize=\{false\}/.test(p.tag))) expect(tag).not.toMatch(/columnsId=/)
  })
})

describe('the footer', () => {
  const i18n = i18next.createInstance()
  beforeAll(async () => {
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  })
  const render = (props: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ListPager, { currentPage: 1, totalPages: 1, total: 0, rowsPerPage: 25, onPageChange: () => {}, ...props })))

  it('draws without a table to read (the first paint) and with a columns id', () => {
    expect(render({ columnsId: 'workloads/pods' })).toContain('data-testid="page-size"')
  })

  it('draws no Columns choice where the rows-per-page choice is off', () => {
    expect(render({ columnsId: 'x/y', showPageSize: false })).not.toContain('columns-menu')
  })

  it('tells the chat which columns are hidden, as English words', () => {
    expect(hiddenColumnsSummary(['Age', 'Node'])).toBe('columns hidden on this list: Age, Node')
  })
})
