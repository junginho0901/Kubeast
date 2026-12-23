import { test, expect } from '@playwright/test'
import { expectQuery, runWithEnter, setQuery } from './helpers/queryBox'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// Explore's query tools (/explore): the builder and the history under the query box open only when pressed and read
// nothing before that; the history is kept in this browser, per cluster and store, and never goes to the server.
// Runs when the dashboards module is on for the cluster, else skips with the reason (as dashboards-explore.spec.ts).

test.describe('explore query tools', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const explore = (store: string) => `/explore?${new URLSearchParams({ cluster: CLUSTER, store, from: 'now-1h', to: 'now' })}`

  test('nothing is read until the builder is opened, and a run is kept in the history and starred', async ({ page }) => {
    const reads: string[] = []
    page.on('request', (r) => { if (/\/obs\/(logsearch\/labels|traces\/tags)|\/traces\/tags/.test(r.url())) reads.push(r.url()) })
    await page.goto(explore('prometheus'))
    await expect(page.getByTestId('explore-query')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-builder-toggle')).toHaveCount(0)
    await setQuery(page, 'up')
    await runWithEnter(page)
    await page.getByTestId('explore-history-toggle').click()
    await expect(page.getByTestId('explore-history-row')).toHaveCount(1)
    await page.getByTestId('explore-history-row').getByRole('button').first().click()
    await page.reload()
    await page.getByTestId('explore-history-toggle').click()
    await expect(page.getByTestId('explore-history-row').first()).toContainText('up')
    expect(reads).toEqual([])
    const stored = await page.evaluate(() => window.localStorage.getItem(`kubeast.explore.history.v1:${window.localStorage.getItem('kubeast:person')}`))
    expect(stored).toContain('"starred":true')
  })

  test('the log builder writes the selector into the preview as it is filled, keeps it in Code, and runs nothing', async ({ page }) => {
    await page.goto(explore('loki'))
    const toggle = page.getByTestId('explore-builder-toggle')
    // isVisible ignores a timeout: wait for the toggle, so a page still loading is not read as "no log store"
    test.skip(!(await toggle.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false)),'the cluster has no log store for this person')
    await toggle.click()
    await expect(page.getByTestId('explore-builder-matcher')).toHaveCount(1)
    await expect(page.getByTestId('explore-builder-apply')).toHaveCount(0)
    await page.getByLabel('Label', { exact: true }).fill('namespace')
    await page.getByLabel('Value', { exact: true }).fill('default')
    await expect(page.getByTestId('explore-builder-preview')).toContainText('{namespace="default"}')
    await page.getByTestId('explore-mode-code').click()
    await expectQuery(page, '{namespace="default"}')
    await expect(page.getByTestId('explore-ran')).toHaveCount(0)
  })
})
