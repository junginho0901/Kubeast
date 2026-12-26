import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../i18n/locales/en.json'
import ko from '../i18n/locales/ko.json'
import { DashboardPlanTable } from './DashboardPlanTable'
import { planOf, type DashboardPlan } from './dashboardPlan'

// What a dashboards builder plan says beside its table (ai-service dashboard_builder): what the code completed, the
// signals of a whole look, and what was asked for and left out. A plan without them, an older one, draws as before.

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const BASE = {
  tool: 'dashboards_create', title: 'Web RED', name: 'web-red', cluster: 'c1', time: { from: 'now-6h', to: 'now' }, variables: [],
  panels: [{ id: 'rate', title: 'Requests', kind: 'timeseries', unit: 'reqps', queries: [{ refId: 'A', store: 'prometheus', expr: 'up', check: 'ok', series: 1, message: '' }] }],
  schema: [], problems: 0, checked: { panels: 1, queries: 1, ok: 1 },
}

const NOTED = {
  ...BASE,
  filled: [
    { code: 'min_step', why: 'slow_series', panel: 'rate', ref: 'A', after: '5m' },
    { code: 'threshold_removed', why: 'no_ground', panel: 'rate', before: [80, 90] },
    { code: 'something_newer', panel: 'rate' },
  ],
  checklist: {
    rows: [{ signal: 'logs', state: 'unavailable', why: 'forbidden' }, { signal: 'errors', state: 'left_out', addable: true }],
    asked: [{ what: 'queue depth', why: 'no such metric' }],
  },
}

const table = (plan: unknown, lng = 'en') => {
  void i18n.changeLanguage(lng)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(DashboardPlanTable, { plan: planOf(plan) as DashboardPlan }))).replaceAll('<!-- -->', '')
}

describe('the notes of a dashboards builder plan', () => {
  it('are drawn in both languages, a code the screen does not know left out', () => {
    const en = table(NOTED)
    expect(en).toContain('Completed by Kubeast')
    expect(en).toContain('this metric comes in every 5 minutes')
    expect(en).toContain('removed a threshold nothing grounds (80, 90)')
    expect(en).not.toContain('something_newer')
    expect(en).toContain('you do not have permission to read it')
    expect(en).toContain('queue depth')
    const korean = table(NOTED, 'ko')
    expect(korean).toContain('Kubeast가 채운 것')
    expect(korean).toContain('읽을 권한이 없음')
  })

  it('say of a threshold they keep and cannot lay to the person that the AI set it', () => {
    const plan = { ...BASE, filled: [{ code: 'threshold_unsure', why: 'not_sure_said', panel: 'rate', before: [0.05] }] }
    expect(table(plan)).toContain('AI-set value: not certain you gave this number for the threshold (0.05)')
    expect(table(plan, 'ko')).toContain('AI가 정한 값: 말씀하신 기준선인지 확실하지 않음 (0.05)')
  })

  it('draw nothing for a plan without them', () => {
    expect(table(BASE)).not.toContain('dashboard-plan-filled')
    expect(table(BASE)).not.toContain('dashboard-plan-signals')
    expect(planOf({ ...BASE, filled: 'x', checklist: { rows: 1 } })?.checklist).toBeUndefined()
  })
})
