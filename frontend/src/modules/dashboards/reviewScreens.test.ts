import { createElement, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'

// What the screens draw for a link with a name nothing filled (text that says which, never a link), and what an empty
// annotations list says of notes. The menus draw their rows as plain elements here.

const asked = vi.hoisted(() => ({ keys: [] as unknown[][], notesFail: false }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/components/ui/Menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuItem: ({ children, disabled, title, testId, href }: { children: ReactNode; disabled?: boolean; title?: string; testId?: string; href?: string }) =>
    createElement(href ? 'a' : 'div', { href, title, 'data-testid': testId, 'aria-disabled': disabled || undefined }, children),
  MenuDivider: () => null,
  MenuLabel: () => null,
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[] }) => {
    asked.keys.push(o.queryKey)
    const notes = o.queryKey[1] === 'notes'
    return { data: notes ? undefined : { events: [], rollout_history: [] }, isLoading: false, isError: notes && asked.notesFail, error: null }
  },
}))
vi.mock('./panels/WithValueLinks', () => ({
  default: ({ children }: { children: (itemsFor: unknown) => ReactNode }) =>
    children((_row: unknown, _labels: unknown, links?: unknown[]) => ({ chips: [], links: [], ...(links ? { unfilled: [{ title: 'go', name: '${__values}' }] } : {}) })),
}))

import DashboardLinks from './DashboardLinks'
import PanelLinks from './panelLinks'
import AnnoListPanel from './panels/AnnoListPanel'
import TablePanel from './panels/TablePanel'
import { ValueMenu } from './panels/ValueMenu'

const url = 'https://example.com/?v=${__values}'
const draw = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, node))
const asText = (html: string) => {
  expect(html).toContain('data-testid="address-as-text"')
  expect(html).toContain('title="${__values}"')
  expect(html).not.toContain('href=')
}

afterEach(() => vi.useRealTimers())

describe('a link with a name nothing filled, on the screens', () => {
  it('is text among the dashboard links', () => asText(draw(createElement(DashboardLinks, { links: [{ title: 'go', url }] }))))

  it('is a row that cannot be pressed for the one link of a panel', () => asText(draw(createElement(PanelLinks, { links: [{ title: 'go', url }], cluster: 'c', label: 'Links' }))))

  it('is a row that cannot be pressed in the value menu', () => {
    const items = { chips: [], links: [], unfilled: [{ title: 'go', name: '${__values}' }] }
    // the menu is drawn only after a press, in a browser: with its button given it asks no document where it was opened from
    asText(draw(createElement(ValueMenu, { items, anchor: { left: 0, right: 0, top: 0, bottom: 0 }, trigger: { current: {} as HTMLElement }, onClose: () => {} })))
  })

  it('leaves a table cell as text', () => {
    const panel = { kind: 'table', queries: [], overrides: [{ matcher: { kind: 'byName', value: 'pod' }, set: { links: [{ title: 'go', url }] } }] }
    const result = { frames: [{ refId: 'A', name: 'a', labels: { pod: 'web-1' }, times: [1], values: [1] }], moreSeries: 0, logs: [], logsTruncated: false }
    const html = draw(createElement(TablePanel, { panel, title: 't', result, rowEnv: { write: (s: string) => s }, cluster: 'c', fromMs: 0, toMs: 1 } as never))
    asText(html)
    expect(html).toContain('web-1')
  })
})

describe('an annotations list with notes and no event', () => {
  const list = () => draw(createElement(AnnoListPanel, { panel: { kind: 'annolist', options: { showNotes: true } }, cluster: 'c', dashboardId: 'd', fromMs: 0, toMs: 1, active: true } as never))

  it('says the notes were not read instead of nothing happened', () => {
    asked.notesFail = true
    const html = list()
    expect(html).toContain('data-testid="annolist-notes-unread"')
    expect(html).not.toContain('data-testid="annolist-none"')
    asked.notesFail = false
    expect(list()).toContain('data-testid="annolist-none"')
  })

  it('keeps one key for the last day, minute after minute', () => {
    vi.useFakeTimers()
    const keyAt = (ms: number) => {
      vi.setSystemTime(ms)
      asked.keys = []
      list()
      return asked.keys.find((k) => k[1] === 'notes')
    }
    expect(keyAt(120_000)).toEqual(keyAt(600_000))
  })
})
