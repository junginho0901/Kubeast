import { test, expect } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// Four small changes of the dashboard 25 that had no browser test: the dashboard list finds a title whatever the order of the words
// (item 15), the units `locale`, `pps` and `eps` (11), names of upright bars written at an angle (18) and a group-by variable that lists the
// labels in the data (4). Constants (`vector(n)`) and the store's own labels; the dashboards it makes are its own and are removed at the
// end. It skips with the reason where the dashboards module is off. Written, not run in this wave.

test.describe('dashboards 25 · small changes', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const made = await createDashboard(request, admin, dashboardOf(`e2e-d25-more-${tag}`, `E2E alpha beta ${tag}`, {
      time: { from: 'now-1h', to: 'now' },
      panels: {
        big: { kind: 'stat', title: 'Locale', queries: [prom('A', 'vector(1234567)', true)], fieldDefaults: { unit: 'locale' } },
        pps: { kind: 'stat', title: 'Packets', queries: [prom('A', 'vector(1500)', true)], fieldDefaults: { unit: 'pps' } },
        eps: { kind: 'stat', title: 'Events', queries: [prom('A', 'vector(1500)', true)], fieldDefaults: { unit: 'eps' } },
        grp: { kind: 'stat', title: 'Grouped', queries: [prom('A', 'sum by ($by) (vector(1))', true)] },
        flat: { kind: 'barchart', title: 'Flat', queries: [prom('A', 'vector(3)', true), prom('B', 'vector(9)', true)], options: { orientation: 'vertical' } },
        tilted: { kind: 'barchart', title: 'Tilted', queries: [prom('A', 'vector(3)', true), prom('B', 'vector(9)', true)], options: { orientation: 'vertical', xTickLabelRotation: 45 } },
      },
      layout: { items: [
        { panel: 'big', x: 0, y: 0, w: 8, h: 5 }, { panel: 'pps', x: 8, y: 0, w: 8, h: 5 }, { panel: 'eps', x: 16, y: 0, w: 8, h: 5 },
        { panel: 'grp', x: 0, y: 13, w: 8, h: 5 }, { panel: 'flat', x: 0, y: 5, w: 12, h: 8 }, { panel: 'tilted', x: 12, y: 5, w: 12, h: 8 },
      ] },
      variables: [{ name: 'by', label: 'Group by', kind: 'groupby', options: [{ text: 'job', value: 'job' }] }],
    }), 'e2e d25 more')
    id = made.id
  })

  test.afterAll(async ({ request }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('the list finds a title with its words in another order', async ({ page }) => {
    await page.goto(`/dashboards?cluster=${CLUSTER}`)
    await page.getByTestId('dashboards-search').fill(`${tag} beta alpha`)
    const row = page.getByTestId('dashboards-row').filter({ hasText: `E2E alpha beta ${tag}` })
    await expect(row).toHaveCount(1, { timeout: 20_000 })
    await page.getByTestId('dashboards-search').fill(`${tag} gamma alpha`)
    await expect(row).toHaveCount(0, { timeout: 20_000 })
  })

  test('locale draws commas, pps and eps draw their own endings', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('stat-figure').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('stat-figure').nth(0)).toContainText('1,234,567')
    await expect(page.getByTestId('stat-figure').nth(1)).toContainText('p/s')
    await expect(page.getByTestId('stat-figure').nth(2)).toContainText('evt/s')
  })

  test('upright bar names are written at the angle the panel asks and flat when it asks none', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    const panels = page.getByTestId('barchart-panel')
    await expect(panels).toHaveCount(2, { timeout: 30_000 })
    await expect(panels.nth(0).locator('[style*="rotate("]')).toHaveCount(0)
    await expect(panels.nth(1).locator('[style*="rotate(45deg)"]').first()).toBeAttached()
  })

  test('a group-by variable lists the labels in the data under the saved choices', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await page.getByTestId('dashboard-variable-by').click()
    await expect(page.getByTestId('choice-labels')).toBeVisible({ timeout: 20_000 })
    // a many-choice list is a list of toggle buttons; `up` has an instance label on every store that scrapes anything; the saved choice (job) stays first and __name__ is never offered
    await expect(page.getByRole('button', { name: 'job', exact: true })).toBeVisible()
    // the list is long: the box that filters the options brings the name up
    const filter = page.getByPlaceholder(/Filter the options|선택지 거르기/)
    await filter.fill('instance')
    await expect(page.getByRole('button', { name: 'instance', exact: true })).toBeVisible()
    await filter.fill('__name')
    await expect(page.getByRole('button', { name: '__name__', exact: true })).toHaveCount(0)
  })
})
