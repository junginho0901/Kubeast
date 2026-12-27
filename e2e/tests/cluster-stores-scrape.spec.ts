import { test, expect, type APIRequestContext } from '@playwright/test'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, bearer, login, moduleOff, stamp } from './dashboards-crud-support'

// Admin > Clusters > Stores, a metrics store's scrape interval: a value the console cannot use holds Save back, a good one
// is stored and shown again on edit, and emptying it takes it off. The store's address answers nothing: it is never
// read here, and it is removed at the end. Skips where the dashboards module is off or the address is not allowed.

test.describe('admin clusters: a metrics store scrape interval', () => {
  let admin = ''
  let skip = ''
  const name = `e2e-sc${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
  })

  test.afterAll(async ({ request }) => {
    if (!admin || skip) return
    const removed = await request.delete(`/api/v1/clusters/${CLUSTER}/stores/metrics/${name}`, { headers: bearer(admin), failOnStatusCode: false })
    expect([204, 404], 'the store is removed').toContain(removed.status())
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const stored = async (request: APIRequestContext) => {
    const res = await request.get(`/api/v1/clusters/${CLUSTER}/stores`, { headers: bearer(admin) })
    expect(res.status(), await res.text()).toBe(200)
    return ((await res.json()).items as { name: string; signal: string; scrape_interval?: string }[]).find((s) => s.name === name)
  }

  test('is checked before it is saved, kept, and taken off when emptied', async ({ page, request }) => {
    // the window offers no Add for metrics until the cluster has a metrics store, so the first one is made over the API
    const made = await request.post(`/api/v1/clusters/${CLUSTER}/stores`, {
      headers: bearer(admin), failOnStatusCode: false,
      data: { signal: 'metrics', name, kind: 'prometheus', url: 'http://host.docker.internal:1' },
    })
    test.skip(made.status() === 400 && (await made.text()).includes('clusterStoreAllowedHosts'), 'host.docker.internal is not in features.clusterStoreAllowedHosts')
    expect(made.status(), await made.text()).toBe(201)

    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`stores-cluster-${CLUSTER}`).click(ACT)
    await page.getByTestId(`cluster-store-edit-metrics/${name}`).click(ACT)

    const save = page.getByTestId('cluster-store-save')
    const field = page.getByTestId('cluster-store-scrape')
    for (const bad of ['2h', '90', '1.5s']) {
      await field.fill(bad)
      await expect(page.getByTestId('cluster-store-problem'), bad).toBeVisible()
      await expect(save, bad).toBeDisabled()
    }
    await field.fill('1m')
    await expect(page.getByTestId('cluster-store-problem')).toHaveCount(0)
    await save.click(ACT)
    await expect(page.getByTestId('cluster-store-form')).toHaveCount(0, ACT)
    expect((await stored(request))?.scrape_interval).toBe('1m')

    await page.getByTestId(`cluster-store-edit-metrics/${name}`).click(ACT)
    await expect(field).toHaveValue('1m')
    await expect(save, 'nothing changed yet').toBeDisabled()
    await field.fill('')
    await save.click(ACT)
    await expect(page.getByTestId('cluster-store-form')).toHaveCount(0, ACT)
    expect((await stored(request))?.scrape_interval ?? '').toBe('')
    expect(await stored(request)).toBeTruthy()
  })
})
