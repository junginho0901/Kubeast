import { test, expect, type Page } from '@playwright/test'

// Four screens of the console wave that had no browser test: the YAML window's Preview changes, a list's hidden
// columns, Monitoring's Pods sort and Advanced Search's CSV. Each reads `self`. The preview's answer is stood in (page.route on
// /api/v1/cluster/resources/yaml/preview) because what it says for a change too large to compare is the screen's
// part; the other three read the real cluster. Nothing on the cluster moves: the preview is never applied.

const CLUSTER = 'self'
const PREVIEW = /\/api\/v1\/cluster\/resources\/yaml\/preview(\?|$)/

async function openYamlPreview(page: Page) {
  await page.goto(`/cluster/configmaps?cluster=${CLUSTER}&detail=ConfigMap/kube-system/kube-root-ca.crt`)
  await page.getByRole('button', { name: 'YAML', exact: true }).click()
  // the YAML opens read only: Edit turns the editor on
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.locator('.monaco-editor').first().click()
  await page.keyboard.type('# e2e edit\n')
  await page.getByTestId('yaml-preview-open').click()
}

test.describe('YAML window: Preview changes', () => {
  test('a diff is drawn with the lines it adds and removes, and Apply stays', async ({ page }) => {
    await page.route(PREVIEW, (route) => route.fulfill({ json: { diff: '--- ConfigMap\n+++ ConfigMap\n@@ -1,2 +1,2 @@\n-a: 1\n+a: 2\n', lines_added: 1, lines_removed: 1, unchanged: false } }))
    await openYamlPreview(page)
    await expect(page.getByTestId('yaml-preview-diff')).toContainText('a: 2')
    await expect(page.getByTestId('yaml-preview-none')).toHaveCount(0)
    await expect(page.getByTestId('yaml-preview-apply')).toBeEnabled()
  })

  test('a change too large to compare says so, shows no lines and is not "changes nothing"', async ({ page }) => {
    await page.route(PREVIEW, (route) => route.fulfill({ json: { diff: '', lines_added: 0, lines_removed: 0, unchanged: false, too_large: true, changed_from: 3500, changed_to: 3500 } }))
    await openYamlPreview(page)
    const note = page.getByTestId('yaml-preview-too-large')
    await expect(note).toBeVisible()
    await expect(note).toContainText('3500')
    await expect(page.getByTestId('yaml-preview-diff')).toHaveCount(0)
    await expect(page.getByTestId('yaml-preview-none')).toHaveCount(0)
    await expect(page.getByTestId('yaml-preview-apply')).toBeEnabled()
  })

  test('a refusal is said as a failure with its reason, and is not an empty diff', async ({ page }) => {
    await page.route(PREVIEW, (route) => route.fulfill({ status: 403, json: { detail: 'configmaps "kube-root-ca.crt" is forbidden' } }))
    await openYamlPreview(page)
    await expect(page.getByTestId('yaml-preview-failed')).toHaveAttribute('data-refused', 'true')
    await expect(page.getByTestId('yaml-preview-diff')).toHaveCount(0)
  })
})

test.describe('a list hides a column and keeps it hidden', () => {
  test('Pods: a column taken out of the menu leaves the table and stays out after a reload; Show all brings it back', async ({ page }) => {
    await page.goto(`/workloads/pods?cluster=${CLUSTER}`)
    await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('columns-button').click()
    // a column the narrow window already folds away (col-low) is hidden before and after: take one the table draws now
    const shown = await page.locator('thead th[data-col]').evaluateAll((ths) => ths.filter((th) => (th as HTMLElement).offsetWidth > 0).map((th) => th.getAttribute('data-col')))
    const box = page.locator('[data-testid^="column-"]:not([disabled])')
    const keys = (await box.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('column-', '')))).filter((k) => shown.includes(k))
    expect(keys.length, 'a column the menu offers and the table draws').toBeGreaterThan(0)
    const key = keys[0]
    const boxes = page.getByTestId(`column-${key}`)
    await boxes.uncheck()
    await expect(page.locator(`thead th[data-col="${key}"]`)).toBeHidden()
    await expect(boxes).not.toBeChecked()
    await page.reload()
    await expect(page.locator('tbody tr').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator(`thead th[data-col="${key}"]`)).toBeHidden()
    await page.getByTestId('columns-button').click()
    await page.getByTestId('columns-show-all').click()
    await expect(page.locator(`thead th[data-col="${key}"]`)).toBeVisible()
  })
})

test.describe('Monitoring Pods sort', () => {
  test('sorting by Pod name orders names as a person reads numbers (pod-2 before pod-10), both ways', async ({ page }) => {
    await page.goto('/monitoring?cluster=default')
    await page.getByRole('button', { name: /pod resources|pod 리소스/i }).first().click()
    await page.getByTestId('monitoring-namespace').click()
    await page.getByTestId('monitoring-namespace-opt-kube-system').click()
    const rows = page.getByTestId('monitoring-pod-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    const names = async () => (await rows.locator('td:nth-child(1)').allInnerTexts()).map((s) => s.trim())
    const header = page.locator('th').filter({ hasText: /^(Pod|파드)$/ }).first()
    await header.click()
    const collator = new Intl.Collator(undefined, { numeric: true })
    const ascending = await names()
    expect(ascending).toEqual([...ascending].sort((a, b) => collator.compare(a, b)))
    await header.click()
    const descending = await names()
    expect(descending).toEqual([...descending].sort((a, b) => collator.compare(b, a)))
  })
})

test.describe('Advanced Search CSV', () => {
  test('the file holds a header and the rows shown, no object body, and no cell that starts as a formula', async ({ page }) => {
    await page.goto(`/cluster/search?cluster=${CLUSTER}`)
    await page.locator('button').filter({ has: page.locator('code') }).first().click()
    const button = page.getByTestId('search-csv')
    await expect(button).toBeVisible({ timeout: 60_000 })
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
    expect(download.suggestedFilename()).toMatch(/^advanced-search.*\.csv$/)
    const path = await download.path()
    const text = (await import('node:fs')).readFileSync(path!, 'utf8').replace(/^\uFEFF/, '')
    const lines = text.trim().split(/\r?\n/)
    expect(lines.length).toBeGreaterThan(1)
    expect(text).not.toMatch(/(^|,)"?[=+@-][A-Za-z(]/m)
    expect(text).not.toContain('managedFields')
  })
})
