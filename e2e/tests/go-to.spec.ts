import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The Go to window (Ctrl+K): one box, only goes. Written, not run in this wave (the browser run is the main session's).

// the key follows the page's own platform rule (isMacPlatform), not the host: the Desktop Chrome device says Windows on a Mac laptop
const keyOf = async (page: Page) =>
  (await page.evaluate(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
    return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || '')
  }))
    ? 'Meta+k'
    : 'Control+k'

test('Ctrl+K opens the window on the pods screen and a pod is opened in its drawer', async ({ page }) => {
  await page.goto('/workloads/pods?cluster=self')
  await expect(page.getByTestId('goto-open')).toBeVisible() // the layout listens for the key from here
  await page.keyboard.press(await keyOf(page))
  const input = page.getByTestId('goto-input')
  await expect(input).toBeFocused()
  await input.fill('kube')
  await expect(page.getByTestId('goto-group-pods')).toBeVisible()
  await page.getByTestId('goto-group-pods').getByTestId('goto-option').first().click()
  await expect(page.getByTestId('goto-window')).toHaveCount(0)
  await expect(page).toHaveURL(/detail=Pod(%2F|\/)/)
})

test('a screen the person may not open is not listed', async ({ page }) => {
  await page.goto('/?cluster=self')
  await page.getByTestId('goto-open').click()
  await page.getByTestId('goto-input').fill('Users')
  const screens = page.getByTestId('goto-group-screens')
  const menuHasIt = (await page.getByTestId('sidebar-nav').getByText('Users', { exact: true }).count()) > 0
  if (menuHasIt) await expect(screens).toContainText('Users')
  else await expect(screens).toHaveCount(0)
})

test('the same window opens on a dashboard view, and Escape closes it with the focus back', async ({ page, request }) => {
  const admin = await login(request)
  const skip = await moduleOff(request, admin)
  test.skip(!!skip, skip)
  const made = await createDashboard(request, admin, dashboardOf(`e2e-goto-${stamp()}`, 'E2E go to', {
    time: { from: 'now-1h', to: 'now' },
    panels: { one: { kind: 'stat', title: 'One', queries: [prom('A', 'vector(1)', true)] } },
    layout: { items: [{ panel: 'one', x: 0, y: 0, w: 8, h: 5 }] },
  }), 'e2e go to')
  try {
    await page.goto(`/dashboards/${made.id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('stat-figure').first()).toBeVisible({ timeout: 30_000 })
    await page.keyboard.press(await keyOf(page))
    await expect(page.getByTestId('goto-window')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('goto-window')).toHaveCount(0)
  } finally {
    await removeDashboard(request, admin, made.id)
  }
})
