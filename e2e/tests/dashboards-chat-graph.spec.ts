import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, listByTitle, login, moduleOff, prom, readDashboard, removeDashboard, stamp } from './dashboards-ui-support'

// The dashboards module's "Save as panel" under a chat graph: a graph whose query is known (the call's promql equals
// the graph's, and the graph carries its window) is saved as a timeseries panel of that query in a new dashboard or an
// existing one, through the dashboards API as Explore's "Add to dashboard" does. The answer is seeded through the
// messages API as a stopped answer is saved (as ai-chat-charts.spec.ts does), so no model is called.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else "default"; it skips with the reason
// otherwise.

const PROMQL = 'sum by (pod) (container_memory_working_set_bytes{namespace="kube-system"})'

test.describe('chat graph to panel', () => {
  let admin = ''
  let skip = ''
  const made: string[] = []
  const sessions: string[] = []
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
  })

  test.afterAll(async ({ request }) => {
    for (const id of made) await removeDashboard(request, admin, id)
    if (admin) for (const d of await listByTitle(request, admin, tag).catch(() => [])) await removeDashboard(request, admin, d.id)
    for (const id of sessions) await request.delete(`/api/v1/sessions/${id}?cluster=${CLUSTER}`, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  // one graph over the last hour in bytes; `withWindow` false leaves its start and end out, so its query is not known
  async function seed(request: APIRequestContext, title: string, withWindow = true): Promise<string> {
    const now = Date.now()
    const t0 = Math.floor(now / 1000) - 3600
    const chart = {
      title: `Memory ${tag}`,
      unit: 'bytes',
      promql: PROMQL,
      step_seconds: 120,
      ...(withWindow ? { start: new Date(now - 3_600_000).toISOString(), end: new Date(now).toISOString() } : {}),
      series: [{ label: 'pod=etcd', points: Array.from({ length: 30 }, (_, i) => [t0 + i * 120, 300e6 + i * 1e6]) }],
    }
    const created = await request.post(`/api/v1/sessions?cluster=${CLUSTER}`, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, data: { title } })
    expect(created.ok(), `create session: ${created.status()}`).toBeTruthy()
    const id = (await created.json()).id as string
    sessions.push(id)
    const toolCalls = [{ function: 'prometheus_query', args: { promql: PROMQL, chart: true }, result: '{}', call_id: 0, chart, access: { cluster: CLUSTER } }]
    const saved = await request.post(`/api/v1/sessions/${id}/messages?cluster=${CLUSTER}`, {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      data: { messages: [{ role: 'user', content: 'which pods use the most memory?' }, { role: 'assistant', content: 'etcd uses about 300 MB; the graph shows the last hour.', tool_calls: toolCalls }] },
    })
    expect(saved.ok(), `save messages: ${saved.status()}`).toBeTruthy()
    return id
  }

  async function open(page: Page, title: string) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/ai-chat?cluster=${CLUSTER}`)
    await page.getByText(title, { exact: true }).first().click()
    await expect(page.getByTestId('chat-chart')).toHaveCount(1, { timeout: 20_000 })
  }

  test('a new dashboard: the window offers the graph title and saves its query, window and unit as a timeseries panel', async ({ page, request }) => {
    const title = `e2e-chat-graph-new-${tag}`
    await seed(request, title)
    await open(page, title)
    await page.getByTestId('chat-chart-save-panel').click()
    await expect(page.getByTestId('chat-panel-dialog')).toBeVisible()
    await expect(page.getByTestId('chat-panel-panel-title')).toHaveValue(`Memory ${tag}`)
    await page.getByTestId('chat-panel-mode-new').click()
    await page.getByTestId('chat-panel-new-title').fill(`E2E chat graph ${tag}`)
    await page.getByTestId('chat-panel-save').click()
    await expect(page.getByTestId('chat-panel-done')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('chat-panel-open').click()
    await expect(page).toHaveURL(/\/dashboards\/[0-9a-f-]+/, { timeout: 20_000 })
    const id = new URL(page.url()).pathname.split('/').pop() as string
    made.push(id)
    await expect(page.getByTestId('dashboard-panel')).toHaveCount(1, { timeout: 20_000 })

    const stored = await readDashboard(request, admin, id)
    expect(stored.visibility).toBe('private')
    expect(stored.dashboard.metadata.scope.cluster).toBe(CLUSTER)
    expect(stored.dashboard.spec.time).toMatchObject({ from: 'now-1h', to: 'now' })
    const panels = Object.entries(stored.dashboard.spec.panels as Record<string, { title: string; kind: string; queries: { store: string; expr: string }[]; fieldDefaults?: { unit?: string } }>)
    expect(panels).toHaveLength(1)
    const [key, panel] = panels[0]
    expect(key).toMatch(/^chat-/)
    expect(panel).toMatchObject({ title: `Memory ${tag}`, kind: 'timeseries', fieldDefaults: { unit: 'bytes' } })
    expect(panel.queries[0]).toMatchObject({ store: 'prometheus', expr: PROMQL })
  })

  test('an existing dashboard: the panel goes on top, the others move down, the dashboard is at version 2', async ({ page, request }) => {
    const title = `e2e-chat-graph-old-${tag}`
    await seed(request, title)
    const spec = {
      time: { from: 'now-1h', to: 'now' },
      panels: { old: { kind: 'stat', title: 'Old', queries: [prom('A', 'count(up)', true)] } },
      layout: { items: [{ panel: 'old', x: 0, y: 0, w: 12, h: 4 }] },
    }
    const target = await createDashboard(request, admin, dashboardOf(`e2e-chat-target-${tag}`, `E2E chat target ${tag}`, spec), 'e2e chat target')
    made.push(target.id)

    await open(page, title)
    await page.getByTestId('chat-chart-save-panel').click()
    await page.getByTestId('chat-panel-filter').fill(tag)
    await page.getByTestId('chat-panel-target').filter({ hasText: `E2E chat target ${tag}` }).click()
    await page.getByTestId('chat-panel-save').click()
    await expect(page.getByTestId('chat-panel-done')).toBeVisible({ timeout: 20_000 })

    const stored = await readDashboard(request, admin, target.id)
    expect(stored.dashboard.metadata.version).toBe(2)
    const items = stored.dashboard.spec.layout.items as { panel: string; y: number }[]
    const added = items.find((i) => i.panel.startsWith('chat-'))
    expect(added?.y).toBe(0)
    expect(items.find((i) => i.panel === 'old')!.y).toBeGreaterThan(0)
  })

  test('a graph that carries no window has its own button only where its query is known: none here', async ({ page, request }) => {
    const title = `e2e-chat-graph-none-${tag}`
    await seed(request, title, false)
    await open(page, title)
    await expect(page.getByTestId('chat-chart-enlarge')).toBeVisible()
    await expect(page.getByTestId('chat-chart-save-panel')).toHaveCount(0)
    await expect(page.getByTestId('chat-chart-save-panel-elsewhere')).toHaveCount(0)
  })

  test('Cancel in the window saves nothing', async ({ page, request }) => {
    const title = `e2e-chat-graph-cancel-${tag}`
    await seed(request, title)
    await open(page, title)
    const before = (await listByTitle(request, admin, tag)).length
    await page.getByTestId('chat-chart-save-panel').click()
    await page.getByTestId('chat-panel-mode-new').click()
    await page.getByTestId('chat-panel-new-title').fill(`E2E chat cancel ${tag}`)
    await page.getByTestId('chat-panel-cancel').click()
    await expect(page.getByTestId('chat-panel-dialog')).toHaveCount(0)
    expect((await listByTitle(request, admin, tag)).length).toBe(before)
  })
})
