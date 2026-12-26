import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import type { ClusterIssue } from '@/services/api/types'
import { addDashboardsStrings } from '../strings'
import { DRAWN_KINDS, type Panel } from '../model'
import { PANEL_BODIES } from './bodies'
import IssuesPanel from './IssuesPanel'
import { ISSUES_EVERY_MS, isSelfRead, issuesOptions, readsNoQueries, SELF_READ_KINDS } from './listKinds'
import { issueOpens, issuesRows, issuesTold } from './issuesList'

// 10-5: the console's issue check as a panel. Its rows are the console's own (/cluster/issues, the rows the `issues` AI
// tool reads), in the console's order, and it reads only while it is on the screen.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (el: ReactElement): string => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))
const attr = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1])

const issue = (id: string, severity: ClusterIssue['severity'], kind: string, over: Partial<ClusterIssue> = {}): ClusterIssue => ({ id, kind, name: id, severity, ...over })
const FOUND: ClusterIssue[] = [
  issue('i1', 'info', 'Pod'), issue('w1', 'warning', 'Deployment', { namespace: 'shop', reason: 'ReplicasBelowDesired', message: '1/3 ready' }),
  issue('c2', 'critical', 'Pod', { namespace: 'shop', reason: 'CrashLoopBackOff', restarts: 9 }), issue('c1', 'critical', 'Node'), issue('w0', 'warning', 'Zebra'),
]
const panel = (options: Record<string, unknown> = {}): Panel => ({ kind: 'issues', options })

describe('the checks list is a self-reading kind', () => {
  it('is drawn, has a body, takes no query and is told apart from the others', () => {
    expect(DRAWN_KINDS).toContain('issues')
    expect(SELF_READ_KINDS).toContain('issues')
    expect(isSelfRead('issues') && readsNoQueries('issues')).toBe(true)
    expect(PANEL_BODIES.issues).toBe(IssuesPanel)
  })

  it('has options with limits: rows 1 to 50 (10), a severity or all, a namespace', () => {
    expect(issuesOptions(panel())).toEqual({ maxItems: 10, severity: '', namespace: '' })
    expect(issuesOptions(panel({ maxItems: 500, severity: 'critical', namespace: ' shop ' }))).toEqual({ maxItems: 50, severity: 'critical', namespace: 'shop' })
    expect(issuesOptions(panel({ maxItems: 0, severity: 'bogus', namespace: 7 }))).toEqual({ maxItems: 10, severity: '', namespace: '' })
  })
})

describe('its rows are the console\'s', () => {
  const opts = issuesOptions(panel())
  it('are in the console\'s order: severity, then the kind\'s place, then the id', () => {
    // the same order pages/dashboard/issues.ts gives the Issues window (a module does not import the console, so this is the order written out): critical before warning before info; Node, Deployment, … Pod, then a kind the console does not name; the id last
    expect(issuesRows(FOUND, opts).rows.map((r) => r.id)).toEqual(['c1', 'c2', 'w1', 'w0', 'i1'])
  })

  it('keep a severity, cut at maxItems and say how many there were, whatever was left out', () => {
    expect(issuesRows(FOUND, issuesOptions(panel({ severity: 'critical' }))).rows.map((r) => r.id)).toEqual(['c1', 'c2'])
    const cut = issuesRows(FOUND, issuesOptions(panel({ maxItems: 2 })))
    expect(cut.rows).toHaveLength(2)
    expect(cut.total).toBe(5)
    expect(cut.counts).toEqual({ critical: 2, warning: 2, info: 1 })
    expect(issuesRows(undefined, opts)).toEqual({ rows: [], total: 0, counts: { critical: 0, warning: 0, info: 0 } })
  })

  it('open a drawer for an object only, not for a Collector row (a list the check could not read)', () => {
    expect(issueOpens(issue('a', 'info', 'Pod'))).toBe(true)
    expect(issueOpens(issue('a', 'warning', 'Collector'))).toBe(false)
    expect(issueOpens(issue('', 'warning', 'Pod', { name: '' }))).toBe(false)
  })
})

describe('a list the check could not read', () => {
  const unread = issue('Collector/nodes', 'info', 'Collector', { name: 'nodes', reason: 'ListFailed', message: 'nodes is forbidden' })

  it('stays when a severity is kept, so the list never says it found nothing', () => {
    for (const severity of ['critical', 'warning']) {
      expect(issuesRows([unread, issue('i1', 'info', 'Pod')], issuesOptions(panel({ severity }))).rows.map((r) => r.id)).toEqual(['Collector/nodes'])
    }
  })
})

describe('what the chat is told of the checks list', () => {
  const unread = issue('Collector/nodes', 'info', 'Collector', { name: 'nodes', reason: 'ListFailed', message: 'nodes is forbidden' })
  const told = (issues: ClusterIssue[], options: Record<string, unknown>) => {
    const rows = issuesRows(issues, issuesOptions(panel(options))).rows
    return issuesTold({ state: 'shown', items: rows.length }, issues, rows)
  }

  it('does not count an unread list as an issue, and says which list', () => {
    expect(told([unread], { severity: 'critical' })).toEqual({ state: 'shown', items: 0, issues_unread: ['nodes: nodes is forbidden'] })
    expect(told([issue('c1', 'critical', 'Node')], { severity: 'critical' })).toEqual({ state: 'shown', items: 1 })
  })

  it('says the unread list that the cut left out', () => {
    expect(told([issue('c1', 'critical', 'Node'), unread], { maxItems: 1 })).toEqual({ state: 'shown', items: 1, issues_unread: ['nodes: nodes is forbidden'] })
  })
})

describe('the panel', () => {
  const base = { title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 1, cluster: 'c' }
  const drawn = (active: boolean, seed?: ClusterIssue[], options: Record<string, unknown> = {}) => {
    const client = new QueryClient()
    if (seed) client.setQueryData(['dashboards', 'issues', 'c', ''], { window_minutes: 60, generated_at: '', issues: seed })
    const html = draw(createElement(QueryClientProvider, { client }, createElement(IssuesPanel, { ...base, panel: panel(options), active })))
    return { html, client }
  }

  it('draws the rows worst first with the severity in words, where they came from and how many were left out', () => {
    const { html } = drawn(true, FOUND, { maxItems: 3 })
    expect(attr(html, 'data-severity')).toEqual(['critical', 'critical', 'warning'])
    expect(html).toContain('>Critical<')
    expect(html).toContain('the console&#x27;s issue check')
    expect(html).toContain('The first 3 of 5 are shown.')
    expect(html).toContain('CrashLoopBackOff')
  })

  it('says so when nothing is found', () => {
    expect(drawn(true, [], {}).html).toContain('No issue found.')
  })

  it('reads while it is on the screen, once a minute, and not at all while it is not', () => {
    const on = drawn(true)
    const off = drawn(false)
    const opt = (c: QueryClient) => c.getQueryCache().find({ queryKey: ['dashboards', 'issues', 'c', ''] })?.options as { enabled?: boolean } | undefined
    expect(opt(on.client)?.enabled).toBe(true)
    expect(opt(off.client)?.enabled).toBe(false)
    expect(ISSUES_EVERY_MS).toBe(60_000)
  })

  it('reads nothing for a panel with no cluster', () => {
    const client = new QueryClient()
    draw(createElement(QueryClientProvider, { client }, createElement(IssuesPanel, { ...base, cluster: '', panel: panel(), active: true })))
    const q = client.getQueryCache().find({ queryKey: ['dashboards', 'issues', '', ''] })
    expect((q?.options as { enabled?: boolean } | undefined)?.enabled).toBe(false)
  })

  it('writes a variable namespace before the read, and sends none that stays unresolved', () => {
    const client = new QueryClient()
    const props = { ...base, panel: panel({ namespace: '$ns' }), active: true }
    const held = (text: string) => ({ text: text.replace('$ns', 'shop'), values: [] })
    const html = draw(createElement(QueryClientProvider, { client }, createElement(IssuesPanel, { ...props, writeText: held })))
    expect(client.getQueryCache().find({ queryKey: ['dashboards', 'issues', 'c', 'shop'] })?.options).toMatchObject({ enabled: true })
    expect(html).not.toContain('issues-namespace-unset')
    const open = new QueryClient()
    const unset = draw(createElement(QueryClientProvider, { client: open }, createElement(IssuesPanel, props)))
    expect(unset).toContain('issues-namespace-unset')
    expect((open.getQueryCache().find({ queryKey: ['dashboards', 'issues', 'c', '$ns'] })?.options as { enabled?: boolean } | undefined)?.enabled).toBe(false)
  })
})
