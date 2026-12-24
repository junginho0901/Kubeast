import { test, expect } from '@playwright/test'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// Explore's "Data source" list: drawn where the cluster registers more than one metrics store, not drawn with one. The
// cluster's answer is the real one with its metrics store list set (a route on /cluster/features), so the check reads
// what the screen draws for each list without registering stores on the cluster.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else "default"; it skips
// with the reason otherwise.

const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const PROM_STATUS = /\/api\/v1\/cluster\/prometheus\/status(\?|$)/

const store = (name: string, isDefault = false) => ({ name, kind: 'prometheus', default: isDefault, shared: false, nodeGraph: false })

test.describe('explore data source', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const withStores = async (page: import('@playwright/test').Page, stores: ReturnType<typeof store>[]) => {
    await page.route('**/api/v1/cluster/features**', async (route) => {
      const res = await route.fetch()
      const body = await res.json()
      body.prometheus = { ...(body.prometheus ?? { enabled: true }), stores }
      await route.fulfill({ response: res, json: body })
    })
    // the list is drawn once the metrics state is on: stand it in, so a cluster with no Prometheus runs the same check
    await page.route(PROM_STATUS, (route) => route.fulfill({ json: { available: true, source: 'proxy' } }))
  }

  test('two stores draw the list, with the default one shown as the choice', async ({ page }) => {
    await withStores(page, [store('default', true), store('long-term')])
    await page.goto(`/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus' })}`)
    await expect(page.getByTestId('explore-query')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-source')).toContainText('default', { timeout: 20_000 })
  })

  test('one store leaves no list', async ({ page }) => {
    await withStores(page, [store('default', true)])
    const answered = page.waitForResponse(FEATURES, { timeout: 20_000 })
    await page.goto(`/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus' })}`)
    await answered
    await expect(page.getByTestId('explore-query')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-source')).toHaveCount(0)
  })

  test('an address naming a store the cluster does not list runs nothing and says so', async ({ page }) => {
    await withStores(page, [store('default', true), store('long-term')])
    await page.goto(`/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus', expr: 'up', source: 'nope' })}`)
    await expect(page.getByTestId('explore-notice')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-ran')).toHaveCount(0)
  })
})
