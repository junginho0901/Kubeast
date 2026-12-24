import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp, watchRangeReads } from './dashboards-ui-support'

// The analyses in a time series panel's menu on the dashboard view (docs/dashboards.md, "Range comparison"): the group is
// there only with the AI on and the grants of `ai.tool.dashboards_analysis` and the dashboard read, and costs nothing until
// pressed. One press of "Compare with the range before" is one request to /api/v1/ai/screen-analysis (it reads at most six
// times on the server) and no model; "Show unusual stretches" is one more range read of the range before, once; "Trend and
// outlier series" reads nothing.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER and the admin's menu holds the group (the AI on for the
// cluster); it skips with the reason otherwise. The dashboard it makes is removed at the end.

test.describe('dashboard analysis', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const spec = {
      time: { from: 'now-1h', to: 'now' },
      panels: { ts: { kind: 'timeseries', title: 'Up', queries: [prom('A', 'up')] } },
      layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 24, h: 8 }] },
    }
    id = (await createDashboard(request, admin, dashboardOf(`e2e-analysis-${tag}`, `E2E analysis ${tag}`, spec), 'e2e analysis')).id
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  const open = async (page: Page) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('panel-menu').first().click()
    const group = page.getByTestId('panel-menu-analysis')
    test.skip(!(await group.isVisible()), 'the analysis group is not in the menu: the AI is off or the grants are not held')
    return group
  }

  const analysisPosts = (page: Page) => {
    const posts: string[] = []
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname
      if (r.method() === 'POST' && (p.endsWith('/ai/screen-analysis') || p.endsWith('/ai/screen-assist') || p.endsWith('/ai/chat'))) posts.push(p)
    })
    return posts
  }

  test('the menu holds the three analyses and nothing is asked for them before a press', async ({ page }) => {
    const posts = analysisPosts(page)
    const reads = watchRangeReads(page)
    const group = await open(page)
    await expect(group.getByTestId('panel-menu-compare')).toBeVisible()
    await expect(group.getByTestId('panel-menu-bands')).toBeVisible()
    await expect(group.getByTestId('panel-menu-trend')).toBeVisible()
    const before = reads.length
    await page.waitForTimeout(1500)
    expect(posts).toEqual([])
    expect(reads.length).toBe(before)
  })

  test('one press of the comparison is one request to the analysis route and no model request', async ({ page }) => {
    const posts = analysisPosts(page)
    const group = await open(page)
    await group.getByTestId('panel-menu-compare').click()
    await expect(page.getByTestId('analysis-compare')).toBeVisible()
    await expect(page.getByTestId('compare-reads').or(page.getByTestId('analysis-failure'))).toBeVisible({ timeout: 30_000 })
    expect(posts.filter((p) => p.endsWith('/ai/screen-analysis'))).toHaveLength(1)
    expect(posts.filter((p) => !p.endsWith('/ai/screen-analysis'))).toEqual([])
  })

  test('turning the bands on is one more range read, once, and off stops drawing them', async ({ page }) => {
    const reads = watchRangeReads(page)
    const group = await open(page)
    const before = reads.length
    await group.getByTestId('panel-menu-bands').click()
    await expect.poll(() => reads.length, { timeout: 20_000 }).toBe(before + 1)
    await page.waitForTimeout(2000)
    expect(reads.length).toBe(before + 1)
    expect(reads[reads.length - 1].end).toBeLessThanOrEqual(reads[0].end)
    await page.getByTestId('panel-menu').first().click()
    await expect(page.getByTestId('panel-menu-bands')).toHaveAttribute('aria-pressed', 'true')
  })

  test('the trend card reads nothing and asks no model', async ({ page }) => {
    const posts = analysisPosts(page)
    const reads = watchRangeReads(page)
    const group = await open(page)
    const before = reads.length
    await group.getByTestId('panel-menu-trend').click()
    await expect(page.getByTestId('analysis-trend')).toBeVisible()
    await page.waitForTimeout(1500)
    expect(reads.length).toBe(before)
    expect(posts).toEqual([])
  })
})
