import { describe, expect, it } from 'vitest'

import { alertRulesLayer } from './alerts/rules/rulesLayer'
import { rulesView, type RulesAnswerFull } from './alerts/rules/rulesModel'
import { coverageLayer } from './coverage/layer'
import type { CoverageData } from './coverage/read'
import { exploreLayer } from './explore/exploreLayer'
import { grafanaLinkLayer, previewLayer } from './screenLayers'

// What the screens that stayed silent, or told less than they show, tell the floating chat: the reason of a failed read, the
// state the screen's own line says, and a failed refresh together with the answer it left on screen.

const failure = (status: number, detail: string) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } })
const answer: RulesAnswerFull = { rules: [
  { group: 'g', name: 'Down', type: 'alerting', state: 'firing', health: 'ok', alerts: [{ state: 'firing' }] },
  { group: 'g', name: 'Broken', type: 'alerting', state: 'inactive', health: 'err', last_error: 'bad expr' },
  { group: 'g', name: 'Quiet', type: 'alerting', state: 'inactive', health: 'ok' },
] }

describe('the Alerts Rules tab layer', () => {
  it('says a read that failed with its status and reason, and a refusal as refused', () => {
    expect(alertRulesLayer({ cluster: 'c1', limited: false, error: failure(502, 'prom down'), view: null })).toMatchObject({ data: { state: 'failed', failed: { status: 502, reason: 'prom down' } } })
    expect(alertRulesLayer({ cluster: 'c1', limited: false, error: failure(403, 'no'), view: null })!.data).toMatchObject({ refused: 'no' })
  })
  it('says nothing while the read is in flight, and a limited grant reads nothing', () => {
    expect(alertRulesLayer({ cluster: 'c1', limited: false, error: null, view: null })).toBeNull()
    expect(alertRulesLayer({ cluster: 'c1', limited: true, error: null, view: null })).toMatchObject({ data: { state: 'limited' } })
  })
  it('counts the rules and names the ones firing or failing to evaluate', () => {
    const l = alertRulesLayer({ cluster: 'c1', limited: false, error: null, view: rulesView(answer) })!
    expect(l.data).toMatchObject({ state: 'ok', rules: 3, firing: 1, failing_to_evaluate: 1 })
    expect((l.data!.listed as { rule: string }[]).map((r) => r.rule).sort()).toEqual(['Broken', 'Down'])
  })
  it('keeps the rules on screen and adds the failed refresh', () => {
    const l = alertRulesLayer({ cluster: 'c1', limited: false, error: failure(500, 'again'), view: rulesView(answer) })!
    expect(l.data).toMatchObject({ state: 'ok', rules: 3, refresh_failed: { status: 500, reason: 'again' } })
    expect(l.summary).toContain('refresh failed: again')
  })
  it('says no Prometheus and no alerting rules as the tab does', () => {
    expect(alertRulesLayer({ cluster: 'c1', limited: false, error: null, view: rulesView({ available: false }) })).toMatchObject({ data: { state: 'no_prometheus' } })
    expect(alertRulesLayer({ cluster: 'c1', limited: false, error: null, view: rulesView({ rules: [] }) })).toMatchObject({ data: { state: 'empty' } })
  })
})

describe('the Coverage map layer', () => {
  const data = { workloads: [], panels: [], rules: [], rulesAsked: false, rulesRead: false, listRead: true, dashboardsRead: 3, dashboardsFailed: 2, dashboardsLeftOut: false } as unknown as CoverageData
  const columns = { requests: true, errors: true, latency: true, saturation: true, logs: true, dependencies: true } as never
  it('tells the dashboards that could not be read, as the screen counts them', () => {
    expect(coverageLayer('c1', [], columns, data).data).toMatchObject({ dashboards_unread: 2 })
    expect(coverageLayer('c1', [], columns, { ...data, dashboardsFailed: 0 } as CoverageData).data).not.toHaveProperty('dashboards_unread')
  })
  it('keeps the map and adds a failed Read again as one layer', () => {
    const l = coverageLayer('c1', [], columns, data, failure(500, 'rules down'))
    expect(l.data).toMatchObject({ screen: 'coverage', refresh_failed: { status: 500, reason: 'rules down' } })
    expect(coverageLayer('c1', [], columns, data, failure(403, 'no')).data).toMatchObject({ refresh_refused: 'no' })
  })
})

describe('the dashboard preview and Grafana link layers', () => {
  it('says why a draft is not drawn: failed with its reason, or not there any more', () => {
    expect(previewLayer('a1', 'failed', 'boom')).toMatchObject({ data: { screen: 'dashboard_preview', state: 'failed', reason: 'boom' } })
    expect(previewLayer('a1', 'missing', '').data).not.toHaveProperty('reason')
  })
  it('says a link\'s failed look-up apart from none found', () => {
    expect(grafanaLinkLayer('u1', 'failed', 'down', 0)).toMatchObject({ data: { state: 'failed', reason: 'down' } })
    expect(grafanaLinkLayer('u1', 'not_found', '', 0).summary).toContain('no dashboard for this link')
    expect(grafanaLinkLayer('u1', 'choose', '', 2).data).toMatchObject({ choices: 2 })
  })
})

describe('the Explore layer on a cluster with no source', () => {
  const base = { store: 'prometheus' as const, cluster: 'c1', written: '', ran: null, read: null }
  it('says the store is missing, not that no query was run', () => {
    const l = exploreLayer({ ...base, blocked: 'store_missing' })
    expect(l.data).toMatchObject({ state: 'store_missing' })
    expect(l.summary).not.toContain('no query run yet')
    expect(exploreLayer({ ...base, blocked: 'nothing_here' }).data).toMatchObject({ state: 'nothing_here' })
  })
  it('still says no query run yet when a source is there', () => {
    expect(exploreLayer(base).summary).toContain('no query run yet')
  })
})
