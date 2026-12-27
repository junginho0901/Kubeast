import { test, expect } from '@playwright/test'
import { CLUSTER, bearer, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// A `*` dashboard whose cluster variable holds several clusters: each series is drawn once a cluster and named by it, a
// log query asks for one cluster, and an address naming one cluster says nothing of the other. Read only on the stores; the
// dashboard it makes is removed at the end. It skips with the reason where the module is off or one cluster is registered.

// The clusters the setup gave a Prometheus (ids). Said by the setup, not asked of the product under test: the one the
// dashboards are read on, which the kind scripts register with the addons; name more where more have one.
const PROMETHEUS_CLUSTERS = (process.env.E2E_PROMETHEUS_CLUSTERS || CLUSTER).split(',').map((s) => s.trim()).filter(Boolean)

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

test.describe('dashboards · one panel over several clusters', () => {
  let admin = ''
  let skip = ''
  let id = ''
  let clusters: Array<{ id: string; name: string; display_name?: string }> = []
  const tag = stamp()
  const withPrometheus = new Set(PROMETHEUS_CLUSTERS)

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    // the cluster the dashboards are read on first, then one that has a Prometheus where there is one
    const all: typeof clusters = (await (await request.get('/api/v1/clusters', { headers: bearer(admin) })).json()).items ?? []
    const rank = (c: { id: string }) => (c.id === CLUSTER ? 0 : withPrometheus.has(c.id) ? 1 : 2)
    clusters = [...all].sort((a, b) => rank(a) - rank(b)).slice(0, 2)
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
    // with one Prometheus this run does not see two clusters' values side by side: say so in the result
    const drawn = clusters.filter((c) => withPrometheus.has(c.id)).length
    if (drawn < 2) test.info().annotations.push({ type: 'not seen', description: `values of two clusters side by side: ${drawn} of the two has a Prometheus` })
    // inside the panel: the variable chip and the notes name the clusters too
    const one = page.locator('[data-testid="dashboard-panel"][data-panel="one"]')
    // the panel is drawn from a cluster that has one, so both have to hold: the cluster the run reads has
    expect(withPrometheus.has(clusters[0].id), 'the first cluster has a Prometheus').toBe(true)
    for (const c of clusters.filter((c) => withPrometheus.has(c.id))) await expect(one.getByRole('cell', { name: c.display_name || c.name, exact: true })).toBeVisible({ timeout: 20_000 })
    // a cluster that gave nothing is named by its own line: one for each without a Prometheus, none else
    const without = clusters.filter((c) => !withPrometheus.has(c.id))
    await expect(one.getByTestId('panel-cluster-note')).toHaveText(without.map((c) => new RegExp(`${escaped(c.display_name || c.name)}: no Prometheus`)))
    await expect(page.getByText('Query A was not sent: select one cluster.')).toBeVisible({ timeout: 20_000 })
    await page.goto(`/dashboards/${id}?var-cluster=${clusters[0].id}`)
    await expect(page.getByTestId('dashboard-several-clusters')).toHaveCount(0)
  })
})
