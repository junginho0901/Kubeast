import { test, expect } from '@playwright/test'
import { axeClean, commonChecks, edgedWords, noSideScroll, onTop } from './a11y-common'
import { CLUSTER, bearer, login, moduleOff } from './dashboards-ui-support'
import { skipUnlessKit } from './kit-flag'
import { settled } from './contrast'

// Keyboard, screen-reader and narrow-window checks outside the dashboards (steps 1, 3, 11, 16 and 18 of the 0.9.0 keyboard review).

const STORE_CLUSTER = 'default'
let admin = ''
let features: any = {}

test.beforeAll(async ({ request }) => {
  admin = await login(request)
  const res = await request.get(`/api/v1/cluster/features?cluster=${STORE_CLUSTER}`, { headers: bearer(admin) })
  expect(res.ok(), `features: ${res.status()}`).toBeTruthy()
  features = await res.json()
})

test('step 1: profiles split by a label and compared, then the flame by keyboard', async ({ page }, info) => {
  test.setTimeout(180_000)
  skipUnlessKit('E2E_PROFILES', features.profileStore?.enabled && features.profileStore.clusters?.includes(STORE_CLUSTER) ? '' : 'features.profileStore is off')
  await page.goto(`/profiles?cluster=${STORE_CLUSTER}`)
  await page.getByTestId('profiles-split-by').click()
  await page.getByRole('option', { name: 'service_name', exact: true }).click()
  await page.getByTestId('profiles-split-run').click()
  const picks = page.getByTestId('profiles-split-pick')
  await expect.poll(() => picks.count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(2)
  await picks.nth(0).press('Space')
  await picks.nth(1).press('Space')
  await page.getByTestId('profiles-split-compare').press('Enter')
  const rects = page.getByTestId('profile-flame-rect')
  await expect(rects.first()).toBeVisible({ timeout: 60_000 })
  const flame = page.getByTestId('profile-flame-svg').first()
  await expect(flame.locator('[tabindex="0"]')).toHaveCount(1)
  await axeClean(page, 'the flame drawing', '[data-testid="profile-flame-svg"]')
  await edgedWords(page, '[data-testid="profile-flame-svg"] text', 'profiles compare')
  await info.attach('profiles-compare', { body: await page.screenshot(), contentType: 'image/png' })
  const piece = flame.locator('[tabindex="0"]')
  await piece.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('profile-flame-menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('profile-flame-menu')).toHaveCount(0)
  await expect(piece).toBeFocused()
})

test('step 3: the cost screen changes its grouping by keyboard and scrolls only the table', async ({ page }, info) => {
  test.setTimeout(180_000)
  test.skip(!features.cost?.enabled, 'no OpenCost on the cluster')
  await page.goto(`/cost?cluster=${STORE_CLUSTER}`)
  const rows = page.getByTestId('cost-row')
  await expect(rows.first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('cost-search')).toHaveAccessibleName(/\S/)
  await page.getByTestId('cost-aggregate-controller').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('cost-aggregate-controller')).toHaveAttribute('aria-pressed', 'true')
  await commonChecks(page, info, 'cost', async () => { await expect(rows.first()).toBeVisible({ timeout: 60_000 }) })
})

test('step 11: the query box keeps the marked suggestion in view', async ({ page, request }) => {
  const off = await moduleOff(request, admin)
  test.skip(!!off, off)
  await page.goto(`/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus', expr: 'up', split: '1', split_store: 'prometheus', split_expr: 'up' })}`)
  const box = page.getByTestId('explore-split-pane').locator('textarea')
  await expect(box).toBeVisible({ timeout: 30_000 })
  await box.fill('')
  await box.press('Control+Space')
  const options = page.getByTestId('explore-suggestion')
  await expect.poll(() => options.count(), { timeout: 30_000 }).toBeGreaterThan(15)
  for (let i = 0; i < 15; i++) await box.press('ArrowDown')
  const active = (await box.getAttribute('aria-activedescendant'))!
  const shown = await page.locator(`[id="${active}"]`).evaluate((el) => {
    const r = el.getBoundingClientRect()
    const list = el.closest('[role="listbox"]')!.getBoundingClientRect()
    return r.top >= list.top - 1 && r.bottom <= list.bottom + 1
  })
  expect(shown, 'the marked suggestion is outside the list').toBe(true)
})

test('step 16: a bulk delete window keeps the focus and says the result; nothing is deleted', async ({ page }) => {
  // every delete the page sends is answered here and none reaches the cluster
  let sent = 0
  await page.route('**/api/**', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    sent++
    return route.fulfill({ json: {} })
  })
  await page.goto('/workloads/pods?cluster=self')
  const checks = page.getByTestId('bulk-check')
  await expect.poll(() => checks.count(), { timeout: 30_000 }).toBeGreaterThan(1)
  await checks.nth(0).check()
  await checks.nth(1).check()
  await page.getByTestId('bulk-delete').press('Enter')
  const dialog = page.getByTestId('bulk-dialog')
  await expect(dialog).toBeVisible()
  const count = await dialog.getByTestId('bulk-list').locator('li').count()
  await dialog.getByTestId('bulk-type-count').fill(String(count))
  await dialog.getByTestId('bulk-confirm').press('Enter')
  await expect(dialog.getByTestId('bulk-said')).not.toHaveText('', { timeout: 30_000 })
  await expect(dialog).toContainText(`${count} of ${count} done`, { timeout: 30_000 })
  expect(sent).toBe(count)
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), 'the focus left the window').toBe(true)
})

test('step 18: the column menu, the YAML preview, Go to and the console lists pass the common checks', async ({ page }, info) => {
  test.setTimeout(420_000)
  const rows = page.locator('tbody tr')
  await page.goto('/workloads/pods?cluster=self')
  await expect(rows.first()).toBeVisible({ timeout: 30_000 })
  await commonChecks(page, info, 'pods-list', async () => { await expect(rows.first()).toBeVisible({ timeout: 30_000 }) })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/workloads/pods?cluster=self')
  await expect(rows.first()).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('columns-button').press('Enter')
  await expect(page.locator('[data-testid^="column-"]').first()).toBeVisible()
  await axeClean(page, 'column menu')
  await noSideScroll(page, 'column menu')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('columns-button')).toBeFocused()

  await page.getByTestId('goto-open').click()
  await page.getByTestId('goto-input').fill('kube')
  await expect(page.getByTestId('goto-group-pods')).toBeVisible()
  // the status text inside the list is no violation (axe aria-required-children)
  await axeClean(page, 'Go to window')
  expect(await onTop(page.getByTestId('goto-input'))).toBe(true)
  await info.attach('goto', { body: await page.screenshot(), contentType: 'image/png' })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('goto-window')).toHaveCount(0)

  await page.route(/\/api\/v1\/cluster\/resources\/yaml\/preview(\?|$)/, (route) => route.fulfill({ json: { diff: '--- ConfigMap\n+++ ConfigMap\n@@ -1,2 +1,2 @@\n-a: 1\n+a: 2\n', lines_added: 1, lines_removed: 1, unchanged: false } }))
  await page.goto('/cluster/configmaps?cluster=self&detail=ConfigMap/kube-system/kube-root-ca.crt')
  await page.getByRole('button', { name: 'YAML', exact: true }).click()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.locator('.monaco-editor').first().click()
  await page.keyboard.type('# e2e edit\n')
  await page.getByTestId('yaml-preview-open').click()
  await expect(page.getByTestId('yaml-preview-diff')).toBeVisible()
  for (const mode of ['dark', 'light', 'hc', 'default']) {
    // the way another tab's choice arrives: the page's colours and the editor's theme both follow
    await page.evaluate((m) => { localStorage.setItem('kubeast.colorMode', m); window.dispatchEvent(new StorageEvent('storage', { key: 'kubeast.colorMode' })) }, mode)
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.colorMode ?? 'default')).toBe(mode)
    await settled(page)
    await axeClean(page, `YAML preview ${mode}`)
  }
  await noSideScroll(page, 'YAML preview')
  await info.attach('yaml-preview', { body: await page.screenshot(), contentType: 'image/png' })

  await page.goto('/monitoring?cluster=default')
  const monitoring = page.getByRole('button', { name: /pod resources/i }).first()
  await expect(monitoring).toBeVisible({ timeout: 30_000 })
  await commonChecks(page, info, 'monitoring', async () => { await expect(monitoring).toBeVisible({ timeout: 30_000 }) })
})

test('Advanced Search: Tab leaves the expression field, and takes a marked suggestion first', async ({ page }) => {
  await page.goto('/cluster/search?cluster=self')
  const editor = page.locator('.monaco-editor').first()
  const inEditor = () => page.evaluate(() => !!document.activeElement?.closest('.monaco-editor'))
  await editor.click()
  await page.keyboard.type('meta')
  await expect(page.locator('.suggest-widget.visible')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Tab')
  await expect(editor.locator('.view-lines')).toHaveText('metadata')
  expect(await inEditor(), 'the pick keeps the focus').toBe(true)
  await page.keyboard.press('Tab')
  expect(await inEditor(), 'the next Tab moves on').toBe(false)
  await expect(editor.locator('.view-lines')).toHaveText('metadata')
})

test('Resource Graph: the small map is left out at 390 px, where it lay over the boxes', async ({ page }) => {
  await page.goto('/cluster/resource-graph?cluster=self&namespace=kube-system')
  await expect(page.locator('.react-flow__minimap')).toBeVisible({ timeout: 30_000 })
  // what a click near the graph's bottom right corner, the map's place, lands on
  const atCorner = () => page.locator('.react-flow').evaluate((graph) => {
    const box = graph.getBoundingClientRect()
    const hit = document.elementFromPoint(box.right - 60, Math.min(box.bottom, innerHeight) - 60)
    return hit?.closest('.react-flow__minimap') ? 'the map' : hit?.closest('.react-flow') ? 'the graph' : 'something else'
  })
  await expect.poll(atCorner).toBe('the map')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(atCorner).toBe('the graph')
})
