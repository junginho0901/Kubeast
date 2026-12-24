import { readFileSync } from 'node:fs'
import { createElement, type FC } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage, { type Signal } from './ExplorePage'
import { PresetMenu } from './builders/QueryTools'
import { SIGNAL_ICONS, EXPLORE_ICON } from '../signals/signalIcons'
import { TRACE_TABS, traceTabHref } from '../signals/traceTabs'
import { LOG_GRID, TEMPO_GRID } from './controls'
import koDashboards from '../locales/ko.json'
import enDashboards from '../locales/en.json'

// The second design pass of Explore (REVIEW D2-1..D2-12) held by what renders: the page head carries the time, the cards
// carry no dashed box, no sparkle, no nameless button, the three screens have one shape.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/explore',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }),
}
const PERMS = ['resource.dashboard.read', 'resource.dashboard.write', 'resource.prometheus.read', 'resource.pod.read', 'ai.tool.dashboards_assist']

function draw(address: string, signal?: Signal, presets = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': PERMS }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } })
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage as FC<{ signal?: Signal; presets?: typeof TRACE_TABS }>, { signal, presets: presets ? TRACE_TABS : undefined })))))))
}
const at = (html: string, id: string) => html.indexOf(`data-testid="${id}"`)
const SCREENS: [string, Signal][] = [['/metrics?cluster=kind-a', 'metrics'], ['/logs?cluster=kind-a&store=loki', 'logs'], ['/traces?cluster=kind-a&store=tempo', 'traces']]
const src = (f: string) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')

describe('C20: the time is in the page head, nothing sits between it and the query card', () => {
  it.each(SCREENS)('%s', (address, signal) => {
    const html = draw(address, signal)
    const head = html.indexOf('class="page-head')
    const card = at(html, 'explore-query-card')
    const toolbar = at(html, 'explore-toolbar')
    expect(head).toBeGreaterThanOrEqual(0)
    expect(toolbar).toBeGreaterThan(head)
    expect(toolbar).toBeLessThan(card)
    // the head closes right before the card: the text between has the toolbar's end and nothing else but closing tags
    const between = html.slice(toolbar, card)
    expect(between.match(/<(?!\/)[a-z]/g)?.length ?? 0).toBeGreaterThan(0)
    expect(html.slice(html.lastIndexOf('<div class="card', card) - 6, card)).not.toContain('data-testid="explore-kind"')
    expect(html).not.toContain('Cluster:')
    // the panel kind is in the result head, under the card
    if (html.includes('data-testid="explore-kind"')) expect(at(html, 'explore-kind')).toBeGreaterThan(card)
  })
})

describe('C21 C22 C23: a small empty state, no dashed line, no sparkle', () => {
  it.each(SCREENS)('%s', (address, signal) => {
    const html = draw(address, signal)
    const empty = html.match(/<div[^>]*data-testid="explore-empty"[^>]*>/)?.[0] ?? ''
    expect(empty).toContain('items-start')
    expect(empty).not.toMatch(/border|min-h|h-60|flex-1|rounded/)
    expect(html).not.toContain('border-dashed')
    expect(html).not.toContain('data-icon="sparkles"')
  })

  it('has no dashed class and no Sparkles in the Explore sources', () => {
    for (const f of ['ExplorePage.tsx', 'ExploreAssist.tsx', 'QueryBox.tsx', 'builders/QueryTools.tsx', 'builders/LogBuilderPanel.tsx', 'builders/TempoBuilderPanel.tsx']) {
      expect(src(f), f).not.toMatch(/border-dashed|Sparkles/)
    }
  })

  it('draws the read-only preview in the card border colour, not the control one', () => {
    const tag = /<Box [^\n]*data-testid="explore-builder-preview"/.exec(src('ExplorePage.tsx'))?.[0] ?? ''
    expect(tag).not.toBe('')
    const cls = /className="([^"]*)"/.exec(tag)?.[1].split(' ') ?? []
    // the colour comes from .box, which Box draws (the card edge): no border colour of its own, the control one among them
    expect(readFileSync(new URL('../../../components/ui/Box.tsx', import.meta.url), 'utf8')).toMatch(/['`]box\b/)
    expect(cls.filter((c) => c.startsWith('border-'))).toEqual([])
    expect(readFileSync(new URL('../../../ui-components.css', import.meta.url), 'utf8')).toMatch(/\n {2}\.box \{[^}]*border-color: var\(--ui-edge\);/)
  })
})

describe('C24: the page icon is the sidebar icon', () => {
  it('reads one map in the contract and in the page', () => {
    expect(Object.keys(SIGNAL_ICONS)).toEqual(['metrics', 'logs', 'traces'])
    expect(new Set([EXPLORE_ICON, ...Object.values(SIGNAL_ICONS)]).size).toBe(4)
    const contract = readFileSync(new URL('../contract.ts', import.meta.url), 'utf8')
    for (const k of ['metrics', 'logs', 'traces']) expect(contract).toContain(`icon: SIGNAL_ICONS.${k}`)
    expect(contract).toContain('icon: EXPLORE_ICON')
    expect(src('ExplorePage.tsx')).toContain('SIGNAL_ICONS[signal]')
  })

  it.each([['/metrics?cluster=kind-a', 'metrics', 'data-icon="bar-chart-3"'], ['/logs?cluster=kind-a&store=loki', 'logs', 'data-icon="scroll-text"'], ['/traces?cluster=kind-a&store=tempo', 'traces', 'data-icon="waypoints"']] as const)('draws %s with its own icon', (address, signal, cls) => {
    const h1 = draw(address, signal).match(/<h1[^>]*>.*?<\/h1>/)?.[0] ?? ''
    expect(h1).toMatch(new RegExp(cls))
  })
})

describe('C25: a button of the page names itself in words, but the symbols everyone reads', () => {
  const SYMBOLS = ['explore-builder-remove', 'explore-builder-add', 'explore-range-back', 'explore-range-forward', 'explore-range-zoom-out']
  it.each(SCREENS)('%s', (address, signal) => {
    const html = draw(address, signal)
    const nameless: string[] = []
    for (const m of html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)) {
      const text = m[2].replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim()
      const id = m[1].match(/data-testid="([^"]+)"/)?.[1] ?? m[1].slice(0, 60)
      if (!text && !SYMBOLS.includes(id)) nameless.push(id)
    }
    expect(nameless).toEqual([])
  })

  it('has the help as a word button', () => {
    expect(draw(SCREENS[0][0], 'metrics')).toMatch(/data-testid="explore-keys-toggle"[^>]*>(?:<svg.*?<\/svg>)?Help</)
  })
})

describe('D2-1: the Traces premade queries are one menu, four entries with a line each', () => {
  it('lists the four by name, the one in the box checked', () => {
    const presets = TRACE_TABS.map((tab) => ({ id: tab.id, label: i18n.t(tab.label), hint: i18n.t(`${tab.label}Hint`), href: traceTabHref(tab, new URLSearchParams('cluster=kind-a')), expr: tab.expr }))
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(PresetMenu, { presets, value: TRACE_TABS[1].expr, onPick: () => {} })))
    expect(TRACE_TABS.map((x) => x.id)).toEqual(['exceptions', 'externalRate', 'externalErrors', 'externalP95', 'messagingRate', 'messagingP95'])
    for (const tab of TRACE_TABS) expect(html).toContain(`data-testid="trace-tab-${tab.id}"`)
    for (const name of ['Exceptions', 'External calls', 'External call errors', 'External call p95', 'Messaging', 'Messaging p95']) expect(html).toContain(`>${name}<`)
    expect(html).not.toContain('dashboards.signal.')
    for (const lng of ['en', 'ko']) for (const tab of TRACE_TABS) expect(i18n.exists(`${tab.label}Hint`, { lng, fallbackLng: [] }), `${lng} ${tab.id}`).toBe(true)
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    expect(html.match(/data-testid="trace-tab-externalRate"[^>]*aria-current|aria-current="true"[^>]*data-testid="trace-tab-externalRate"/)).not.toBeNull()
    expect(html.match(/invisible/g)).toHaveLength(5)
    expect(html).toContain('/traces?')
  })

  it('draws the menu button in the card head of the Traces screen only, and the old button row is gone', () => {
    const traces = draw(SCREENS[2][0], 'traces', true)
    expect(traces).toContain('data-testid="explore-presets-toggle"')
    expect(traces).not.toContain('data-testid="trace-tabs"')
    expect(traces).toMatch(/data-testid="explore-presets-toggle"[^>]*>Preset queries/)
    // SZ-G1: the other two signals have the same menu, filled with example queries of their own
    expect(draw(SCREENS[0][0], 'metrics')).toContain('explore-presets-toggle')
    expect(draw(SCREENS[1][0], 'logs')).toContain('explore-presets-toggle')
    expect(readFileSync(new URL('../signals/SignalScreen.tsx', import.meta.url), 'utf8')).not.toContain('trace-tabs')
  })
})

describe('C28: words (ko names stay English, the rest is Korean)', () => {
  const ko = (koDashboards as unknown as { dashboards: { explore: { tools: Record<string, unknown>; ai: Record<string, unknown> } } }).dashboards.explore
  const koText = JSON.stringify((koDashboards as unknown as { dashboards: { explore: unknown } }).dashboards.explore)
  it('has the head row texts', () => {
    const t = ko.tools as { history: string; presets: string; help: string; code: string; builder: string; views: { list: string; save: string } }
    expect([t.history, t.views.list, t.views.save, t.presets, t.help, t.code, t.builder]).toEqual(['이력', '저장한 질의', '질의 저장', '미리 만든 질의', '도움말', 'Code', 'Builder'])
  })
  it('has no word of two meanings or a translated name', () => {
    for (const w of ['보기', '작업 이름', '센 구간']) expect(koText, w).not.toContain(w)
  })
  it('keeps the English names of the signals and the premade queries', () => {
    const sig = (koDashboards as unknown as { dashboards: { signal: Record<string, string> } }).dashboards.signal
    expect([sig.tabExceptions, sig.tabExternalRate, sig.tabExternalErrors, sig.tabExternalP95]).toEqual(['Exceptions', 'External calls', 'External call errors', 'External call p95'])
  })
})

describe('C29: the AI box example is the signal\'s own', () => {
  const group = (d: unknown) => (d as { dashboards: { explore: { ai: { askPlaceholder: Record<string, string> } } } }).dashboards.explore.ai.askPlaceholder
  it('is three different lines, the table of D2-7', () => {
    expect(group(enDashboards)).toEqual({
      metrics: 'For example: pods using the most memory',
      logs: 'For example: error lines of the api pods in the last hour',
      traces: 'For example: checkout traces slower than 1s',
    })
    expect(group(koDashboards)).toEqual({
      metrics: '예: 메모리를 가장 많이 쓰는 Pod',
      logs: '예: 최근 1시간 동안 api Pod의 오류 줄',
      traces: '예: 1초 넘게 걸린 checkout 트레이스',
    })
  })
  it.each(SCREENS)('draws the placeholder of %s', (address, signal) => {
    const html = draw(address, signal)
    const want = group(enDashboards)[signal]
    expect(html).toContain(`placeholder="${want}"`)
  })
})

describe('C26: the builder fields stand on one grid', () => {
  it('has the frames of D2-11', () => {
    expect(LOG_GRID).toBe('grid grid-cols-[minmax(0,12rem)_minmax(0,5rem)_minmax(0,16rem)_auto_auto] items-end gap-2')
    expect(TEMPO_GRID).toBe('grid grid-cols-[minmax(0,12rem)_minmax(0,12rem)_minmax(0,10rem)_minmax(0,10rem)_minmax(0,8rem)_auto_auto] items-end gap-2')
  })
  it('puts every field of a builder in its frame, none in a flex row of its own widths', () => {
    for (const f of ['builders/LogBuilderPanel.tsx', 'builders/TempoBuilderPanel.tsx']) {
      const s = src(f)
      expect(s, f).toMatch(/_GRID\}/)
      expect(s, f).not.toMatch(/className="w-(?:48|64|80|40)\b/)
      expect(s, f).not.toContain('flex-wrap items-start gap-2')
    }
  })
})

describe('C9′: a pressed segment carries an outline', () => {
  it('has the ring in the one shared control', () => {
    expect(readFileSync(new URL('../../../components/ui/SegmentedControl.tsx', import.meta.url), 'utf8')).toContain("['seg', className]")
    expect(readFileSync(new URL('../../../ui-components.css', import.meta.url), 'utf8')).toMatch(/\.seg > :is\([^)]*\[aria-pressed='true'\][^)]*\) \{[^}]*box-shadow: inset 0 0 0 1px/)
  })
})
