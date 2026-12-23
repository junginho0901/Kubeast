import { test, expect } from '@playwright/test'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, login, moduleOff } from './dashboards-crud-support'

// Admin > Clusters > Stores > Add: "Find in the cluster" reads the cluster's Services once (stood in for here), lists
// what looks like a Loki store with the not-connected note, and picking one fills the kind and the Service and saves
// nothing. A refusal is said with the server's reason and leaves the hand-typed field as it is. It runs when the
// dashboards module is on for the cluster and skips with the reason otherwise.

const SERVICES = /\/api\/v1\/cluster\/services\/all(\?|$)/
const service = (name: string, port: number) => ({ name, namespace: 'logging', type: 'ClusterIP', cluster_ip: '10.0.0.1', ports: [{ port, target_port: String(port), protocol: 'TCP' }], selector: { 'app.kubernetes.io/name': name }, created_at: '' })

test.describe('admin clusters: store candidates', () => {
  let skip = ''
  test.beforeAll(async ({ request }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
  })
  test.beforeEach(() => test.skip(!!skip, skip))

  const openAdd = async (page: import('@playwright/test').Page) => {
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`stores-cluster-${CLUSTER}`).click(ACT)
    await page.getByTestId('cluster-stores-add-logs').click(ACT)
  }

  test('lists the candidates, fills the kind and the Service on a pick, and saves nothing', async ({ page }) => {
    const reads: string[] = []
    const writes: string[] = []
    await page.route(SERVICES, async (route) => {
      reads.push(route.request().url())
      await route.fulfill({ json: [service('loki-gateway', 80), service('loki-headless', 3100), service('web', 8080)] })
    })
    page.on('request', (r) => { if (r.method() !== 'GET' && /\/clusters\/[^/]+\/stores/.test(r.url())) writes.push(`${r.method()} ${r.url()}`) })
    await openAdd(page)
    expect(reads).toHaveLength(0)
    await page.getByTestId('cluster-store-find').click(ACT)
    await expect(page.getByTestId('cluster-store-find-note')).toContainText('Nothing was connected to yet', ACT)
    await expect(page.getByTestId('cluster-store-candidate-logging/loki-gateway:80')).toBeVisible(ACT)
    await expect(page.getByTestId('cluster-store-candidate-logging/loki-headless:3100')).toHaveCount(0)
    await page.getByTestId('cluster-store-pick-logging/loki-gateway:80').click(ACT)
    await expect(page.getByTestId('cluster-store-service')).toHaveValue('logging/loki-gateway:80')
    await expect(page.getByTestId('cluster-store-kind')).toHaveText('loki')
    expect(reads).toHaveLength(1)
    expect(writes).toEqual([])
  })

  test('says a refusal with the reason and keeps the typed Service', async ({ page }) => {
    await page.route(SERVICES, (route) => route.fulfill({ status: 403, json: { detail: 'You do not hold resource.service.list on this cluster' } }))
    await openAdd(page)
    await page.getByTestId('cluster-store-service').fill('logging/loki:3100')
    await page.getByTestId('cluster-store-find').click(ACT)
    await expect(page.getByTestId('cluster-store-find-refused')).toContainText('resource.service.list', ACT)
    await expect(page.getByTestId('cluster-store-service')).toHaveValue('logging/loki:3100')
  })
})
