import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { editLayer, historyLayer, importLayer, reportCounts, unreadableLayer, unreadableState, versionUnreadableLayer } from './screenLayers'
import { documentQueriesShown, panelShown, requestQueriesShown } from './panelState'
import { dashboardLayer } from './dashboardLayer'
import type { PanelRead } from './usePanelResult'
import { enforceTokenBudget, MAX_LAYER_BYTES } from '@/utils/aiContext/tokenBudget'

// What the dashboards screens other than the list tell the floating chat, and the guard that every screen the module's
// contract routes to does tell it something.

const ID = '00000000-0000-4000-8000-000000000001'
const REPORT = { panels: 3, preserved: ['a', 'b'], dropped: ['x'], adjusted: [{ path: '/p', reason: 'unit' }], unsupported: [] }

describe('a dashboard that could not be read', () => {
  it('says not found, refused or failed, with the reason the screen shows', () => {
    expect(unreadableState(404)).toBe('not_found')
    expect(unreadableState(403)).toBe('refused')
    expect(unreadableState(500)).toBe('failed')
    expect(unreadableState(undefined)).toBe('failed')
    expect(unreadableLayer('dashboard', ID, 'failed', 'boom').summary).toBe(`Dashboard ${ID}: the dashboards service failed the read: boom`)
    expect(importLayer({ fileName: '', bytes: new TextEncoder().encode('한').length, cluster: 'c1', visibility: 'private' }).data).toMatchObject({ text_bytes: 3 })
    const gone = unreadableLayer('dashboard', ID, 'not_found', 'not found')
    expect(gone.summary).toBe(`Dashboard ${ID}: the dashboard was not found`)
    expect(gone.data).toMatchObject({ screen: 'dashboard', dashboard_id: ID, state: 'not_found' })
    expect(unreadableLayer('dashboard_edit', ID, 'refused', 'You do not hold resource.dashboard.read').summary).toContain('refused the read: You do not hold')
    expect(versionUnreadableLayer(ID, 4, 'not_found', '').summary).toBe(`Version 4 of dashboard ${ID} is no longer kept`)
  })
})

describe('the editor', () => {
  it('tells the draft by title and kind, whether it is saved, and the last save', () => {
    const layer = editLayer({ isNew: false, id: ID, title: 'Web', cluster: 'c1', version: 3, dirty: true, tab: 'layout', panels: [{ title: 'CPU', kind: 'timeseries' }], variables: 2, saved: { kind: 'conflict', reason: 'another save' } })
    expect(layer.summary).toBe('Editing dashboard Web (version 3) on c1 · 1 panels, 2 variables · unsaved changes · last save: conflict (another save)')
    expect(layer.data).toMatchObject({ screen: 'dashboard_edit', new: false, dashboard_id: ID, base_version: 3, unsaved_changes: true, panels: [{ title: 'CPU', kind: 'timeseries' }] })
    const fresh = editLayer({ isNew: true, id: '', title: '', cluster: '*', dirty: false, tab: 'settings', panels: [], variables: 0 })
    expect(fresh.summary).toContain('a new dashboard')
    expect(fresh.data).not.toHaveProperty('dashboard_id')
  })
  it('cuts a long panel list and says so', () => {
    const panels = Array.from({ length: 45 }, (_, i) => ({ title: `p${i}`, kind: 'stat' }))
    const layer = editLayer({ isNew: false, id: ID, title: 'Big', cluster: 'c1', version: 1, dirty: false, tab: 'layout', panels, variables: 0 })
    expect(layer.data).toMatchObject({ panels_total: 45, panels_cut: true })
    expect((layer.data?.panels as unknown[]).length).toBe(30)
  })
})

describe('the history', () => {
  it('tells the versions, the one open and the last restore', () => {
    const rows = [{ version: 3, author_user_id: 'u1', message: '', created_at: '2026-12-09T00:00:00Z' }, { version: 2, author_user_id: '', message: 'first', created_at: '2026-12-08T00:00:00Z' }]
    const layer = historyLayer({ id: ID, title: 'Web', current: 3, rows, viewing: 2, restored: { kind: 'missing', reason: 'gone' } })
    expect(layer.summary).toBe('History of dashboard Web: 2 versions, current 3, version 2 open · last restore: missing (gone)')
    expect(layer.data?.versions).toEqual([{ version: 3, saved_at: '2026-12-09T00:00:00Z', by: 'u1' }, { version: 2, saved_at: '2026-12-08T00:00:00Z', note: 'first' }])
  })
})

describe('the import', () => {
  it('tells what Check answered with the report numbers, and the import', () => {
    expect(reportCounts(REPORT)).toEqual({ panels: 3, preserved: 2, dropped: 1, adjusted: 1, unsupported: 0 })
    const checked = importLayer({ fileName: 'a.json', bytes: 120, cluster: 'c1', visibility: 'private', check: { kind: 'preview', valid: true, problems: 0, report: REPORT } })
    expect(checked.summary).toBe('Import a Grafana dashboard to c1 · check would store it')
    expect(checked.data).toMatchObject({ screen: 'dashboard_import', file: 'a.json', report: { panels: 3, dropped: 1 } })
    expect(importLayer({ fileName: '', bytes: 0, cluster: '*', visibility: 'shared' }).summary).toBe('Import a Grafana dashboard to any cluster · nothing pasted yet')
    expect(importLayer({ fileName: '', bytes: 9, cluster: 'c1', visibility: 'private', local: 'not JSON' }).summary).toContain('not sendable: not JSON')
    const done = importLayer({ fileName: '', bytes: 9, cluster: 'c1', visibility: 'private', result: { kind: 'nameTaken', reason: 'taken' } })
    expect(done.summary).toContain('import nameTaken: taken')
  })
})

describe('a panel tells its queries', () => {
  const read: PanelRead = { result: { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1], values: [1] }], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
  it('as the screen lists them, cut when long and counted past four', () => {
    const long = 'x'.repeat(400)
    const told = panelShown(read, 'CPU', 'timeseries', [
      { kind: 'prometheus', refId: 'A', expr: 'up' }, { kind: 'logs', refId: 'B', expr: long }, { kind: 'trace', refId: 'C' }, { kind: 'prometheus', refId: 'D', expr: 'a' },
      { kind: 'prometheus', refId: 'E', expr: 'b' }, { kind: 'prometheus', refId: 'F', expr: 'c' },
    ])
    expect(told.queries).toEqual([{ ref: 'A', source: 'prometheus', expr: 'up' }, { ref: 'B', source: 'loki', expr: 'x'.repeat(300), cut: true }, { ref: 'D', source: 'prometheus', expr: 'a' }, { ref: 'E', source: 'prometheus', expr: 'b' }])
    expect(told.queries_more).toBe(1)
    expect(panelShown(read, 'CPU', 'timeseries')).not.toHaveProperty('queries')
  })
  it('from the document before the panel is read, without the hidden ones', () => {
    expect(documentQueriesShown([{ refId: 'A', expr: 'up' }, { refId: 'B', expr: 'down', hide: true }, { refId: 'C', store: 'loki', expr: '{a="b"}' }]))
      .toEqual({ queries: [{ ref: 'A', source: 'prometheus', expr: 'up' }, { ref: 'C', source: 'loki', expr: '{a="b"}' }] })
    expect(requestQueriesShown([{ kind: 'skipped', refId: 'A', store: 'loki' }])).toEqual({})
  })
  it('reaches the dashboard layer with the panel', () => {
    const told = panelShown(read, 'CPU', 'timeseries', [{ kind: 'prometheus', refId: 'A', expr: 'up' }])
    const layer = dashboardLayer({ id: ID, title: 'Web', cluster: 'c1', from: 'now-1h', to: 'now', panels: 1, state: 'shown' }, { cpu: told })
    expect(layer.data?.panels).toEqual([{ name: 'cpu', ...told }])
    expect(layer.data).toMatchObject({ range: { from: 'now-1h', to: 'now' } })
  })
})

describe('a big dashboard keeps its facts inside the layer budget', () => {
  const read: PanelRead = { result: { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1], values: [1] }], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
  const requests = ['A', 'B', 'C', 'D'].map((refId) => ({ kind: 'prometheus', refId, expr: 'q'.repeat(300) }))
  const panels = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, panelShown(read, `Panel ${i}`, 'timeseries', requests)]))
  const layer = dashboardLayer({ id: ID, title: 'Big', cluster: 'c1', from: 'now-1h', to: 'now', panels: 40, state: 'shown' }, panels)

  it('fits 8 KiB, so the layer is not replaced by the truncation marker', () => {
    const out = enforceTokenBudget({ source: 'base', summary: layer.summary, data: layer.data })
    expect(new TextEncoder().encode(JSON.stringify(out.data)).length).toBeLessThanOrEqual(MAX_LAYER_BYTES)
    expect(out.data).not.toHaveProperty('__truncated__')
  })
  it('keeps the id, cluster, range, panel states and every panel state; the later panels lose their queries and are counted', () => {
    const data = layer.data as Record<string, unknown> & { panels: Array<Record<string, unknown>> }
    expect(data).toMatchObject({ dashboard_id: ID, cluster: 'c1', range: { from: 'now-1h', to: 'now' }, panel_states: { shown: 40 }, panels_total: 40 })
    expect(data.panels).toHaveLength(40)
    expect(data.panels.every((p) => p.state === 'shown')).toBe(true)
    expect(data.panels[0]).toHaveProperty('queries')
    expect(data.panels[39]).not.toHaveProperty('queries')
    const kept = data.panels.reduce((n, p) => n + ((p.queries as unknown[] | undefined)?.length ?? 0), 0)
    expect(kept + (data.queries_omitted as number)).toBe(160)
  })
  it('a panel that lost its queries says how many; a panel that never had any says nothing', () => {
    const noQueries = panelShown(read, 'Plain', 'timeseries', [])
    const mixed = dashboardLayer({ id: ID, title: 'Big', cluster: 'c1', from: 'now-1h', to: 'now', panels: 41, state: 'shown' }, { plain: noQueries, ...panels })
    const data = mixed.data as Record<string, unknown> & { panels: Array<Record<string, unknown>> }
    const cut = data.panels.filter((p) => !p.queries && p.name !== 'plain')
    expect(cut.length).toBeGreaterThan(0)
    expect(cut.every((p) => typeof p.queries_omitted === 'number' && (p.queries_omitted as number) > 0)).toBe(true)
    expect(data.panels.filter((p) => p.queries).every((p) => !('queries_omitted' in p))).toBe(true)
    expect(data.panels.find((p) => p.name === 'plain')).not.toHaveProperty('queries_omitted')
    expect(cut.reduce((n, p) => n + (p.queries_omitted as number), 0)).toBe(data.queries_omitted)
    expect(new TextEncoder().encode(JSON.stringify(enforceTokenBudget({ source: 'base', summary: mixed.summary, data: mixed.data }).data)).length).toBeLessThanOrEqual(MAX_LAYER_BYTES)
  })
  it('a small dashboard keeps every query and says nothing omitted', () => {
    const small = dashboardLayer({ id: ID, title: 'S', cluster: 'c1', from: 'now-1h', to: 'now', panels: 2, state: 'shown' }, { a: panels.p0, b: panels.p1 })
    expect(small.data).not.toHaveProperty('queries_omitted')
    expect((small.data as { panels: Array<{ queries: unknown[] }> }).panels[1].queries).toHaveLength(4)
  })
})

// Every screen the contract routes to tells the floating chat something: its page, or a file it imports from this module,
// calls useAIContext. A screen added to the contract without a layer fails here, with the e2e guard (E2E_MODULES_ON).
describe('every screen of the module has a layer', () => {
  const contract = readFileSync(join(__dirname, 'contract.ts'), 'utf8')
  const pages = [...contract.matchAll(/lazy\(\(\) => import\('(\.\/[^']+)'\)\)/g)].map((m) => m[1])
    .filter((p) => /Page$/.test(p))
  const sourceOf = (rel: string) => {
    const file = [join(__dirname, `${rel}.tsx`), join(__dirname, `${rel}.ts`)].find(existsSync)
    return file ? { file, text: readFileSync(file, 'utf8') } : null
  }
  it('reads the pages of the contract', () => {
    expect(pages.length).toBeGreaterThanOrEqual(6)
  })
  it.each(pages)('%s', (rel) => {
    const page = sourceOf(rel)
    expect(page, `${rel} exists`).not.toBeNull()
    const own = page as NonNullable<typeof page>
    const imported = [...own.text.matchAll(/from '(\.[^']+)'/g)].map((m) => join(dirname(own.file), m[1]))
      .map((p) => [`${p}.tsx`, `${p}.ts`].find(existsSync)).filter((p): p is string => !!p).map((p) => readFileSync(p, 'utf8'))
    expect([own.text, ...imported].some((text) => text.includes('useAIContext(')), `${rel} or a file it imports calls useAIContext`).toBe(true)
  })
})

describe('the editor, with reads that did not answer', () => {
  it('names them before the notes a long reason could push past the 300 characters the chat keeps', () => {
    const reason = Object.assign(new Error('x'.repeat(400)), {})
    const layer = editLayer({ isNew: false, id: ID, title: 'Web', cluster: 'c1', version: 3, dirty: false, tab: 'layout', panels: [], variables: 0, noSave: 'no_write', unread: { teams: reason, temporary: reason } })
    expect(layer.summary.slice(0, 300)).toContain('not read: teams, temporary dashboard limits')
  })
})

describe('the editor, with a read that failed only on reading again', () => {
  it('does not say it was not read', () => {
    const layer = editLayer({ isNew: false, id: ID, title: 'Web', cluster: 'c1', version: 3, dirty: false, tab: 'layout', panels: [], variables: 0, unread: { teamsRefresh: new Error('boom'), temporary: new Error('boom') } })
    expect(layer.summary).toContain(' · not read: temporary dashboard limits · not read again: teams')
  })
})
