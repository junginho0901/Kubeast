import { test, expect } from '@playwright/test'
import { bearer, createDashboard, dashboardOf, login, moduleOff, removeDashboard, stamp } from './dashboards-ui-support'

// The Observability group of the sidebar: the starred dashboards under the Dashboards line, the Service map, Coverage and
// Data sources lines, and the Service map screen, which reads nothing before a namespace is chosen.

const spec = { time: { from: 'now-1h', to: 'now' }, panels: { a: { kind: 'text', title: 'Note', options: { content: 'hello' } } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 4 }] } }

test.describe('dashboards sidebar lines and the Service map screen', () => {
  let admin = ''
  let skip = ''
  const tag = stamp()
  let id = ''
  let callGraph = false
  // chart alerting.mode b: the Data sources line is in the Admin group and opens its own screen
  let alertingB = false

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const made = await createDashboard(request, admin, dashboardOf(`e2e-nav-${tag}`, `E2E nav ${tag}`, spec))
    id = made.id
    const features = await (await request.get('/api/v1/cluster/features', { headers: bearer(admin) })).json()
    callGraph = features?.callGraph?.enabled === true
    alertingB = features?.alerting?.mode === 'b'
  })

  test.afterAll(async ({ request }) => {
    if (!id) return
    await request.delete(`/api/v1/dashboards/${id}/star`, { headers: bearer(admin), failOnStatusCode: false })
    await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('a starred dashboard is listed under Dashboards and All starred opens the starred-only list', async ({ page, request }) => {
    expect((await request.put(`/api/v1/dashboards/${id}/star`, { headers: bearer(admin) })).status()).toBe(204)
    await page.goto('/dashboards')
    const item = page.getByTestId('nav-starred-item').filter({ hasText: `E2E nav ${tag}` })
    await expect(item).toBeVisible()
    await page.getByTestId('nav-starred-all').click()
    await expect(page).toHaveURL(/\/dashboards\?starred=1/)
    await expect(page.getByTestId('dashboards-starred-only')).toHaveAttribute('aria-checked', 'true')
    await item.click()
    await expect(page).toHaveURL(new RegExp(`/dashboards/${id}`))
    expect((await request.delete(`/api/v1/dashboards/${id}/star`, { headers: bearer(admin) })).status()).toBe(204)
  })

  test('the Data sources line leads an administrator to the Admin clusters page, and the Service map line follows the call graph', async ({ page }) => {
    await page.goto('/dashboards')
    if (callGraph) await expect(page.getByTestId('nav-service-map')).toBeVisible()
    else await expect(page.getByTestId('nav-service-map')).toHaveCount(0)
    // the admin group of the sidebar is open on an admin page
    if (alertingB) await page.goto('/admin/audit')
    await expect(page.getByTestId('nav-data-sources')).toBeVisible()
    await page.getByTestId('nav-data-sources').click()
    await expect(page).toHaveURL(alertingB ? /\/admin\/data-sources/ : /\/admin\/clusters/)
  })

  test('the Service map screen asks for a namespace and reads no call graph until one is chosen', async ({ page }) => {
    const reads: string[] = []
    page.on('request', (r) => { if (r.url().includes('/resource-graph')) reads.push(r.url()) })
    await page.goto('/service-map')
    await expect(page.getByTestId('service-map-page')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Service map' })).toBeVisible()
    await expect(page.getByTestId('service-map-pick')).toBeVisible()
    await expect(page.getByTestId('service-map-namespace')).toBeVisible()
    expect(reads).toEqual([])
    await page.getByTestId('service-map-namespace').click()
    await expect(page.getByTestId('service-map-namespace-choose')).toBeVisible()
    const options = page.getByTestId('service-map-namespace-option')
    if ((await options.count()) > 0) {
      await options.first().click()
      await expect(page.getByTestId('service-map-pick')).toHaveCount(0)
      await expect.poll(() => reads.length).toBeGreaterThan(0)
    }
  })
})
