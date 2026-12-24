import { test, expect } from '@playwright/test'
import { login, moduleOff } from './dashboards-ui-support'

// The Service map's node graph: a search box (from 8 boxes), numbers on the lines (off until asked) that never sit on a
// box or on each other. The call read is answered here, so the run needs no traffic in the cluster.

const end = (name: string) => ({ id: `n/Deployment/${name}`, namespace: 'n', kind: 'Deployment', name })
const names = ['web', 'api', 'db', 'cache', 'auth', 'mail', 'queue', 'search', 'billing', 'report']
const edges = names.slice(1).map((to, i) => ({ from: end(names[i]), to: end(to), sources: ['traces'], requests: 100 - i, errors: i === 2 ? 5 : 0, error_ratio: i === 2 ? 0.05 : 0, p90_ms: 40 + i }))

test.describe('the Service map node graph search and line numbers', () => {
  let skip = ''
  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })
  test.beforeEach(async ({ page }) => {
    test.skip(!!skip, skip)
    await page.route('**/resource-graph*', (route) => route.fulfill({ json: { calls: { available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length } } }))
  })

  test('finds a box by a word of its name, goes to the next on Enter and clears on Esc', async ({ page }) => {
    await page.goto('/service-map?namespace=n')
    await expect(page.getByTestId('nodegraph-node')).toHaveCount(names.length)
    const find = page.getByTestId('nodegraph-find')
    await find.fill('a')
    const status = page.getByTestId('nodegraph-find-status')
    // before Enter no place is said, only how many match; Enter goes to the first and then says its place
    await expect(status).toContainText('matching boxes')
    await expect(status).not.toContainText(/\d+ of \d+/)
    await find.press('Enter')
    await expect(status).toContainText(/1 of \d+/)
    await expect(page.locator('[data-testid="nodegraph-node"][data-found="true"]').first()).toBeVisible()
    await find.press('Escape')
    await expect(find).toHaveValue('')
    await expect(page.locator('[data-found="true"]')).toHaveCount(0)
  })

  test('shows numbers on the lines only when asked, none over a box', async ({ page }) => {
    await page.goto('/service-map?namespace=n')
    await expect(page.getByTestId('nodegraph-number')).toHaveCount(0)
    await page.getByTestId('nodegraph-numbers-toggle').click()
    const labels = page.getByTestId('nodegraph-number')
    expect(await labels.count()).toBeGreaterThan(0)
    const boxes = await page.getByTestId('nodegraph-node').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom })))
    const marks = await labels.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom })))
    for (const m of marks) for (const b of boxes) expect(m.l < b.r && b.l < m.r && m.t < b.b && b.t < m.b).toBe(false)
  })
})
