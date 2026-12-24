import { afterEach, describe, expect, it, vi } from 'vitest'

// What a screen passes on to the part under it, seen in what is drawn: the panel menu, the head line for reads that failed
// alike, a stat's size and the floating chat's input are drawn in react-dom with a few DOM parts (renderTest.ts), so a line
// of the screen that is taken out or given another value fails here, as a pattern in the source cannot tell (screenWiring.test.ts).

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
const tile = vi.hoisted(() => ({ ref: null as unknown }))
vi.mock('./screenHooks', async () => {
  const { useRef } = await import('react')
  return {
    useBox: () => {
      const ref = useRef(null)
      tile.ref = ref
      return [ref, { width: 300, height: 100 }]
    },
    // the panel's height is known only for the ref the box hook gave the tile
    usePanelHeight: (ref: unknown) => (ref === tile.ref ? 400 : 0),
  }
})

import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { InputArea } from '@/components/FloatingAIChat/InputArea'
import { mount, type Mounted } from './renderTest'
import PanelMenu from './PanelMenu'
import { ReadIssuesBar } from './readIssues'
import { panelShownStore } from './panelState'
import StatPanel from './panels/StatPanel'
import { statValuePx } from './panels/statLayout'
import type { Panel } from './model'

let mounted: Mounted | null = null
const draw = async (el: Parameters<typeof mount>[0]) => (mounted = await mount(el))
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('the panel menu', () => {
  const menu = (extra: Record<string, unknown>) =>
    createElement(MemoryRouter, null, createElement(PanelMenu, { label: 'menu', tableView: false, canTable: false, showQueries: false, onTable() {}, onQueries() {}, explore: '/dashboards/explore?q=1', onCsv: null, actions: {}, ...extra }))

  it('S1: with a reason Explore is a button that is off, with the reason under it, and no link', async () => {
    const m = await draw(menu({ exploreBlocked: 'Explore reads kind-b, this panel kind-a' }))
    await m.click(m.find('panel-menu'))
    expect(m.find('panel-menu-explore')).toBeNull()
    expect(m.find('panel-menu-explore-blocked')?.textContent).toContain('Explore reads kind-b, this panel kind-a')
  })

  it('S1: without one Explore is a link', async () => {
    const m = await draw(menu({}))
    await m.click(m.find('panel-menu'))
    expect(m.find('panel-menu-explore')).not.toBeNull()
    expect(m.find('panel-menu-explore-blocked')).toBeNull()
  })
})

describe('the quick edit item of the panel menu', () => {
  const menu = (actions: Record<string, unknown>) =>
    createElement(MemoryRouter, null, createElement(PanelMenu, { label: 'menu', tableView: false, canTable: false, showQueries: false, onTable() {}, onQueries() {}, explore: null, onCsv: null, actions }))

  it('is in the menu only where the screen gives the action, and runs it', async () => {
    const without = await draw(menu({}))
    await without.click(without.find('panel-menu'))
    expect(without.find('panel-menu-quick-edit')).toBeNull()
    expect(without.find('panel-menu-quick-edit-group')).toBeNull()
    await without.unmount()
    mounted = null
    const quickEdit = vi.fn()
    const withIt = await draw(menu({ quickEdit }))
    await withIt.click(withIt.find('panel-menu'))
    // a group of its own, not in the group of the toggles that save nothing
    expect(withIt.find('panel-menu-quick')).toBeNull()
    expect(withIt.find('panel-menu-quick-edit-group')?.textContent).toContain('dashboards.quick.edit.item')
    await withIt.click(withIt.find('panel-menu-quick-edit'))
    expect(quickEdit).toHaveBeenCalledTimes(1)
  })

  it('shows the item off with the reason for a library panel, and runs nothing', async () => {
    const m = await draw(menu({ quickEditBlocked: 'Library panel: edit it in the library' }))
    await m.click(m.find('panel-menu'))
    expect(m.find('panel-menu-quick-edit')).toBeNull()
    expect(m.find('panel-menu-quick-edit-blocked')?.textContent).toContain('Library panel: edit it in the library')
  })
})

describe('the head line for reads that failed alike', () => {
  const failed = (name: string) => ({ title: name, kind: 'timeseries', state: 'failed' as const, reason: 'upstream down' })
  const bar = (client: QueryClient, store: ReturnType<typeof panelShownStore>, cluster: string) =>
    createElement(QueryClientProvider, { client }, createElement(ReadIssuesBar, { store, cluster }))

  it('S1: Try again reads only the failed reads of the cluster it was given', async () => {
    const store = panelShownStore()
    store.tell('a', failed('a'))
    store.tell('b', failed('b'))
    const client = new QueryClient()
    const refetch = vi.spyOn(client, 'refetchQueries').mockResolvedValue()
    const m = await draw(bar(client, store, 'kind-a'))
    await m.click(m.find('dashboard-read-retry'))
    expect(refetch).toHaveBeenCalledTimes(1)
    const filters = refetch.mock.calls[0][0] as { predicate: (q: unknown) => boolean }
    const query = (cluster: string, status = 'error') => ({ state: { status }, queryKey: ['dashboards', 'query', cluster] })
    expect(filters.predicate(query('kind-a'))).toBe(true)
    expect(filters.predicate(query('kind-b'))).toBe(false)
    expect(filters.predicate(query('kind-a', 'success'))).toBe(false)
  })
})

describe('a stat', () => {
  const panel = { kind: 'stat', title: 'Up', queries: [] } as unknown as Panel
  const html = () =>
    renderToStaticMarkup(createElement(StatPanel, { panel, title: 'Up', fromMs: 0, toMs: 1, result: { frames: [{ refId: 'A', name: 'a', labels: {}, times: [0], values: [42] }], moreSeries: 0, logs: [], logsTruncated: false } }))

  it('S1: sizes its figure by the height of the panel around it', () => {
    const withPanel = statValuePx({ width: 300, height: 100 }, 2, 400)
    expect(withPanel).not.toBe(statValuePx({ width: 300, height: 100 }, 2, 0))
    expect(html()).toContain(`font-size:${withPanel}px`)
  })
})

describe('the floating chat input', () => {
  const input = (draft?: { text: string }) => createElement(InputArea, { inputRef: createRef<HTMLTextAreaElement>(), onSubmit: () => true, onStop: () => undefined, isStreaming: false, draft })
  const box = (m: Mounted) => m.findAll((n) => n.nodeName === 'TEXTAREA')[0]

  it('S1: a draft that comes after it is drawn goes in an empty box and under what is typed', async () => {
    const m = await draw(input())
    expect(m.props(box(m)).value).toBe('')
    await m.render(input({ text: 'This panel: CPU' }))
    expect(m.props(box(m)).value).toBe('This panel: CPU')
    await m.change(box(m), 'typed')
    await m.render(input({ text: 'Another' }))
    expect(m.props(box(m)).value).toBe('typed\nAnother')
  })

  it('S1: a draft there from the start is the box\'s text', async () => {
    const m = await draw(input({ text: 'first' }))
    expect(m.props(box(m)).value).toBe('first')
  })
})
