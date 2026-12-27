import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import type { TFunction } from 'i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import ko from '../../i18n/locales/ko.json'
import { ApprovalCard } from './ApprovalCard'
import { DashboardPlanTable } from '@/components/DashboardPlanTable'
import { heldPlans, planLayer, planOf, VARIABLE_CHECKS, type DashboardPlan } from '@/components/dashboardPlan'
import { MessageBubble } from './MessageBubble'
import screenPlans from './dashboardPlanVariables.fixture.json'

// What the plan tells the floating chat is the layer the table registers.
const layers: unknown[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { layers.push(input) } }))
// the Preview link reads the module list and the grant (its own test, DraftPreviewLink.test.ts); a card drawn here has no query client
vi.mock('./DraftPreviewLink', () => ({ DraftPreviewLink: () => null }))
const modules = vi.hoisted(() => ({ names: ['dashboards'] as string[] }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: modules.names, known: true }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
beforeEach(() => {
  layers.length = 0
  void i18n.changeLanguage('en')
})

// A plan as ai-service sends it (app/services/ai/dashboard_plan.py plan_of) for a dashboard the check passed.
const PASSED = {
  tool: 'dashboards_create', title: 'Web RED', name: 'web-red', cluster: 'c1', time: { from: 'now-6h', to: 'now' },
  variables: [{ name: 'namespace', kind: 'query', value: '(any)' }],
  panels: [
    { id: 'rate', title: 'Requests', kind: 'timeseries', unit: 'reqps', queries: [{ refId: 'A', store: 'prometheus', expr: 'sum(rate(http_requests_total{namespace=~"$namespace"}[$__rate_interval]))', check: 'ok', series: 3, message: '' }] },
    { id: 'notes', title: 'Notes', kind: 'text', unit: '', queries: [] },
  ],
  schema: [], problems: 0, checked: { panels: 2, queries: 1, ok: 1 },
}

// One the check kept from a card: a query that answers nothing, one whose store is refused, a schema problem.
const HELD = {
  ...PASSED, problems: 3,
  panels: [
    { id: 'rate', title: 'Requests', kind: 'timeseries', unit: 'reqps', tries: 2, queries: [{ refId: 'A', store: 'prometheus', expr: 'sum(rate(http_requestz_total[5m]))', check: 'empty', series: 0, message: 'no series now or in the dashboard\'s time' }] },
    { id: 'pie', title: 'Share', kind: 'piechart', unit: '', problem: "kind 'piechart' is not drawn yet", queries: [{ refId: 'A', store: 'prometheus', expr: 'up', check: 'unchecked', series: 0, message: 'its panel is not drawn' }] },
    { id: 'lat', title: 'Latency', kind: 'stat', unit: 's', queries: [{ refId: 'A', store: 'prometheus', expr: 'histogram_quantile(0.99,', check: 'error', series: 0, message: 'parse error: unclosed left parenthesis' }] },
  ],
  schema: [{ path: 'metadata.name', message: 'must be lowercase letters, digits and dashes' }],
  checked: { panels: 3, queries: 3, empty: 1, error: 1, unchecked: 1 },
}

// A change to a saved dashboard: one panel changed, one kept, one removed.
const CHANGE = {
  ...PASSED, tool: 'dashboards_patch',
  variables: [{ name: 'namespace', kind: 'query', value: '(any)', change: 'kept' }],
  panels: [
    { ...PASSED.panels[0], change: 'changed' },
    { id: 'errors', title: 'Errors', kind: 'stat', unit: 'percentunit', change: 'kept', queries: [{ refId: 'A', store: 'prometheus', expr: 'x', check: 'kept', series: 0, message: '' }] },
  ],
  removed: [{ id: 'old', title: 'Old panel' }],
}

// the markup with React's marks between two pieces of text taken out, so a line reads as it shows
const drawn = (el: ReturnType<typeof createElement>, lng = 'en') => {
  void i18n.changeLanguage(lng)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el)).replaceAll('<!-- -->', '')
}
const table = (plan: unknown, lng = 'en') => drawn(createElement(DashboardPlanTable, { plan: planOf(plan) as DashboardPlan }), lng)

describe('reading the plan a tool call carries', () => {
  it('takes the shape ai-service sends and nothing else', () => {
    expect(planOf(PASSED)?.panels.map((p) => p.id)).toEqual(['rate', 'notes'])
    for (const bad of [null, 'a plan', [], { panels: 'x' }, { title: 'no panels' }]) expect(planOf(bad)).toBeNull()
    const odd = planOf({ panels: [{ id: 'p', queries: [{ check: 'made-up', series: -2 }, 'x'], change: 'moved' }, { title: 'no id' }], problems: 'two' })
    expect(odd?.panels).toEqual([{ id: 'p', title: '', kind: '', unit: '', queries: [{ refId: '', store: '', expr: '', check: 'pending', series: 0, message: undefined }], problem: undefined, change: undefined, tries: undefined }])
    expect(odd?.problems).toBe(0)
  })

  it('lists under the answer only the plans no card shows', () => {
    const calls = [{ function: 'dashboards_create', plan: HELD, call_id: 0 }, { function: 'dashboards_create', plan: PASSED, call_id: 1, approval_id: 'ap1' }, { function: 'prometheus_query', result: 'x' }]
    expect(heldPlans(calls).map((p) => p.plan.problems)).toEqual([3])
    expect(heldPlans(undefined)).toEqual([])
  })

  it('tells the floating chat one line and each panel with its checks, in its own words', () => {
    const layer = planLayer(planOf(HELD) as DashboardPlan)
    expect(layer.source).toBe('DashboardPlan')
    expect(layer.summary).toBe('Dashboard plan "Web RED" on cluster c1: 3 panels, not saved: the check found 3 problems.')
    expect((layer.data.panels as { id: string; checks: string[] }[]).map((p) => [p.id, p.checks])).toEqual([['rate', ['empty']], ['pie', ['unchecked']], ['lat', ['error']]])
    expect(planLayer(planOf(PASSED) as DashboardPlan).summary).toContain('checked, waiting for the approval on its card')
  })
})

describe('the plan table', () => {
  it('shows each panel with its query and what the check found, in words and not by colour alone', () => {
    const html = table(PASSED)
    expect(html).toContain('data-testid="dashboard-plan"')
    expect(html).toContain('Dashboard plan: Web RED')
    expect(html).toContain('<code class="text-fg-neutral">c1</code>')
    expect(html).toContain('now-6h to now')
    expect(html).toContain('Checked: 2 panels, 1 queries ran as you. Approve the card to save it.')
    expect(html).toContain('sum(rate(http_requests_total{namespace=~&quot;$namespace&quot;}[$__rate_interval]))')
    expect(html).toContain('✓ Data: 3 series')
    expect(html).toContain('No query')
    expect(html).toContain('$namespace</code> = (any)')
    expect(html).not.toContain('>Change<')
    expect(layers).toEqual([planLayer(planOf(PASSED) as DashboardPlan)])
  })

  it('is a bounded table with a caption in a region the keyboard reaches', () => {
    const html = table(PASSED)
    expect(html).toMatch(/<div role="region" tabindex="0" aria-label="Panels and their queries"/)
    expect(html).toContain('focus-visible:outline-2')
    expect(html).toContain('<table data-list-bounded="true"')
    expect(html).toContain('<caption class="sr-only">The panels of Web RED, each query and what the check found</caption>')
    expect(html).toContain('<th scope="row" rowSpan="1"')
    expect((html.match(/<th scope="col"/g) ?? []).length).toBe(5)
  })

  it('names every problem of a plan the check kept from a card, with the colour tokens the four modes read', () => {
    const html = table(HELD)
    expect(html).toContain('data-plan-problems="3"')
    expect(html).toContain('Not saved: the check found 3 problems, so no card was made. The AI is told what to fix.')
    expect(html).toContain('<code class="text-fg-neutral">metadata.name</code> must be lowercase letters, digits and dashes')
    expect(html).toContain('✗ No data')
    expect(html).toContain('✗ Error')
    expect(html).toContain('parse error: unclosed left parenthesis')
    expect(html).toContain("✗ kind &#x27;piechart&#x27; is not drawn yet")
    expect(html).toContain('Not checked')
    expect(html).toContain('Failed 2 checks')
    expect(html).toContain('text-fg-critical')
    expect(html).toContain('text-fg-warning-contrast')
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('says what a change adds, changes, keeps and removes', () => {
    const html = table(CHANGE)
    expect(html).toContain('>Change<')
    expect(html).toContain('>changed<')
    expect(html).toContain('Unchanged, not checked')
    expect(html).toContain('Removed panels:</span> Old panel')
    expect(html).toContain('· kept')
  })

  it('reads in Korean', () => {
    const html = table(HELD, 'ko')
    const words = ko.aiChat.plan
    expect(html).toContain(`${words.title}: Web RED`)
    expect(html).toContain(words.held.replace('{{count}}', '3'))
    expect(html).toContain(words.checks.empty)
    expect(html).toContain(words.schema)
    expect(html).not.toContain('Not saved')
  })

  it('counts the panels it does not show', () => {
    expect(table({ ...PASSED, more_panels: 4 })).toContain('4 more panels are not shown')
  })
})

describe('the approval card of a dashboards builder write', () => {
  const card = (plan?: unknown) => drawn(createElement(ApprovalCard, {
    approvalId: 'ap1', tool: 'dashboards_create', args: { dashboard: { kind: 'Dashboard' } }, cluster: 'c2', initialStatus: 'pending', plan,
  }))

  it('shows the plan and the cluster, and folds the document it sends below them', () => {
    const html = card(PASSED)
    expect(html).toContain('data-testid="dashboard-plan"')
    expect(html).toContain('cluster <code class="text-fg-neutral">c2</code>')
    expect(html).toContain('data-testid="tool-approval-document"')
    expect(html).toContain('The document as it will be sent')
    expect(html.indexOf('data-testid="dashboard-plan"')).toBeLessThan(html.indexOf('data-testid="tool-approval-document"'))
    expect(html).toContain('Approve and run')
  })

  it('is the card it was without a plan', () => {
    const html = card()
    expect(html).not.toContain('dashboard-plan')
    expect(html).not.toContain('tool-approval-document')
    expect(html).toContain('&quot;kind&quot;: &quot;Dashboard&quot;')
  })
})

describe('an answer with a builder write', () => {
  const t = ((key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key) as unknown as TFunction
  const bubble = (toolCalls: unknown[]) => drawn(createElement(MessageBubble, {
    message: { role: 'assistant', content: 'A dashboard of the web service.', toolCalls }, idx: 0, copyResult: null, onCopy: () => {}, onDownloadJson: async () => ({ ok: true }) as never, t,
  }))

  it('shows a held plan under the answer, and a passed one on its card only', () => {
    const held = bubble([{ function: 'dashboards_create', args: {}, plan: HELD, call_id: 0 }])
    expect(held).toContain('data-testid="chat-dashboard-plans"')
    expect(held).not.toContain('tool-approval-card')
    const passed = bubble([{ function: 'dashboards_create', args: {}, plan: PASSED, call_id: 1, approval_id: 'ap1', approval_status: 'pending' }])
    expect(passed).not.toContain('chat-dashboard-plans')
    expect(passed).toContain('tool-approval-card')
    expect((passed.match(/data-testid="dashboard-plan"/g) ?? []).length).toBe(1)
  })

  it('draws no plan for an answer without one', () => {
    expect(bubble([{ function: 'prometheus_query', result: 'x' }])).not.toContain('dashboard-plan')
    expect(layers).toEqual([])
  })
})

// An import's card: the plan of the document the conversion made (its queries not run) with the conversion report
// (dashboard_builder.report_of).
describe('the plan of a Grafana import', () => {
  const IMPORT = {
    ...PASSED, tool: 'dashboards_import_grafana', checked: { panels: 2, queries: 1, kept: 1 },
    panels: [{ ...PASSED.panels[0], queries: [{ ...PASSED.panels[0].queries[0], check: 'kept', series: 0 }] }],
    report: { panels: 3, counts: { preserved: 22, dropped: 1, adjusted: 1, unsupported: 0 }, preserved: ['a', 'b'], dropped: ['x'], adjusted: [{ path: '/p', reason: 'unit' }], unsupported: [] },
  }
  it('reads the report and says the queries were not run', () => {
    expect(planOf(IMPORT)?.report).toEqual(IMPORT.report)
    expect(planOf(PASSED)?.report).toBeUndefined()
    const html = table(IMPORT)
    expect(html).toContain('data-testid="dashboard-plan-report"')
    expect(html).toContain('Converted from Grafana: 3 panels. The queries were not run')
    expect(html).toContain('Kept as they are')
    expect(html).toContain('and 20 more')
    expect(html).toContain('/p')
    expect(table(PASSED)).not.toContain('dashboard-plan-report')
  })
  it('tells the floating chat the conversion counts', () => {
    expect(planLayer(planOf(IMPORT) as DashboardPlan).data).toMatchObject({ conversion: { panels: 3, preserved: 22, dropped: 1, adjusted: 1, unsupported: 0 } })
  })
})

describe('the templates a card names', () => {
  const WITH = { ...PASSED, templates: [{ id: 'k8s-nodes', title: 'Kubernetes nodes', shared: ['node_load1'] }, { id: '', title: 'no id', shared: [] }, 'x'] }
  it('keeps the ones with an id and a title, and says them on the card and to the floating chat', () => {
    expect(planOf(WITH)?.templates).toEqual([{ id: 'k8s-nodes', title: 'Kubernetes nodes', shared: ['node_load1'] }])
    expect(planOf(PASSED)?.templates).toEqual([])
    expect(table(WITH)).toContain('A template already draws this from the cluster&#x27;s metrics: Kubernetes nodes')
    expect(table(WITH)).toContain('href="/dashboards?tab=templates&amp;template=k8s-nodes"')
    expect(table(WITH)).toContain('Open Kubernetes nodes')
    expect(table(PASSED)).not.toContain('dashboard-plan-templates')
    expect(planLayer(planOf(WITH) as DashboardPlan).data).toMatchObject({ templates: ['k8s-nodes'] })
  })
  it('draws no link to them once the dashboards module is off', () => {
    modules.names = []
    try {
      expect(table(WITH)).not.toContain('dashboard-plan-template')
    } finally {
      modules.names = ['dashboards']
    }
  })
})

// screenPlans is written as the ai-service test makes it (tests/test_dashboard_builder_variable_reads.py, which fails
// when the check's plan and the file differ).
describe('what the check read of each query variable', () => {
  it('is kept from the plan the server makes', () => {
    expect(planOf(screenPlans.no_value)?.variables).toMatchObject([{ name: 'namespace', check: 'empty' }, { name: 'nolabel', check: 'unchecked' }])
    expect(planOf(screenPlans.answered)?.variables[0]).toMatchObject({ check: 'ok', values: 2 })
  })

  it('is said on the variable line: no value, not read, not checked, or how many values', () => {
    const none = table(screenPlans.no_value)
    expect(none).toContain('data-variable-check="empty"')
    expect(none).toContain('✗ No data')
    expect(none).toContain((screenPlans.no_value.variables[0].message as string).replaceAll("'", '&#x27;'))
    expect(none).toContain('data-variable-check="unchecked"')
    const failed = table(screenPlans.read_failed)
    expect(failed).toContain('data-variable-check="error"')
    expect(failed).toContain('the read was answered 500')
    expect(table(screenPlans.answered)).toContain('✓ Data: 2 values')
    expect(table(screenPlans.no_value, 'ko')).toContain('데이터 없음')
  })

  it('is told to the floating chat for the variables that did not answer', () => {
    expect(planLayer(planOf(screenPlans.read_failed) as DashboardPlan).data.variables).toMatchObject([{ name: 'namespace', check: 'error' }, { name: 'nolabel', check: 'unchecked' }])
    expect(planLayer(planOf(screenPlans.answered) as DashboardPlan).data.variables).toEqual([{ name: 'nolabel', check: 'unchecked', message: 'no label to read the values of' }])
  })

  it('has words for every check the server can give a variable', () => {
    for (const lng of [en, ko]) {
      for (const check of VARIABLE_CHECKS.filter((c) => c !== 'ok')) expect(lng.aiChat.plan.checks).toHaveProperty(check)
    }
  })
})

describe('a variable whose values the store cut at its limit', () => {
  const cut = { ...screenPlans.answered, variables: [{ name: 'pod', kind: 'query', value: '(any)', check: 'ok', values: 200, truncated: true }] }

  it('is said to have more than that many, on the card and to the floating chat', () => {
    expect(table(cut)).toContain('✓ Data: more than 200 values')
    expect(table(cut, 'ko')).toContain('값 200개 넘음')
    expect(planLayer(planOf(cut) as DashboardPlan).data.variables).toEqual([{ name: 'pod', check: 'ok', values: 'more than 200' }])
  })
})

describe('every check the server can give a variable', () => {
  it('is kept and said', () => {
    for (const check of VARIABLE_CHECKS) {
      const plan = { ...screenPlans.answered, variables: [{ name: 'v', kind: 'query', value: '(any)', check, values: 1 }] }
      expect(table(plan), check).toContain(`data-variable-check="${check}"`)
    }
    expect([...VARIABLE_CHECKS]).toEqual(['ok', 'empty', 'error', 'forbidden', 'no_store', 'unchecked', 'time', 'busy', 'not_checked'])
  })
})

describe('a change that drops a value the AI was given only hidden', () => {
  it('names the panels in the plan, in both languages, and says nothing without one', () => {
    const gone = { ...CHANGE, hidden_gone: ['Notes', 'M'] }
    expect(table(gone)).toContain('Values the AI was given only hidden drop out of these panels: Notes, M')
    expect(table(gone, 'ko')).toContain('AI에게 가려서 보낸 값이 이 패널에서 빠집니다: Notes, M')
    expect(table(CHANGE)).not.toContain('dashboard-plan-hidden-gone')
  })
})

describe('more names than a line shows', () => {
  it('shows forty of them and counts the rest, in both languages', () => {
    const many = { ...CHANGE, hidden_gone: Array.from({ length: 43 }, (_, i) => `P${i}`) }
    expect(table(many)).toContain('P38, P39 and 3 more')
    expect(table(many, 'ko')).toContain('P38, P39 외 3개')
    expect(table(many)).not.toContain('P40')
    expect(table({ ...CHANGE, hidden_gone: many.hidden_gone.slice(0, 40) })).not.toContain('more</p>')
  })
})
