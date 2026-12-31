import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../i18n/locales/en.json'
import ko from '../i18n/locales/ko.json'
import { DashboardPlanTable } from './DashboardPlanTable'
import { planLayer, planOf, spanText, type DashboardPlan } from './dashboardPlan'

// The plan of a dashboards builder write past its panels and variables (ai-service dashboard_plan.fields_of): what a
// create sets and what a change changes, each long value folded with a count of what it leaves out. And the queries the
// check did not read (dashboard_builder: its time ran out, or the query pool's minute was used up), and the stores whose
// reads the longest range shortened.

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

const CREATE = {
  ...BASE,
  fields: [
    { field: 'visibility', after: { text: 'shared' } },
    { field: 'tags', after: { text: 't0, t1, t2, t3, t4, t5, t6, t7, t8, t9', more: 5 } },
    { field: 'description', after: { text: 'd'.repeat(300), cut: 700 } },
  ],
}

const CHANGE = {
  ...BASE, tool: 'dashboards_patch',
  fields: [
    { field: 'refresh', change: 'changed', before: { text: '30s' }, after: { text: '1m' } },
    { field: 'links', change: 'added', after: { text: '{"title":"Runbook","url":"https://runbook.example.invalid/login"}' } },
    { field: 'folder', change: 'removed', before: { text: 'ops' } },
    { field: 'spec.ext', change: 'added', after: { text: '{"x":1}' } },
  ],
  more_fields: 3,
}

const table = (plan: unknown, lng = 'en') => {
  void i18n.changeLanguage(lng)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(DashboardPlanTable, { plan: planOf(plan) as DashboardPlan }))).replaceAll('<!-- -->', '')
}

describe('the fields of a dashboards builder plan', () => {
  it('are read as their shape says, any other shape left out', () => {
    expect(planOf(BASE)?.fields).toEqual([])
    const odd = planOf({ ...BASE, fields: [{ field: 'tags', change: 'moved', after: { text: 5, more: -1 } }, { change: 'added' }, 'x'], more_fields: 'many' })
    expect(odd?.fields).toEqual([{ field: 'tags', change: undefined, before: undefined, after: { text: '', more: undefined, cut: undefined } }])
    expect(odd?.more_fields).toBeUndefined()
  })

  it("show a create's visibility and each field it sets, with the items and letters a long value leaves out", () => {
    const html = table(CREATE)
    expect(html).toContain('data-testid="dashboard-plan-fields"')
    expect(html).toContain('Settings')
    expect(html).toContain('Visibility</span>: <code class="text-fg-neutral">shared</code>')
    expect(html).toContain('t9</code><span class="text-fg-neutral-muted"> and 5 more</span>')
    expect(html).toContain(`${'d'.repeat(300)}</code><span class="text-fg-neutral-muted"> and 700 more characters</span>`)
  })

  it("show a change's fields with the value each had, the change, a field outside the named ones by its path, and the fields left out", () => {
    const html = table(CHANGE)
    expect(html).toContain('Refresh</span>: <code class="text-fg-neutral">1m</code><span class="text-fg-neutral-muted"> (was <code class="text-fg-neutral">30s</code>)</span><span class="text-fg-neutral-muted"> · changed</span>')
    expect(html).toContain('https://runbook.example.invalid/login')
    expect(html).toContain('Folder</span>: -<span class="text-fg-neutral-muted"> (was <code class="text-fg-neutral">ops</code>)</span><span class="text-fg-neutral-muted"> · removed</span>')
    expect(html).toContain('<code>spec.ext</code>')
    expect(html).toContain('3 more fields are not shown')
  })

  it('read in Korean', () => {
    const html = table(CHANGE, 'ko')
    const words = ko.aiChat.plan
    expect(html).toContain(words.settings)
    expect(html).toContain(`${words.fields.refresh}</span>: <code class="text-fg-neutral">1m</code><span class="text-fg-neutral-muted"> (${words.was} <code class="text-fg-neutral">30s</code>)</span>`)
    expect(html).toContain(words.moreFields.replace('{{count}}', '3'))
    expect(table(CREATE, 'ko')).toContain(words.cut.replace('{{count}}', '700'))
  })

  it('are named to the floating chat without their values', () => {
    expect(planLayer(planOf(CHANGE) as DashboardPlan).data.fields).toEqual(['refresh (changed)', 'links (added)', 'folder (removed)', 'spec.ext (added)'])
    expect(planLayer(planOf(CREATE) as DashboardPlan).data.fields).toEqual(['visibility', 'tags', 'description'])
  })
})

const notRead = (check: string, message: string) => ({
  ...BASE, panels: [{ ...BASE.panels[0], queries: [{ refId: 'A', store: 'prometheus', expr: 'up', check, series: 0, message }] }],
})

describe('a query of a store other than the default one', () => {
  it('names the store beside the query', () => {
    const html = table({ ...BASE, panels: [{ ...BASE.panels[0], queries: [{ refId: 'A', store: 'loki', expr: '{app="a"}', check: 'ok', series: 1, message: '', source: 'audit' }] }] })
    expect(html).toContain('A · loki · audit')
  })
})

describe('a query the check did not read', () => {
  it('says why in words, neither a failure nor a mark of one', () => {
    const html = table(notRead('time', "not checked: the check's 60 seconds ran out"))
    expect(html).toContain('data-check="time"')
    expect(html).toContain('<span class="font-medium">Not checked: out of time</span>')
    expect(html).not.toContain('✗')
    expect(table(notRead('time', ''), 'ko')).toContain(ko.aiChat.plan.checks.time)
    const busy = table(notRead('busy', 'not checked: your query reads for this minute are used up (429)'))
    expect(busy).toContain('data-check="busy"')
    expect(busy).toContain('<span class="font-medium">Not checked: busy, your reads a minute are used up</span>')
    expect(busy).toContain('class="px-2 py-1 align-top text-fg-neutral-subtle"')
    expect(busy).not.toContain('✗')
    expect(table(notRead('busy', ''), 'ko')).toContain(ko.aiChat.plan.checks.busy)
  })
})

describe('a check read over less than the dashboard time', () => {
  const SHORT = {
    ...BASE, time: { from: 'now-90d', to: 'now' },
    shortened: [{ store: 'loki', read_seconds: 86400, time_seconds: 7776000 }, { store: 'prometheus', read_seconds: 2592000, time_seconds: 7776000 }],
  }

  it('is said on the plan for each store, with the time read', () => {
    const html = table(SHORT)
    expect(html).toContain("The check read the last 1d of the dashboard&#x27;s 90d for its Loki queries, the longest it reads.")
    expect(html).toContain("The check read the last 30d of the dashboard&#x27;s 90d for its Prometheus queries, the longest it reads.")
    expect(table(SHORT, 'ko')).toContain(ko.aiChat.plan.shortened.replace('{{store}}', 'Prometheus').replace('{{time}}', '90d').replace('{{read}}', '30d'))
    expect(table(BASE)).not.toContain('dashboard-plan-shortened')
    expect(planLayer(planOf(SHORT) as DashboardPlan).data.shortened).toEqual(['loki: the last 1d of 90d', 'prometheus: the last 30d of 90d'])
  })

  it('is read only as its shape says', () => {
    expect(planOf({ ...BASE, shortened: [{ store: 'x', read_seconds: 10, time_seconds: 5 }, { store: '', read_seconds: 1, time_seconds: 9 }, 'y'] })?.shortened).toEqual([])
    expect(planOf(BASE)?.shortened).toEqual([])
    expect(spanText(86400)).toBe('1d')
    expect(spanText(21600)).toBe('6h')
    expect(spanText(90)).toBe('90s')
  })
})

describe('the "Others can" field of a plan', () => {
  it('is named and its values are shown as the settings name them', () => {
    const plan = { ...CHANGE, fields: [{ field: 'edit_access', change: 'changed', before: { text: 'inherit' }, after: { text: 'owner' } }] }
    for (const lng of ['en', 'ko']) {
      expect(table(plan, lng)).toContain('Others can</span>: <code class="text-fg-neutral">View only</code>')
      expect(table(plan, lng)).toContain('<code class="text-fg-neutral">Edit</code>')
    }
  })
})
