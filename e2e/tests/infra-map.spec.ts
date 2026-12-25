import { test, expect, type Page } from '@playwright/test'

// Infra Map: what a browser without a fast 3D is told, what the list says of a problem and of a name with markup, the
// reads (on entry and Refresh only) and a map past its limit. The answers are stood in, so no cluster object is made.

const POD_MAP = {
  nodes: ['n1'], namespaces: ['e2e-map'], owners: [], labels: [{ app: 'web' }], reasons: ['Running', 'CrashLoopBackOff'],
  pods: [['web-ok', 0, 0, -1, 0, 0, 0, 0], ['<img src=x onerror=alert(1)>', 0, 0, -1, 0, 2, 1, 7]],
  read_namespaces: null, total: 2, limit: 3000, over: false, revision: 'e2e', source: 'index',
}
const SERVICE = { name: 'web', namespace: 'e2e-map', type: 'ClusterIP', ports: [], selector: { app: 'web' }, created_at: '2026-01-01T00:00:00Z' }
const READS = /\/api\/v1\/(pods\/map|cluster\/(nodes|services\/all|ingresses\/all|httproutes\/all))(\?|$)/

async function standIn(page: Page, pods: object = POD_MAP) {
  await page.addInitScript(() => { try { localStorage.setItem('i18nextLng', 'en') } catch { /* private mode */ } })
  await page.route('**/api/v1/pods/map**', (route) => route.fulfill({ json: pods }))
  await page.route(/\/api\/v1\/cluster\/nodes(\?|$)/, (route) => route.fulfill({ json: [{ name: 'n1', status: 'Ready', labels: {} }] }))
  await page.route('**/api/v1/cluster/services/all**', (route) => route.fulfill({ json: [SERVICE] }))
  await page.route('**/api/v1/cluster/ingresses/all**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/cluster/httproutes/all**', (route) => route.fulfill({ json: [] }))
}

// The browser refuses a context that would be slow; `never` refuses every one.
const slowGraphics = (page: Page, never: boolean) =>
  page.addInitScript((all) => {
    const real = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attributes?: WebGLContextAttributes) {
      if (type.startsWith('webgl') && (all || attributes?.failIfMajorPerformanceCaveat)) return null
      return real.call(this, type, attributes)
    } as typeof real
  }, never)

test.describe('Infra Map', () => {
  test('asks before drawing without a graphics chip, and draws when asked', async ({ page }) => {
    await standIn(page)
    await slowGraphics(page, false)
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByText('would draw 3D without a graphics chip')).toBeVisible()
    await expect(page.getByTestId('infra-map-canvas')).toHaveCount(0)
    await page.getByRole('button', { name: 'Open 3D anyway' }).click()
    await expect(page.getByTestId('infra-map-canvas')).toBeVisible()
  })

  test('has the list without any 3D, a problem in it opening its card, and markup in a name shown as text', async ({ page }) => {
    let dialogs = 0
    page.on('dialog', async (d) => { dialogs++; await d.dismiss() })
    await standIn(page)
    await slowGraphics(page, true)
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByText('This browser cannot draw 3D')).toBeVisible()
    const problems = page.getByTestId('infra-map-problems')
    await problems.getByRole('button', { name: /<img src=x onerror=alert\(1\)>/ }).click()
    await expect(page.getByTestId('infra-map-selected')).toContainText('CrashLoopBackOff')
    await expect(page.getByTestId('infra-map-selected')).toContainText('7 restarts')
    await expect(page).toHaveURL(/[?&]selected=Pod/)
    expect(dialogs).toBe(0)
  })

  test('reads on entry and on Refresh only', async ({ page }) => {
    test.setTimeout(120_000)
    await standIn(page)
    let reads = 0
    page.on('request', (r) => { if (READS.test(r.url())) reads++ })
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByTestId('infra-map-namespaces')).toBeVisible()
    await expect.poll(() => reads).toBeGreaterThanOrEqual(5)
    const entry = reads
    await page.waitForTimeout(60_000)
    expect(reads).toBe(entry)
    await page.getByTestId('infra-map-refresh').click()
    await expect.poll(() => reads).toBe(entry + 5)
  })

  test('says what is over the limit and reads nothing more', async ({ page }) => {
    await standIn(page, { ...POD_MAP, pods: [], total: 3001, over: true })
    let others = 0
    page.on('request', (r) => { if (READS.test(r.url()) && !r.url().includes('/pods/map')) others++ })
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByTestId('infra-map-over')).toContainText('Pods: 3001 (the map draws up to 3000)')
    expect(others).toBe(0)
  })
})
