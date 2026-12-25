import { test, expect, type Page } from '@playwright/test'
import { runKind } from './kind-names'

// The Alerts screen's read-only Routing tab (features.alertStore on in the dev values: the second cluster's Alertmanager,
// deploy/kind/alertmanager.yaml, whose default route goes to the receiver "kubeast" (one webhook) and whose
// kubeast_e2e="store" route to "none" (no integration)). It shows the route tree, the receivers and a "Test labels"
// form; nothing is changed from it, and no receiver setting (the webhook's address) reaches the page or the API answer.
// The kind kit has the store on, so a tab that does not come is a failure, not a skip.

const XRW = { 'X-Requested-With': 'XMLHttpRequest' }
const WEBHOOK_HOST = `${runKind('kubeast')}-control-plane`
const WEBHOOK_PORT = ':30080'
// Alertmanager gives its configuration with a secret as <secret> and the fields of a receiver's settings: none of them is ours to send
const SETTINGS = ['<secret>', 'url_file', 'send_resolved']

async function openRouting(page: Page) {
  await page.goto('/alerts?cluster=default')
  const tab = page.getByTestId('alert-tab-routing')
  await expect(tab, 'the Routing tab (the alert store is on for this cluster in the kind values)').toBeVisible({ timeout: 20_000 })
  await tab.click()
  await expect(page.getByTestId('routing-tree')).toBeVisible({ timeout: 15_000 })
}

test.describe('Alerts → Routing', () => {
  test('shows the route tree and the receivers, and the webhook address of a receiver is nowhere on the page or in the API answer', async ({ page }) => {
    await openRouting(page)
    await expect(page.getByTestId('routing-route').first().locator('td').nth(1)).toHaveText('kubeast')
    const receivers = page.getByTestId('routing-receiver')
    await expect(receivers).toHaveCount(2)
    // sorted by name: kubeast (one webhook), then none (no integration, shown as "-")
    await expect(receivers.nth(0).locator('td').nth(0)).toHaveText('kubeast')
    await expect(receivers.nth(0).locator('td').nth(1)).toHaveText('webhook')
    await expect(receivers.nth(1).locator('td').nth(0)).toHaveText('none')
    await expect(receivers.nth(1).locator('td').nth(1)).toHaveText('-')
    const text = await page.getByTestId('routing-tab').innerText()
    expect(text).not.toContain(WEBHOOK_HOST)
    expect(text).not.toContain(WEBHOOK_PORT)
    // a receiver's settings are never sent: not the masked url Alertmanager gives, nor its other fields
    for (const setting of SETTINGS) expect(text).not.toContain(setting)
    // the none route sets no group_by under a root that groups: inherited, or all in one group
    await expect(page.getByTestId('routing-group-unknown')).toHaveCount(1)
    await expect(page.getByTestId('routing-group-unknown')).toHaveText('(inherited, or all in one group)')
    // the answer the page read: the configuration holds the address, the answer must not
    const answer = await page.request.get('/api/v1/alertstore/routing?cluster=default', { headers: XRW })
    expect(answer.status()).toBe(200)
    const body = await answer.text()
    expect(body).toContain('"kubeast"')
    expect(body).not.toContain(WEBHOOK_HOST)
    expect(body).not.toContain(WEBHOOK_PORT)
    expect(body).not.toContain('credentials_file')
    for (const setting of SETTINGS) expect(body).not.toContain(setting)
  })

  test('Test labels says where an alert goes: the store route to "none", and an unlabelled one to the default receiver', async ({ page }) => {
    await openRouting(page)
    const taken = page.getByTestId('routing-explain-match')
    await page.getByTestId('routing-test-alertname').fill('RoutingTabProbe')
    await page.getByTestId('routing-test-labels').fill('kubeast_e2e=store')
    await page.getByTestId('routing-test-run').click()
    await expect(taken.last().locator('td').nth(1)).toHaveText('none', { timeout: 15_000 })
    // the none route sets no group_by under a root that groups: the test says the grouping is not certain, as the tree does
    await expect(taken.last().getByTestId('routing-group-unknown')).toHaveCount(1)
    await page.getByTestId('routing-test-labels').fill('namespace=probe')
    await page.getByTestId('routing-test-run').click()
    await expect(taken).toHaveCount(1, { timeout: 15_000 })
    await expect(taken.first().locator('td').nth(1)).toHaveText('kubeast')
    await expect(taken.first().getByTestId('routing-group-unknown')).toHaveCount(0)
    await page.getByTestId('routing-test-labels').fill('not a pair')
    await page.getByTestId('routing-test-run').click()
    await expect(page.getByTestId('routing-test-input-error')).toBeVisible()
  })

  test('at 390 px the tables keep their width and scroll in their own box, not the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openRouting(page)
    const tree = page.getByTestId('routing-tree')
    expect((await tree.boundingBox())!.width).toBeGreaterThanOrEqual(768)
    expect(await tree.evaluate((t) => t.parentElement!.scrollWidth > t.parentElement!.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    // the box that scrolls sideways takes the keyboard's focus, by name
    const box = page.getByRole('region', { name: 'Route tree' })
    await box.focus()
    await expect(box).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => box.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0)
  })
})
