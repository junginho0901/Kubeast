import { test, expect } from '@playwright/test'
import { expectQuery, setQuery } from './helpers/queryBox'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// Explore's saved views (/explore): the list is read only when pressed, a save is one write, and a saved view opens
// back to its query. Runs when the dashboards module is on for the cluster, else skips with the reason.

test.describe('explore saved views', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('nothing is read before the list is opened; a saved view is listed, opens its query and is removed', async ({ page }) => {
    const reads: string[] = []
    const writes: string[] = []
    page.on('request', (r) => {
      if (!/\/dashboards\/saved-views/.test(r.url())) return
      if (r.method() === 'GET') reads.push(r.url())
      else writes.push(r.method())
    })
    const title = `e2e view ${Date.now()}`
    await page.goto(`/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus', from: 'now-6h', to: 'now' })}`)
    await expect(page.getByTestId('explore-query')).toBeVisible({ timeout: 20_000 })
    expect(reads).toEqual([])
    await setQuery(page, 'up')
    await page.getByTestId('explore-save-view').click()
    await page.getByTestId('explore-view-title').fill(title)
    await page.getByTestId('explore-view-save').click()
    await expect(page.getByTestId('explore-view-saved')).toBeVisible()
    expect(writes).toEqual(['POST'])
    await page.getByTestId('explore-saved-views-toggle').click()
    const row = page.getByTestId('explore-saved-row').filter({ hasText: title })
    await expect(row).toHaveCount(1)
    // the open list lies over the query box: close it to clear the box, open it again to pick the view
    await page.getByTestId('explore-saved-views-toggle').click()
    await setQuery(page, '')
    await page.getByTestId('explore-saved-views-toggle').click()
    await row.getByRole('button').first().click()
    await expectQuery(page, 'up')
    await page.getByTestId('explore-saved-views-toggle').click()
    await page.getByTestId('explore-saved-row').filter({ hasText: title }).getByTestId('explore-saved-remove').click()
    await page.getByTestId('explore-saved-remove-confirm').click()
    await expect(page.getByTestId('explore-saved-row').filter({ hasText: title })).toHaveCount(0)
    expect(writes).toEqual(['POST', 'DELETE'])
  })
})
