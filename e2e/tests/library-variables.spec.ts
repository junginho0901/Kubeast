import { test, expect, type APIRequestContext } from '@playwright/test'
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, docOf, login, moduleOff, stamp,
} from './dashboards-crud-support'

// The library variables on the screens: the Library variables tab (/dashboards?tab=library-variables) with its use count
// and "Where used", a dashboard's variables taking one in ("Add library variable"), and Unlink. A library variable and
// the dashboard linking to it are made through the API and deleted at the end (the dashboard first: one in use cannot be
// deleted). It skips where the dashboards module is off or the service serves no library variables.

async function makeVariable(request: APIRequestContext, token: string, name: string): Promise<string> {
  const res = await request.post('/api/v1/dashboards/library-variables', {
    headers: bearer(token),
    data: { name, cluster: CLUSTER, visibility: 'shared', variable: { name, kind: 'custom', options: [{ text: 'one', value: 'one' }, { text: 'two', value: 'two' }] } },
  })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).id as string
}

test.describe('library variables', () => {
  let admin = ''
  let skip = ''
  let libId = ''
  let dashId = ''
  const made = new Made()
  const run = `e2evar${stamp()}`
  const name = `${run}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const probe = await request.get('/api/v1/dashboards/library-variables', { headers: bearer(admin) })
    if (probe.status() === 404) {
      skip = 'the dashboards-service of this build serves no library variables (404)'
      return
    }
    libId = await makeVariable(request, admin, name)
    const doc = docOf(`e2e-var-${run}`, `E2E variable user ${run}`)
    ;(doc.spec as { variables?: unknown[] }).variables = [{ name, kind: 'custom', libraryVariable: { id: libId } }]
    dashId = (await made.dashboard(request, admin, doc, 'shared')).dashboard.metadata.id
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    if (admin && libId) await request.delete(`/api/v1/dashboards/library-variables/${libId}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('the tab lists it with the dashboards using it', async ({ page }) => {
    await page.goto(`/dashboards?cluster=${CLUSTER}&tab=library-variables`)
    await expect(page.getByTestId('library-variables-tab')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('library-variables-search').fill(run)
    const row = page.getByTestId('library-variables-row')
    await expect(row).toHaveCount(1, { timeout: 20_000 })
    await expect(row.getByTestId('library-variables-uses')).toHaveText('1')
    await row.getByTestId('library-variables-open').click()
    await expect(page.getByTestId('library-variables-usage').locator(`a[href$="/dashboards/${dashId}"]`)).toHaveCount(1, { timeout: 20_000 })
  })

  test('the dashboard marks it, and Unlink keeps it as the dashboard\'s own', async ({ page }) => {
    await page.goto(`/dashboards/${dashId}?cluster=${CLUSTER}`)
    // no panel names it, so the bar holds it behind this button
    await page.getByTestId('dashboard-variables-unused').click({ timeout: 20_000 })
    await expect(page.getByTestId(`dashboard-variable-library-${name}`)).toBeVisible({ timeout: 20_000 })
    // the Variables tab is the full editor's, not the view's edit mode
    await page.goto(`/dashboards/${dashId}/edit?cluster=${CLUSTER}`)
    await page.getByTestId('editor-tab-variables').click()
    await expect(page.getByTestId('variable-library-mark')).toBeVisible()
    await page.getByTestId('variable-unlink').click()
    await expect(page.getByTestId('variable-library-mark')).toHaveCount(0)
  })

  test('a new variable is taken from the library, under another name when it is there already', async ({ page }) => {
    await page.goto(`/dashboards/${dashId}/edit?cluster=${CLUSTER}`)
    await page.getByTestId('editor-tab-variables').click()
    await page.getByTestId('variable-add-library').click()
    await page.getByTestId('library-variable-search').fill(run)
    await page.getByTestId('library-variable-use').click()
    await expect(page.getByTestId('library-variable-rename')).toBeVisible()
    await page.getByTestId('library-variable-rename-use').click()
    await expect(page.getByTestId('variable-row')).toHaveCount(2)
    await expect(page.getByTestId('variable-row').nth(1)).toContainText(`${name}_2`)
  })
})
