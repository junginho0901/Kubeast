import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../i18n/locales/en.json'
import { DashboardPlanTable } from './DashboardPlanTable'
import { planLayer, planOf, type DashboardPlan } from './dashboardPlan'

// The values the check's instant read answered, beside the series count, in the panel's unit.
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const plan = (query: Record<string, unknown>, unit = 'bytes') => planOf({
  panels: [{ id: 'm', title: 'Memory', kind: 'stat', unit, queries: [{ refId: 'A', store: 'prometheus', expr: 'x', check: 'ok', series: 5, ...query }] }],
}) as DashboardPlan
const write = (value: number, unit: string) => `${value}[${unit}]`
const drawn = (p: DashboardPlan, given: typeof write | undefined = write) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(DashboardPlanTable, { plan: p, write: given }))).replaceAll('<!-- -->', '')

describe('the values of a checked query', () => {
  it('are written in the panel unit with the labels that tell the series apart', () => {
    const html = drawn(plan({ now: [{ labels: { pod: 'web-1' }, value: 536870912 }, { labels: { pod: 'web-2' }, value: 1024 }] }))
    expect(html).toContain('The check read (the largest 2): web-1 536870912[bytes], web-2 1024[bytes]')
  })

  it('a single series with no labels is its number alone', () => {
    expect(drawn(plan({ series: 1, now: [{ labels: {}, value: 0.25 }] }, 'percentunit'))).toContain('The check read: 0.25[percentunit]')
  })

  it('a plan without them, or with ones that are no numbers, reads as before', () => {
    for (const query of [{}, { now: 'x' }, { now: [{ labels: {}, value: 'NaN' }] }]) {
      const html = drawn(plan(query))
      expect(html).toContain('Data: 5 series')
      expect(html).not.toContain('The check read')
    }
  })

  it('are left out on a screen that cannot write the unit', () => {
    expect(drawn(plan({ now: [{ labels: {}, value: 1 }] }), null as never)).not.toContain('The check read')
  })

  it('are not told to the floating chat', () => {
    expect(JSON.stringify(planLayer(plan({ now: [{ labels: { pod: 'web-1' }, value: 536870912 }] })))).not.toContain('536870912')
  })
})
