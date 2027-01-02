import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'
import { act, createElement, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { client as http } from '@/services/api/client'
import { appQueryClient } from '@/services/refusedDown'
import { queryDefaults } from '@/services/queryDefaults'
import { resetForbidden } from '@/services/forbiddenStore'
import { resetListStatus } from '@/services/listStatusStore'

// The Pods page through the app's own query client and API client, on a made-up server: which rows stay and what the
// failure line says while a read of the list fails.

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))

import Pods from './Pods'

type Params = Record<string, string | number | undefined>
const server = {
  fail: null as null | { status: number; data: Record<string, unknown> },
  asked: [] as string[],
}
const rows = Array.from({ length: 200 }, (_, i) => ({ name: `pod-${i}`, namespace: 'shop', status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'n', pod_ip: '10.0.0.1', created_at: '2026-11-14T00:00:00Z' }))
http.defaults.adapter = async (config) => {
  const params = (config.params ?? {}) as Params
  const ok = (data: unknown) => ({ status: 200, statusText: 'OK', headers: {}, config, data, request: {} })
  if (String(config.url) !== '/cluster/pods/page') {
    return ok(config.url === '/cluster/applications/members' ? { rows: [], apps: [], none: 0, not_read: 0 } : [])
  }
  server.asked.push(`${params.offset}+${params.limit}`)
  const fail = server.fail
  if (fail) {
    throw new AxiosError(`Request failed with status code ${fail.status}`, 'ERR_BAD_RESPONSE', config, {}, { status: fail.status, statusText: '', headers: {}, config, data: fail.data } as never)
  }
  const offset = Number(params.offset ?? 0)
  // an older server: app= is not among the filters it says it applied
  return ok({
    items: rows.slice(offset, offset + Number(params.limit)), total: rows.length,
    stats: { total: rows.length, ready: rows.length, not_ready: 0, pending: 0, terminating: 0, error: 0, restarted: 0, completed: 0, top_reasons: [] },
    revision: 'r1', source: 'index', filters: { app: params.app === 'old' ? undefined : params.app },
  })
}

const DOWN = { status: 503, data: { detail: 'the cluster cannot be reached' } }
const KEY = ['workloads', 'pods-page']

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => {
  Object.assign(server, { fail: null, asked: [] })
  resetForbidden()
  resetListStatus()
})

let m: Mounted
let qc: QueryClient
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
async function open(path = '/workloads/pods', retryDelay = 1) {
  qc = appQueryClient()
  qc.setDefaultOptions({ queries: { ...queryDefaults, retryDelay } })
  m = await mount(createElement(MemoryRouter, { initialEntries: [path] },
    createElement(QueryClientProvider, { client: qc },
      createElement(I18nextProvider, { i18n }, createElement(Pods)))))
  await wait(30)
}
afterEach(async () => { await m?.unmount(); qc?.clear(); await new Promise((r) => setTimeout(r, 120)) })

const read = async () => {
  await act(async () => { await qc.refetchQueries({ queryKey: KEY, type: 'active' }) })
  await wait(20)
}
const line = () => m.find('refresh-failed')
const names = () => m.findAll((n) => n.nodeName === 'SPAN' && /^pod-\d+$/.test(n.textContent)).map((n) => n.textContent)

describe('the failure line of the Pods list', () => {
  it('keeps the time of the first failure while the reads go on failing', async () => {
    await open()
    server.fail = DOWN
    await read()
    const said = () => [line()!.textContent, m.props(line()!).title]
    const first = said()
    await wait(1100)
    await read()
    expect(said()).toEqual(first)
    // a run that ended does not lend its time to the next
    server.fail = null
    await read()
    server.fail = DOWN
    await read()
    expect(said()).not.toEqual(first)
  })

  it('is not drawn where no row is: an older server answers every pod for an application', async () => {
    await open('/workloads/pods?app=old')
    server.fail = DOWN
    await read()
    expect(names()).toEqual([])
    expect(line()).toBeNull()
  })

  it('leaves the application filter to say its own failure', async () => {
    await open('/workloads/pods?app=shop')
    server.fail = { status: 503, data: { detail: 'busy', code: 'app_filter_busy' } }
    await read()
    expect(names().length).toBeGreaterThan(0)
    expect(m.find('app-filter-failure')).not.toBeNull()
    expect(line()).toBeNull()
  })

  it('leaves a refused label condition to its own line', async () => {
    await open('/workloads/pods?labels=app%3Dweb')
    server.fail = { status: 400, data: { detail: 'label_selector: bad' } }
    await read()
    expect(names().length).toBeGreaterThan(0)
    expect(m.find('pods-labels-refused')).not.toBeNull()
    expect(line()).toBeNull()
  })

  it('says the failure of a pressed Refresh before that of a later read', async () => {
    await open()
    server.fail = { status: 503, data: { detail: 'said by the refresh' } }
    const button = m.findAll((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Refresh')[0]
    await act(async () => { await (m.props(button).onClick as () => Promise<void>)() })
    await wait(600)
    server.fail = { status: 503, data: { detail: 'said by the poll' } }
    await read()
    expect(line()!.textContent).toContain('said by the refresh')
  })
})

// A page with a height: the table's box is what the failure line leaves, as in the flex column of the page. A frame runs
// the animation callbacks, then tells the resize observers, as a browser does.
describe('a page whose row count comes from its height', () => {
  type El = FakeNode & Record<string, unknown>
  const HEAD = 44, ROW = 44, LINE = 36, FITS = 17
  const rootOf = (n: FakeNode) => { let r = n; while (r.parentNode) r = r.parentNode; return r }
  const has = (n: FakeNode, id: string): boolean => n.attributes?.['data-testid'] === id || n.childNodes.some((c) => has(c, id))
  const raf = new Map<number, () => void>()
  let rafId = 0
  class Watch {
    static all = new Set<Watch>()
    els = new Map<El, number>()
    constructor(public cb: () => void) { Watch.all.add(this) }
    observe(el: El) { this.els.set(el, NaN) }
    unobserve(el: El) { this.els.delete(el) }
    disconnect() { this.els.clear(); Watch.all.delete(this) }
    static tell() {
      for (const w of [...Watch.all]) {
        let changed = false
        for (const [el, was] of w.els) {
          const now = el.clientHeight as number
          if (!Object.is(now, was)) { w.els.set(el, now); changed = true }
        }
        if (changed) w.cb()
      }
    }
  }
  const doc = document as unknown as { createElement: (tag: string) => El }
  const plain = doc.createElement
  beforeEach(() => {
    raf.clear()
    Watch.all.clear()
    vi.stubGlobal('ResizeObserver', Watch)
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => { raf.set(++rafId, f); return rafId })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { raf.delete(id) })
    doc.createElement = (tag) => {
      const n = plain(tag)
      const isBody = () => String(n.attributes.class ?? '').includes('overflow-x-auto flex-1')
      const at = () => (n.parentNode ? n.parentNode.childNodes.indexOf(n) : 0)
      Object.defineProperty(n, 'clientHeight', { configurable: true, get: () => (isBody() ? HEAD + FITS * ROW + 6 - (has(rootOf(n), 'refresh-failed') ? LINE : 0) : 0) })
      Object.defineProperty(n, 'nextElementSibling', { configurable: true, get: () => n.parentNode?.childNodes[at() + 1] ?? null })
      Object.assign(n, { clientTop: 0, scrollTop: 0, scrollWidth: 0, offsetHeight: tag.toLowerCase() === 'thead' ? HEAD : 0 })
      n.getBoundingClientRect = () => (n.nodeName === 'TR' && n.parentNode?.nodeName === 'TBODY'
        ? { top: HEAD + at() * ROW, bottom: HEAD + (at() + 1) * ROW, height: ROW, width: 0, left: 0, right: 0 }
        : { top: 0, bottom: 0, height: 0, width: 0, left: 0, right: 0 })
      return n
    }
  })
  afterEach(() => { doc.createElement = plain })
  const frames = async (n: number, each: () => void = () => {}) => {
    for (let i = 0; i < n; i++) {
      await act(async () => { const run = [...raf.values()]; raf.clear(); for (const f of run) f() })
      await act(async () => { Watch.tell() })
      await act(async () => { await new Promise((r) => setTimeout(r, 16)) })
      each()
    }
  }
  const pager = () => m.find('list-pager')!
  const perPage = () => Number(pager().attributes['data-rows-per-page'])
  const pageText = () => /(\d+ \/ \d+)/.exec(pager().childNodes.at(-1)?.textContent ?? '')?.[1]
  const screen = () => ({ page: pageText(), perPage: perPage(), rows: names().length, first: names()[0] })

  async function pageThree(staysLong: boolean) {
    await open('/workloads/pods', 1000)
    await frames(6)
    for (let p = 2; p <= 3; p++) {
      await m.click(m.findAll((n) => n.nodeName === 'BUTTON' && n.attributes['aria-label'] === en.common.next)[0])
      await frames(6)
    }
    // what the cache does by itself to the blocks of the pages turned past, five minutes later (gcTime)
    if (staysLong) qc.removeQueries({ queryKey: KEY, type: 'inactive' })
  }

  it.each([['the earlier block still cached', false], ['the earlier block gone from the cache', true]] as const)(
    'keeps its rows and its page when a read fails, %s', async (_what, staysLong) => {
      await pageThree(staysLong)
      const shown = screen()
      expect(shown).toMatchObject({ page: '3 / 12', perPage: FITS, rows: FITS })
      const block = server.asked.at(-1)
      server.fail = DOWN
      await act(async () => { await qc.refetchQueries({ queryKey: KEY, type: 'active' }) })
      server.asked = []
      const started = Date.now()
      await frames(100, () => {
        expect(line()).not.toBeNull()
        expect(screen()).toEqual(shown)
      })
      // nothing beyond the 3 s poll (and its one retry) of the block already shown
      expect(server.asked.filter((asked) => asked !== block)).toEqual([])
      expect(server.asked.length).toBeLessThanOrEqual(2 * Math.floor((Date.now() - started) / 3000))
    }, 30_000)

  it('is fitted again after a read that works', async () => {
    await pageThree(false)
    server.fail = DOWN
    await act(async () => { await qc.refetchQueries({ queryKey: KEY, type: 'active' }) })
    await frames(10)
    server.fail = null
    await act(async () => { await qc.refetchQueries({ queryKey: KEY, type: 'active' }) })
    await frames(40)
    expect(line()).toBeNull()
    expect(screen()).toMatchObject({ page: '3 / 12', perPage: FITS, rows: FITS })
  }, 30_000)
})
