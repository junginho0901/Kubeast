import { test, expect } from '@playwright/test'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, bearer, login, moduleOff, stamp } from './dashboards-crud-support'

// Admin > Clusters > Stores (the dashboards module's window): open it from the cluster's row, add a log store, see
// it listed, delete it. It runs when the dashboards module is on for the cluster and skips with the reason
// otherwise. The store has a name of this run and is removed at the end, by the API too if the screen did not.

test.describe('admin clusters: the stores window', () => {
  let admin = ''
  let skip = ''
  const name = `e2e-st${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
  })

  test.afterAll(async ({ request }) => {
    if (admin) await request.delete(`/api/v1/clusters/${CLUSTER}/stores/logs/${name}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('opens from the row, adds a log store and deletes it', async ({ page }) => {
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`stores-cluster-${CLUSTER}`).click(ACT)
    await expect(page.getByTestId('cluster-stores-logs')).toBeVisible(ACT)

    await page.getByTestId('cluster-stores-add-logs').click(ACT)
    await page.getByTestId('cluster-store-name').fill(name)
    await page.getByTestId('cluster-store-kind').click()
    await page.getByRole('option', { name: 'loki', exact: true }).click()
    await page.getByTestId('cluster-store-url').fill('https://loki.e2e.invalid')
    await page.getByTestId('cluster-store-save').click(ACT)
    const row = page.getByTestId(`cluster-store-logs/${name}`)
    await expect(row).toBeVisible(ACT)

    await page.getByTestId(`cluster-store-delete-logs/${name}`).click(ACT)
    await page.getByTestId('cluster-store-delete-go').click(ACT)
    await expect(row).toHaveCount(0, ACT)
  })
})
