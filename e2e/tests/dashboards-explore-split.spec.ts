import { test, expect } from '@playwright/test'
import { CLUSTER, login, moduleOff, watchRangeReads } from './dashboards-ui-support'

// Explore split in two panes: the second pane reads the first pane's range while linked and its own once unlinked,
// two panes read two queries, a link opens both, and "Dashboards using this metric" asks only when it is pressed.
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER (else it skips with the reason); the drawn result
// needs the cluster's Prometheus. E2E_EXPLORE_EXPR is the PromQL it runs (default "up").

const EXPR = process.env.E2E_EXPLORE_EXPR || 'up'

test.describe('explore split', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    const admin = await login(request)
    skip = await moduleOff(request, admin)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const explore = (extra: Record<string, string> = {}) =>
    `/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus', kind: 'timeseries', from: 'now-1h', to: 'now', expr: EXPR, ...extra })}`

  test('a link with the second pane opens both and reads one query in each, over the same range while linked', async ({ page }) => {
    const reads = watchRangeReads(page)
    await page.goto(explore({ split: '1', split_store: 'prometheus', split_expr: `${EXPR} + 0` }))
    await expect(page.getByTestId('explore-split-pane')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => reads.filter((r) => r.query === EXPR || r.query === `${EXPR} + 0`).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
    const a = reads.find((r) => r.query === EXPR)!
    const b = reads.find((r) => r.query === `${EXPR} + 0`)!
    expect(Math.abs(b.end - a.end)).toBeLessThanOrEqual(Math.max(5, a.step))
    expect(Math.abs(b.start - a.start)).toBeLessThanOrEqual(Math.max(5, a.step))
  })

  test('Split opens an empty second pane that reads nothing until a query runs, and Close removes it from the address', async ({ page }) => {
    const reads = watchRangeReads(page)
    await page.goto(explore())
    await expect(page.getByTestId('explore-ran')).toBeVisible({ timeout: 20_000 })
    // the first pane's own read goes out after the line that says what ran
    await expect.poll(() => reads.length, { timeout: 20_000 }).toBeGreaterThan(0)
    const before = reads.length
    await page.getByTestId('explore-split-open').click()
    await expect(page.getByTestId('explore-split-not-run')).toBeVisible()
    await page.waitForTimeout(1500) // a read of the second pane would go out after its text shows
    expect(reads.length).toBe(before)
    expect(page.url()).toContain('split=1')
    await page.getByTestId('explore-split-close').click()
    await expect(page.getByTestId('explore-split-pane')).toHaveCount(0)
    expect(page.url()).not.toContain('split')
  })

  test('unlinking keeps the second pane on its own range', async ({ page }) => {
    await page.goto(explore({ split: '1', split_store: 'prometheus', split_expr: EXPR }))
    await expect(page.getByTestId('explore-split-link')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('explore-split-link').click()
    await expect(page.getByTestId('explore-split-link')).toHaveAttribute('aria-pressed', 'false')
    expect(page.url()).toContain('split_unlinked=1')
    expect(page.url()).toContain('split_from=')
  })

  test('the dashboards using a metric are asked once, when the button is pressed', async ({ page }) => {
    const asked: string[] = []
    page.on('request', (r) => { if (r.url().includes('/dashboards/panels')) asked.push(r.url()) })
    await page.goto(explore())
    await expect(page.getByTestId('explore-ran')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-used-in-ask')).toBeVisible()
    expect(asked.length).toBe(0)
    await page.getByTestId('explore-used-in-ask').click()
    await expect(page.getByTestId('explore-used-in-list').or(page.getByTestId('explore-used-in-none'))).toBeVisible({ timeout: 20_000 })
    expect(asked.length).toBe(1)
  })
})
