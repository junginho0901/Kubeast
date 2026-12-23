import { test, expect, type APIRequestContext } from '@playwright/test'
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, docOf, dropPerson, login, makePerson, moduleOff, openAs, stamp, type Person,
} from './dashboards-crud-support'

// The Library panels tab of the Dashboards screen (/dashboards?tab=library): the library panels a person may read, each
// with its kind, folder, cluster, visibility and how many dashboards use it, a search by name, and "Where used", which
// lists the dashboards that use one. The tab shows only to a person who may change dashboards or when there is a library
// panel to read, so a person with nothing to use never opens an empty place; with the service not serving library
// panels (404) it is left out too. A library panel and the dashboard linking to it are made through the API and
// deleted at the end (the dashboard first: a library panel in use cannot be deleted).
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER and the service serves library panels; it skips
// with the reason otherwise.

const LIST = /\/api\/v1\/dashboards\/library-panels(\?|$)/

async function makeLibrary(request: APIRequestContext, token: string, name: string): Promise<string> {
  const res = await request.post('/api/v1/dashboards/library-panels', {
    headers: bearer(token),
    data: { name, cluster: CLUSTER, visibility: 'shared', panel: { kind: 'text', title: name, options: { mode: 'markdown', content: 'made by the e2e spec' } } },
  })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).id as string
}

test.describe('library panels tab', () => {
  let admin = ''
  let skip = ''
  let reader: Person | undefined
  let libId = ''
  let dashId = ''
  const made = new Made()
  const run = `e2edash${stamp()}`
  const libName = `E2E library ${run}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const probe = await request.get('/api/v1/dashboards/library-panels', { headers: bearer(admin) })
    if (probe.status() === 404) {
      skip = 'the dashboards-service of this build serves no library panels (404)'
      return
    }
    libId = await makeLibrary(request, admin, libName)
    const doc = docOf(`e2e-lib-${run}`, `E2E library user ${run}`)
    doc.spec.panels = { lp: { kind: 'text', libraryPanel: { id: libId } } } as never
    doc.spec.layout = { items: [{ panel: 'lp', x: 0, y: 0, w: 12, h: 4 }] }
    dashId = (await made.dashboard(request, admin, doc, 'shared')).dashboard.metadata.id
    reader = await makePerson(request, admin, 'lib-read', 'Read')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    if (admin && libId) await request.delete(`/api/v1/dashboards/library-panels/${libId}`, { headers: bearer(admin), failOnStatusCode: false })
    await dropPerson(request, admin, reader)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('the tab opens from the Dashboards screen: the address keeps it, and the panel is listed with the dashboards using it', async ({ page }) => {
    await page.goto(`/dashboards?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboards-tabs')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboards-tab-dashboards')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('dashboards-tab-library').click()
    await expect(page).toHaveURL(/[?&]tab=library(&|$)/)
    await expect(page.getByTestId('library-panels-tab')).toBeVisible()
    await page.getByTestId('library-panels-search').fill(run)
    const row = page.getByTestId('library-panels-row')
    await expect(row).toHaveCount(1, { timeout: 20_000 })
    await expect(row).toContainText(libName)
    await expect(row.getByTestId('library-panels-uses')).toHaveText('1')
    await row.getByTestId('library-panels-open').click()
    const usage = page.getByTestId('library-panels-usage')
    await expect(usage).toBeVisible({ timeout: 20_000 })
    await expect(usage.locator(`a[href$="/dashboards/${dashId}"]`)).toHaveCount(1)
    await row.getByTestId('library-panels-open').click()
    await expect(page.getByTestId('library-panels-usage')).toHaveCount(0)
  })

  test('an address with ?tab=library opens the tab at once, and a search with no match lists no row', async ({ page }) => {
    await page.goto(`/dashboards?cluster=${CLUSTER}&tab=library`)
    await expect(page.getByTestId('library-panels-tab')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboards-tab-library')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('dashboards-table')).toHaveCount(0)
    await page.getByTestId('library-panels-search').fill(`no-such-library-${run}`)
    await expect(page.getByTestId('library-panels-row')).toHaveCount(0, { timeout: 20_000 })
  })

  test('a person who may only read sees the tab while there is a library panel to read, and the panel is in it', async ({ browser }) => {
    const { context, page } = await openAs(browser, reader as Person)
    try {
      await page.goto(`/dashboards?cluster=${CLUSTER}`)
      await expect(page.getByTestId('dashboards-tab-library')).toBeVisible({ timeout: 20_000 })
      await page.getByTestId('dashboards-tab-library').click()
      await page.getByTestId('library-panels-search').fill(run)
      await expect(page.getByTestId('library-panels-row')).toHaveCount(1, { timeout: 20_000 })
      await expect(page.getByTestId('library-panels-row')).toContainText(run)
    } finally {
      await context.close()
    }
  })

  test('a person who may only read, with no library panel to read, has no tab, and ?tab=library falls back to the dashboards', async ({ browser }) => {
    const { context, page } = await openAs(browser, reader as Person)
    try {
      await page.route(LIST, (route) => route.fulfill({ json: { items: [], more: false } }))
      await page.goto(`/dashboards?cluster=${CLUSTER}&tab=library`)
      await expect(page.getByTestId('dashboards-table')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('dashboards-tab-library')).toHaveCount(0)
      await expect(page.getByTestId('dashboards-tabs')).toHaveCount(0)
      await expect(page.getByTestId('library-panels-tab')).toHaveCount(0)
    } finally {
      await context.close()
    }
  })

  test('a service that serves no library panels (404) leaves the tab out for a person who may only read', async ({ browser }) => {
    const { context, page } = await openAs(browser, reader as Person)
    try {
      await page.route(LIST, (route) => route.fulfill({ status: 404, json: { detail: 'not found' } }))
      await page.goto(`/dashboards?cluster=${CLUSTER}`)
      await expect(page.getByTestId('dashboards-table')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('dashboards-tab-library')).toHaveCount(0)
    } finally {
      await context.close()
    }
  })

  test('a person who may change dashboards keeps the tab even when the library is empty, and it says there is none', async ({ page }) => {
    await page.route(LIST, (route) => route.fulfill({ json: { items: [], more: false } }))
    await page.goto(`/dashboards?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboards-tab-library')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('dashboards-tab-library').click()
    await expect(page.getByTestId('library-panels-tab')).toBeVisible()
    await expect(page.getByTestId('library-panels-row')).toHaveCount(0)
  })

  test('a library panel in use is not deleted: the service answers 409 and the panel stays listed', async ({ request }) => {
    const res = await request.delete(`/api/v1/dashboards/library-panels/${libId}`, { headers: bearer(admin), failOnStatusCode: false })
    expect(res.status()).toBe(409)
    const still = await request.get(`/api/v1/dashboards/library-panels/${libId}`, { headers: bearer(admin) })
    expect(still.status()).toBe(200)
  })
})
