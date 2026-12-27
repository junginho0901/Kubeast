import { test, expect } from '@playwright/test'

// With the dashboards module on, the line under "Dashboards" in the sidebar is code of its own. While that code is on
// the way the sidebar and the page stay on the screen.

test('the sidebar stays while the starred list is fetched', async ({ page }) => {
  const features = await (await page.request.get('/api/v1/cluster/features?cluster=default')).json()
  test.skip(!features.modules?.enabled?.includes('dashboards'), 'the dashboards module is off')

  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  let asked = 0
  await page.route(/\/StarredNav[-.][^/]*(js|tsx)(\?.*)?$/, async (route) => {
    asked++
    await held
    await route.continue()
  })

  await page.goto('/cluster/namespaces?cluster=default', { waitUntil: 'commit' })
  await expect.poll(() => asked).toBeGreaterThan(0)
  await expect(page.getByTestId('sidebar-nav')).toBeVisible()
  await expect(page.locator('main')).toBeVisible()
  release()
  await expect(page.getByTestId('sidebar-nav')).toBeVisible()
})
