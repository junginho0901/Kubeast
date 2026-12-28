import { test, expect, type Page } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, login, moduleOff } from './dashboards-crud-support'
import { patchFeatures } from './screen-stand-ins'

// Dashboards > the files tab (/dashboards?tab=provisioned): what the last scan of the mounted files found, and "Read the
// files again". The kit mounts no dashboard files, so the module's name in the features answer and the two provisioning
// routes are answered here: this holds the screen and what it asks. It skips where the dashboards module is off.

const source = (over: Record<string, unknown> = {}) => ({
  name: 'e2e-files', visibility: 'shared', last_scan_at: '2026-01-01T00:00:00Z', files: 9, created: 2, updated: 3, unchanged: 4, restored: 5,
  missing: 6, ignored: 7, failed: 1, failures: [{ file: 'broken.json', reason: 'e2e: not a dashboard' }], complete: false, ...over,
})
const status = (sources: unknown[]) => ({ pod: 'dashboards-e2e', watch: 'on', reconcile_minutes: 5, sources })

test.describe('the dashboard files tab', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request, ADMIN_EMAIL, ADMIN_PASSWORD))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const open = async (page: Page, answers: { reload: { status: number; json: unknown }; asked: string[] }) => {
    const enabled = await (await page.request.get('/api/v1/cluster/features')).json()
    await patchFeatures(page, { modules: { ...enabled.modules, enabled: [...(enabled.modules?.enabled ?? []), 'dashboards-provisioning'] } })
    await page.route('**/api/v1/dashboards/provisioning/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      answers.asked.push(`${route.request().method()} ${path.split('/').pop()}`)
      if (path.endsWith('/reload')) return route.fulfill(answers.reload)
      return route.fulfill({ json: status([source()]) })
    })
    await page.goto('/dashboards?tab=provisioned')
    await expect(page.getByTestId('provisioning-tab')).toBeVisible({ timeout: 20_000 })
  }

  test('lists each source with its counts and the files that failed, and reads again on request', async ({ page }) => {
    const answers = { reload: { status: 200, json: status([source({ failed: 0, failures: [], complete: true, created: 8 })]) }, asked: [] as string[] }
    await open(page, answers)
    const row = page.getByTestId('provisioning-row')
    await expect(row).toHaveCount(1)
    // files, created, updated, unchanged, restored, missing, ignored, failed: each cell its own number
    const cells = (counts: number[]) => [/e2e-files/, 'shared', /\d/, ...counts.map(String)]
    await expect(row.locator('td')).toHaveText(cells([9, 2, 3, 4, 5, 6, 7, 1]))
    await expect(page.getByTestId('provisioning-failures')).toContainText('broken.json')
    await expect(page.getByTestId('provisioning-failures')).toContainText('e2e: not a dashboard')
    await expect(page.getByTestId('provisioning-incomplete')).toBeVisible()
    expect(answers.asked, 'read once, with no timer of its own').toEqual(['GET status'])

    await page.getByTestId('provisioning-reload').click()
    await expect(page.getByTestId('provisioning-failures')).toHaveCount(0)
    await expect(page.getByTestId('provisioning-incomplete')).toHaveCount(0)
    await expect(page.getByTestId('provisioning-note')).toHaveCount(0)
    await expect(row.locator('td')).toHaveText(cells([9, 8, 3, 4, 5, 6, 7, 0]))
    expect(answers.asked).toEqual(['GET status', 'POST reload'])
  })

  test('a scan still going says so, and a failed reload keeps the last answer and names the reason', async ({ page }) => {
    const answers = { reload: { status: 202, json: status([source()]) as unknown }, asked: [] as string[] }
    await open(page, answers)
    await page.getByTestId('provisioning-reload').click()
    const note = page.getByTestId('provisioning-note')
    await expect(note).toHaveAttribute('role', 'status')
    answers.reload = { status: 500, json: { detail: 'e2e: the scan could not start' } }
    await page.getByTestId('provisioning-reload').click()
    await expect(note).toHaveAttribute('role', 'alert')
    await expect(note).toContainText('e2e: the scan could not start')
    await expect(page.getByTestId('provisioning-row')).toHaveCount(1)
  })
})
