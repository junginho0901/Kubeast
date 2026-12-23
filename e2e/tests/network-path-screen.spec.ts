import { test, expect, type Page } from '@playwright/test'
import { askChat, captureFloating, navigate, patchFeatures, sawNotFound, watchNotFound } from './screen-stand-ins'

// To run: any install. Both the chart switch (/cluster/features, features.networkPath) and the server's answer
// (/cluster/networkpath) are stood in by the browser, so nothing here depends on the chart's values and no cluster object is
// made or left. Whether the server's own answer is right is k8s-service's network_path tests.

const PATH_API = (u: URL) => u.pathname === '/api/v1/cluster/networkpath'
const hop = (status: string, code?: string) => ({ kind: 'service', namespace: 'shop', name: 'web', status, code, params: code ? { from: 'deployment/ingress/controller' } : undefined })
const blocked = { start: 'service/shop/web', from: 'deployment/ingress/controller', notes: [], legs: [{ match: '*', result: 'broken', first_issue: 0, hops: [hop('blocked', 'netpol_denied')] }] }
const open = { start: 'service/shop/web', from: 'deployment/ingress/controller', notes: [], legs: [{ match: '*', result: 'reachable', first_issue: -1, hops: [hop('ok')] }] }

async function trace(page: Page) {
  await page.getByTestId('path-kind').click()
  await page.getByRole('option', { name: 'Service', exact: true }).click()
  await page.getByTestId('path-namespace').fill('shop')
  await page.getByTestId('path-name').fill('web')
  await page.getByTestId('path-from').fill('deployment/ingress/controller')
  await expect(page.getByTestId('path-trace')).toBeEnabled()
  await page.getByTestId('path-trace').click()
}

test.describe('Network Path, switch on', () => {
  test.beforeEach(async ({ page }) => { await patchFeatures(page, { networkPath: { enabled: true } }) })

  test('the same input traced again asks again and shows the new verdict', async ({ page }) => {
    const answers = [blocked, open]
    let asked = 0
    await page.route(PATH_API, (route) => route.fulfill({ json: answers[Math.min(asked++, answers.length - 1)] }))
    await page.goto('/cluster/network-path?cluster=self')
    await trace(page)
    await expect(page.getByTestId('path-leg')).toHaveAttribute('data-result', 'broken')
    await trace(page)
    await expect(page.getByTestId('path-leg')).toHaveAttribute('data-result', 'reachable')
    expect(asked, 'the second press reached the server').toBe(2)
  })

  test('back on the screen, a failed read shows no earlier result, and the chat is sent the failure', async ({ page }) => {
    let asked = 0
    await page.route(PATH_API, (route) => (asked++ === 0 ? route.fulfill({ json: blocked }) : route.fulfill({ status: 500, json: { detail: 'e2e stand-in: the check did not answer' } })))
    const sent = await captureFloating(page)
    await page.goto('/cluster/network-path?cluster=self')
    await trace(page)
    await expect(page.getByTestId('path-result')).toBeVisible()
    await navigate(page, '/timeline?cluster=self')
    await expect(page.getByTestId('network-path-page')).toHaveCount(0)
    await navigate(page, '/cluster/network-path?cluster=self')
    await trace(page)
    await expect(page.getByTestId('path-error')).toContainText('did not answer')
    await expect(page.getByTestId('path-result')).toHaveCount(0)
    // the chat's screen data comes up to 200 ms after the screen: ask again until it says the failure
    let ctx = await askChat(page, sent)
    for (let i = 0; i < 10 && !ctx.base?.summary?.includes('trace failed'); i++) { await page.waitForTimeout(300); ctx = await askChat(page, sent) }
    expect(ctx.base?.summary).toContain('trace failed')
    expect(JSON.stringify(ctx.base?.data)).not.toContain('netpol_denied')
  })
})

test.describe('Network Path, switch off or not yet answered', () => {
  test('off: the address is NotFound and the menu has no entry', async ({ page }) => {
    await patchFeatures(page, { networkPath: { enabled: false } })
    await page.goto('/cluster/network-path?cluster=self')
    await expect(page.getByTestId('not-found')).toBeVisible()
    await expect(page.getByTestId('network-path-page')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-nav').locator('a[href="/cluster/network-path"]')).toHaveCount(0)
  })

  test('on, the features answered late and the cluster changed: NotFound is never drawn', async ({ page }) => {
    await watchNotFound(page)
    await patchFeatures(page, { networkPath: { enabled: true } }, 3000)
    await page.goto('/cluster/network-path?cluster=self')
    await expect(page.getByTestId('network-path-page')).toBeVisible({ timeout: 15_000 })
    await navigate(page, '/cluster/network-path?cluster=default')
    // the new cluster's features are held back 3 s: the loading line is what shows meanwhile
    await expect(page.getByTestId('route-loading')).toBeVisible()
    await expect(page.getByTestId('network-path-page')).toBeVisible({ timeout: 15_000 })
    expect(await sawNotFound(page), 'NotFound was in the page at some moment').toBe(false)
  })
})
