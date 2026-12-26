import { test, expect } from '@playwright/test'
import { bearer, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// A `*` dashboard whose cluster variable holds several clusters: each series is drawn once a cluster and named by it, a
// log query asks for one cluster, and an address naming one cluster says nothing of the other. Read only on the stores; the
// dashboard it makes is removed at the end. It skips with the reason where the module is off or one cluster is registered.

test.describe('dashboards · one panel over several clusters', () => {
  let admin = ''
  let skip = ''
  let id = ''
  let clusters: Array<{ id: string; name: string; display_name?: string }> = []
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    clusters = ((await (await request.get('/api/v1/clusters', { headers: bearer(admin) })).json()).items ?? []).slice(0, 2)
    if (clusters.length < 2) {
      skip = 'one cluster is registered: two are needed'
      return
    }
    const doc = dashboardOf(`e2e-multi-${tag}`, `E2E multi ${tag}`, {
      time: { from: 'now-1h', to: 'now' },
      variables: [{ name: 'cluster', label: 'Cluster', kind: 'cluster', multi: true, current: { value: clusters.map((c) => c.id) } }],
      panels: {
        one: { kind: 'table', title: 'One', queries: [prom('A', 'vector(1)', true)] },
        logs: { kind: 'logs', title: 'Lines', queries: [{ refId: 'A', store: 'loki', expr: '{namespace="kube-system"}' }] },
      },
      layout: { items: [{ panel: 'one', x: 0, y: 0, w: 12, h: 8 }, { panel: 'logs', x: 12, y: 0, w: 12, h: 8 }] },
    })
    doc.metadata.scope.cluster = '*'
    id = (await createDashboard(request, admin, doc, 'e2e multi cluster')).id
  })

  test.afterAll(async ({ request }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('asks each cluster, names the series by it and asks a log panel for one', async ({ page }) => {
    const asked: string[] = []
    page.on('request', (r) => {
      const url = new URL(r.url())
      if (url.pathname === '/api/v1/obs/prometheus/query') asked.push(url.searchParams.get('cluster') ?? '')
    })
    await page.goto(`/dashboards/${id}`)
    await expect.poll(() => new Set(asked).size, { timeout: 20_000 }).toBe(2)
    // inside the panel: the variable chip and the notes name the clusters too
    const one = page.locator('[data-testid="dashboard-panel"][data-panel="one"]')
    for (const c of clusters) await expect(one.getByText(c.display_name || c.name).first()).toBeVisible({ timeout: 20_000 })
    // a cluster that failed is named in the panel too, by its line: there is none
    await expect(one.getByTestId('panel-cluster-note')).toHaveCount(0)
    await expect(page.getByText('Query A was not sent: select one cluster.')).toBeVisible({ timeout: 20_000 })
    await page.goto(`/dashboards/${id}?var-cluster=${clusters[0].id}`)
    await expect(page.getByTestId('dashboard-several-clusters')).toHaveCount(0)
  })
})
