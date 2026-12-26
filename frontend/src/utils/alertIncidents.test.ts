import { describe, expect, it } from 'vitest'
import type { AlertIncidentSummary, InvestigateNowState } from '@/services/api/alertInbox'
import { alertsSinceText, canInvestigateAgain, investigateIncidentView, mergeTargets, severityRank, sortIncidents } from './alertIncidents'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { formatTime } from './time'

const tr = (_key: string, fallback: string) => fallback

const incident = (id: string, over: Partial<AlertIncidentSummary> = {}): AlertIncidentSummary => ({
  id, cluster: 'self', title: id, state: 'open', created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z',
  resolved_at: null, alert_count: 2, suggested_count: 0, top_severity: 'warning', first_at: null, last_at: null, ...over,
})

const state = (over: Partial<InvestigateNowState> = {}): InvestigateNowState => ({
  permission: 'resource.alert.investigate', allowed: true, reason: '', until: null, automatic: false, budget: 0, used: 0, ...over,
})

describe('incident order', () => {
  it('ranks severities and puts open, severe and recent incidents first', () => {
    expect(['critical', 'error', 'warning', 'info', '', 'other'].map(severityRank)).toEqual([4, 3, 2, 1, 0, 0])
    const sorted = sortIncidents([
      incident('closed-critical', { state: 'resolved', top_severity: 'critical' }),
      incident('open-warning-old', { updated_at: '2026-12-09T00:00:00Z' }),
      incident('open-warning-new', { updated_at: '2026-12-10T05:00:00Z' }),
      incident('open-critical', { top_severity: 'critical' }),
    ])
    expect(sorted.map((i) => i.id)).toEqual(['open-critical', 'open-warning-new', 'open-warning-old', 'closed-critical'])
  })

  it('does not change the list it is given', () => {
    const input = [incident('b', { state: 'resolved' }), incident('a')]
    sortIncidents(input)
    expect(input.map((i) => i.id)).toEqual(['b', 'a'])
  })
})

describe('merge targets', () => {
  it('lists the other open incidents only', () => {
    const items = [incident('a'), incident('b'), incident('c', { state: 'resolved' })]
    expect(mergeTargets(items, 'a').map((i) => i.id)).toEqual(['b'])
  })
})

describe('alerts the investigation of an incident did not read', () => {
  const at = '2026-12-10T00:05:00Z'
  const told = (key: string, _fallback: string, opts?: Record<string, unknown>) => `${key} ${opts?.count} ${opts?.when}`
  const investigation = { id: 'inv-1', status: 'done', skip_reason: '', started_at: at, alerts_since: 1 }

  it('says how many came after it started, and when that was', () => {
    expect(alertsSinceText(investigation, told)).toBe(`alertIncidents.alertsSince 1 ${formatTime(at)}`)
    for (const text of [en.alertIncidents.alertsSince, ko.alertIncidents.alertsSince]) expect(text).toMatch(/{{count}}[^]*{{when}}|{{when}}[^]*{{count}}/)
  })

  it('says nothing with none, from an older server, or with no investigation', () => {
    expect(alertsSinceText({ ...investigation, alerts_since: 0 }, told)).toBeNull()
    expect(alertsSinceText({ ...investigation, alerts_since: undefined }, told)).toBeNull()
    expect(alertsSinceText(null, told)).toBeNull()
  })
})

describe('investigate again', () => {
  it('shows only for a done investigation of a user who may investigate', () => {
    expect(canInvestigateAgain(state({ allowed: false, reason: 'investigated' }), 'done')).toBe(true)
    expect(canInvestigateAgain(state({ allowed: false, reason: 'investigating' }), 'queued')).toBe(false)
    expect(canInvestigateAgain(state({ allowed: false, reason: 'forbidden' }), 'done')).toBe(false)
    expect(canInvestigateAgain(state(), undefined)).toBe(false)
    expect(canInvestigateAgain(undefined, 'done')).toBe(false)
  })
})

describe('the investigate button of an incident', () => {
  it('is shown and enabled when the server allows it', () => {
    expect(investigateIncidentView(state(), tr)).toEqual({ show: true, enabled: true, note: '' })
  })

  it('is hidden without the permission, with no alert left, while investigated or without a state', () => {
    for (const reason of ['forbidden', 'no_alerts', 'investigating', 'investigated'] as const) {
      expect(investigateIncidentView(state({ allowed: false, reason }), tr).show, reason).toBe(false)
    }
    expect(investigateIncidentView(undefined, tr).show).toBe(false)
  })

  it('is shown disabled with the reason when the server refuses for now', () => {
    const view = investigateIncidentView(state({ allowed: false, reason: 'manual_off' }), tr)
    expect(view.show).toBe(true)
    expect(view.enabled).toBe(false)
    expect(view.note).toContain('features.alertInvestigation.manual')
  })
})
