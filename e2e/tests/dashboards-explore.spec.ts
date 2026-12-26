import { test, expect } from '@playwright/test'
import { expectQuery, setQuery } from './helpers/queryBox'
import { CLUSTER, createDashboard, dashboardOf, listByTitle, login, moduleOff, prom, readDashboard, removeDashboard, spanOf, stamp, watchRangeReads } from './dashboards-ui-support'

// The dashboards module's Explore screen (/explore): a query is run on the selected cluster and drawn as a panel of
// the view would draw it, its store, kind and range are in the address, and the result goes to a dashboard (a new one
// or an existing one) through the dashboards API. The checks read the request the page makes and the document the
// service holds after "Add to dashboard".
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else "default"; it skips with the reason
// otherwise. E2E_EXPLORE_EXPR is the PromQL it runs (default "up"); the drawn result needs the cluster's Prometheus
// to answer it.

const EXPR = process.env.E2E_EXPLORE_EXPR || 'up'

test.describe('explore', () => {
  let admin = ''
  let skip = ''
  const made: string[] = []
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
  })

  test.afterAll(async ({ request }) => {
    for (const id of made) await removeDashboard(request, admin, id)
    // a dashboard the dialog made and the test did not get to record
    if (admin) for (const d of await listByTitle(request, admin, tag).catch(() => [])) await removeDashboard(request, admin, d.id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const explore = (extra: Record<string, string> = {}) =>
    `/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus', kind: 'timeseries', from: 'now-1h', to: 'now', ...extra })}`

  test('at 390 px the query box has a line of its own and Run stands under it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(explore())
    const query = (await page.getByTestId('explore-query').boundingBox())!
    const run = (await page.getByTestId('explore-run').boundingBox())!
    expect(query.width).toBeGreaterThan(200)
    expect(run.y).toBeGreaterThanOrEqual(query.y + query.height - 1)
  })

  test('a query in the address runs at once: the result is a panel, the line says where and when, the query went out as written', async ({ page }) => {
    const reads = watchRangeReads(page)
    await page.goto(explore({ expr: EXPR }))
    await expect(page.getByTestId('explore-ran')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-result').getByTestId('dashboard-panel')).toHaveCount(1)
    await expect.poll(() => reads.some((r) => r.query === EXPR), { timeout: 30_000 }).toBe(true)
    await expect(page.getByTestId('panel-error')).toHaveCount(0)
    await expect(page.getByTestId('timeseries-panel')).toHaveCount(1, { timeout: 30_000 })
    const r = reads.find((x) => x.query === EXPR)!
    expect(Math.abs(spanOf(r) - 3600)).toBeLessThanOrEqual(r.step)
  })

  test('a query typed in the box and Run: the address gets the query, and the result is drawn', async ({ page }) => {
    const reads = watchRangeReads(page)
    await page.goto(explore())
    await expect(page.getByTestId('explore-not-run')).toBeVisible({ timeout: 20_000 })
    await setQuery(page, EXPR)
    await page.getByTestId('explore-run').click()
    await expect(page).toHaveURL(new RegExp(`[?&]expr=${encodeURIComponent(EXPR).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(&|$)`))
    await expect(page.getByTestId('explore-ran')).toBeVisible()
    await expect.poll(() => reads.some((r) => r.query === EXPR), { timeout: 30_000 }).toBe(true)
  })

  test('Run on an empty box says so and sends nothing', async ({ page }) => {
    const reads = watchRangeReads(page)
    await page.goto(explore())
    await expect(page.getByTestId('explore-not-run')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('explore-run').click()
    await expect(page.getByTestId('explore-notice')).toBeVisible()
    await expect(page.getByTestId('explore-ran')).toHaveCount(0)
    await page.waitForTimeout(1500)
    expect(reads).toHaveLength(0)
  })

  test('the range picker rewrites the address and runs again over the new window', async ({ page }) => {
    const reads = watchRangeReads(page)
    await page.goto(explore({ expr: EXPR }))
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThan(0)
    const before = reads.length
    await page.getByTestId('dashboard-time-range').click()
    await page.getByRole('button', { name: 'Last 6h', exact: true }).click()
    await expect(page).toHaveURL(/[?&]from=now-6h(&|$)/)
    await expect.poll(() => reads.slice(before).some((r) => Math.abs(spanOf(r) - 21_600) <= r.step), { timeout: 30_000 }).toBe(true)
  })

  test('the store picker: Logs shows its hint and clears the query, and the address follows', async ({ page }) => {
    // the picker shows once the cluster has a second store: a log store is stood in, and nothing is read from it here
    await page.route('**/api/v1/cluster/features**', async (route) => {
      const res = await route.fetch()
      await route.fulfill({ response: res, json: { ...(await res.json()), logSearch: { enabled: true, clusters: [CLUSTER], backend: 'loki' } } })
    })
    await page.goto(explore({ expr: EXPR }))
    await expect(page.getByTestId('explore-ran')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('explore-store').click()
    await page.getByRole('option', { name: 'Logs (LogQL)', exact: true }).click()
    await expect(page).toHaveURL(/[?&]store=loki(&|$)/)
    await page.getByTestId('explore-keys-toggle').click()
    await expect(page.getByTestId('explore-store-hint')).toBeVisible()
    await expectQuery(page, EXPR)
    await expect(page).not.toHaveURL(/[?&]expr=/)
    await expect(page.getByTestId('explore-not-run')).toBeVisible()
  })

  test("an empty Logs box shows its example in the log store's own label name", async ({ page }) => {
    // the features answer is stood in: a log store whose namespace label is k8s_namespace_name; nothing is read from it
    await page.route('**/api/v1/cluster/features**', async (route) => {
      const res = await route.fetch()
      const logSearch = { enabled: true, clusters: [CLUSTER], backend: 'loki', labels: { namespace: 'k8s_namespace_name', pod: 'k8s_pod_name' } }
      await route.fulfill({ response: res, json: { ...(await res.json()), logSearch } })
    })
    await page.goto(explore({ store: 'loki', kind: 'logs' }))
    await expect(page.getByTestId('explore-query')).toContainText('{k8s_namespace_name="web"}', { timeout: 20_000 })
  })

  test('"Add to dashboard" with a new dashboard: it is private, of the cluster, and holds the query as the one panel', async ({ page, request }) => {
    await page.goto(explore({ expr: EXPR }))
    await expect(page.getByTestId('explore-add')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('explore-add').click()
    await expect(page.getByTestId('explore-add-dialog')).toBeVisible()
    await page.getByTestId('explore-add-panel-title').fill(`Explore panel ${tag}`)
    await page.getByTestId('explore-add-mode-new').click()
    await page.getByTestId('explore-add-new-title').fill(`E2E explore ${tag}`)
    await page.getByTestId('explore-add-save').click()
    await expect(page.getByTestId('explore-add-done')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('explore-add-open').click()
    await expect(page).toHaveURL(/\/dashboards\/[0-9a-f-]+/, { timeout: 20_000 })
    const id = new URL(page.url()).pathname.split('/').pop() as string
    made.push(id)
    await expect(page.getByTestId('dashboard-panel')).toHaveCount(1, { timeout: 20_000 })

    const stored = await readDashboard(request, admin, id)
    expect(stored.visibility).toBe('private')
    expect(stored.dashboard.metadata.scope.cluster).toBe(CLUSTER)
    expect(stored.dashboard.metadata.title).toBe(`E2E explore ${tag}`)
    const panels = Object.values(stored.dashboard.spec.panels as Record<string, { title: string; kind: string; queries: { store: string; expr: string }[] }>)
    expect(panels).toHaveLength(1)
    expect(panels[0]).toMatchObject({ title: `Explore panel ${tag}`, kind: 'timeseries' })
    expect(panels[0].queries[0]).toMatchObject({ store: 'prometheus', expr: EXPR })
    expect(stored.dashboard.spec.time).toMatchObject({ from: 'now-1h', to: 'now' })
  })

  test('"Add to dashboard" with an existing one: the panel goes on top and the others move down, at version 2', async ({ page, request }) => {
    const spec = {
      time: { from: 'now-1h', to: 'now' },
      panels: { old: { kind: 'stat', title: 'Old', queries: [prom('A', 'count(up)', true)] } },
      layout: { items: [{ panel: 'old', x: 0, y: 0, w: 12, h: 4 }] },
    }
    const target = await createDashboard(request, admin, dashboardOf(`e2e-explore-target-${tag}`, `E2E explore target ${tag}`, spec), 'e2e explore target')
    made.push(target.id)

    await page.goto(explore({ expr: EXPR }))
    await expect(page.getByTestId('explore-add')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('explore-add').click()
    await page.getByTestId('explore-add-panel-title').fill(`From explore ${tag}`)
    await page.getByTestId('explore-add-filter').fill(tag)
    await page.getByTestId('explore-add-target').filter({ hasText: `E2E explore target ${tag}` }).click()
    await page.getByTestId('explore-add-save').click()
    await expect(page.getByTestId('explore-add-done')).toBeVisible({ timeout: 20_000 })

    const stored = await readDashboard(request, admin, target.id)
    expect(stored.dashboard.metadata.version).toBe(2)
    const panels = stored.dashboard.spec.panels as Record<string, { title: string }>
    expect(Object.keys(panels)).toHaveLength(2)
    const added = Object.entries(panels).find(([, p]) => p.title === `From explore ${tag}`)![0]
    const items = stored.dashboard.spec.layout.items as { panel: string; y: number }[]
    expect(items.find((i) => i.panel === added)!.y).toBe(0)
    expect(items.find((i) => i.panel === 'old')!.y).toBeGreaterThan(0)
  })
})
