import { test, expect } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, docOf, login, moduleOff, stamp } from './dashboards-crud-support'

// The screens of a dashboard kept from files. The mark comes on the dashboard's read (the install's own source files
// are not set up by the spec: the answer is given the mark on its way back): no edit, a Save as a copy that makes a
// private dashboard of the person's. Skips where the dashboards module is off.

test.describe('a dashboard kept from files', () => {
  let admin = ''
  let skip = ''
  let dashId = ''
  const made = new Made()
  const run = `e2eprov${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    dashId = (await made.dashboard(request, admin, docOf(`e2e-${run}`, `E2E kept ${run}`), 'shared')).dashboard.metadata.id
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('has no edit, and Save as a copy makes one of the person\'s own', async ({ page }) => {
    await page.route(new RegExp(`/api/v1/dashboards/${dashId}(\\?|$)`), async (route) => {
      const res = await route.fetch()
      await route.fulfill({ response: res, json: { ...(await res.json()), provisioned: { source: 'e2e', missing: false } } })
    })
    await page.goto(`/dashboards/${dashId}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-provisioned')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-edit')).toHaveCount(0)
    await page.getByTestId('dashboard-save-copy').click()
    await expect(page).not.toHaveURL(new RegExp(`/dashboards/${dashId}(\\?|$)`), { timeout: 20_000 })
    await expect(page.getByTestId('dashboard-edit')).toBeVisible()
  })
})
