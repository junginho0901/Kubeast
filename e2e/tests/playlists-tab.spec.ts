import { test, expect } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, docOf, login, moduleOff, stamp } from './dashboards-crud-support'

// The Playlists tab of the Dashboards screen (/dashboards?tab=playlists): a person who may write dashboards makes a
// playlist from a dashboard of the cluster, finds it in the list with its dashboards counted, and deletes it. A playlist
// is made through the window and removed through its Delete button (with the confirmation); the dashboard it names is made
// through the API and deleted at the end.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER and the service serves playlists; it skips with the
// reason otherwise.

test.describe('playlists tab', () => {
  let admin = ''
  let skip = ''
  const made = new Made()
  const run = `e2edash${stamp()}`
  const dashTitle = `E2E playlist dashboard ${run}`
  const listName = `E2E playlist ${run}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const probe = await request.get('/api/v1/dashboards/playlists', { headers: bearer(admin) })
    if (probe.status() === 404) {
      skip = 'the dashboards-service of this build serves no playlists (404)'
      return
    }
    await made.dashboard(request, admin, docOf(`e2e-pl-${run}`, dashTitle), 'shared')
  })

  test.afterAll(async ({ request }) => {
    if (admin) {
      const left = await request.get(`/api/v1/dashboards/playlists?${new URLSearchParams({ q: run })}`, { headers: bearer(admin), failOnStatusCode: false })
      if (left.ok()) for (const p of ((await left.json()).items ?? []) as Array<{ id: string }>) await request.delete(`/api/v1/dashboards/playlists/${p.id}`, { headers: bearer(admin), failOnStatusCode: false })
    }
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('make a playlist from a dashboard, find it in the tab, and delete it', async ({ page }) => {
    await page.goto(`/dashboards?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboards-tab-playlists')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('dashboards-tab-playlists').click()
    await expect(page).toHaveURL(/[?&]tab=playlists(&|$)/)
    await expect(page.getByTestId('playlists-tab')).toBeVisible()

    await page.getByTestId('playlists-new').click()
    const editor = page
    await editor.getByTestId('playlist-name').fill(listName)
    await editor.getByTestId('playlist-interval').fill('45')
    await editor.getByTestId('playlist-search').fill(run)
    await editor.getByTestId('playlist-add').first().click()
    await expect(editor.getByTestId('playlist-items')).toContainText(dashTitle)
    await editor.getByTestId('playlist-save').click()
    await expect(page.getByTestId('playlist-save')).toHaveCount(0, { timeout: 20_000 })

    await page.getByTestId('playlists-search').fill(run)
    const row = page.getByTestId('playlists-row')
    await expect(row).toHaveCount(1, { timeout: 20_000 })
    await expect(row).toContainText(listName)
    await row.getByTestId('playlists-open').click()
    await expect(page.getByTestId('playlists-detail')).toContainText(dashTitle)

    await row.getByTestId('playlists-delete').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByTestId('playlists-row')).toHaveCount(0, { timeout: 20_000 })
  })
})
