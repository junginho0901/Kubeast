import { expect, test } from '@playwright/test'

import { XRW, beat, clip } from './clip'
import { createDashboard, fromTemplate, removeDashboards } from './dashboards'

// The workloads template narrowed to the shop in words, one panel explained, and the query it read opened in Explore
// on the same page (the link opens a new tab, which the recording would not hold). Two model questions.

/** The site's step list for this clip (site/index.html holds the shown copy). */
export const stepText = {
  filter: { en: 'Filter in your own words', ko: '말로 필터를 겁니다' },
  explain: { en: 'The AI explains the panel', ko: '패널을 설명합니다' },
  query: { en: 'Open the query it read', ko: '읽은 질의를 직접 봅니다' },
}

const TITLE = 'Shop workloads'

test('dashboard-explain', async ({ page, playwright, baseURL }) => {
  test.setTimeout(600_000)
  const c = await clip(page, 'dashboard-explain')
  const admin = await playwright.request.newContext({ baseURL, storageState: '.auth/user.json', extraHTTPHeaders: XRW })
  try {
    await removeDashboards(admin, TITLE)
    const id = await createDashboard(admin, await fromTemplate(admin, 'k8s-workloads', 'shop-workloads', TITLE))
    await page.goto(`/dashboards/${id}?cluster=default`)
    await expect(page.getByTestId('view-actions-open')).toBeVisible({ timeout: 30_000 })
    await page.waitForLoadState('networkidle')
    await c.show()
    c.step('filter')
    await beat(page, 1500)
    await page.getByTestId('view-actions-open').click()
    await page.getByTestId('view-actions-text').pressSequentially('only the shop namespace', { delay: 45 })
    await beat(page, 500)
    await page.getByTestId('view-actions-apply').click()
    await beat(page, 1000)
    c.hide()
    await expect(page.getByTestId('view-actions-changed')).toBeVisible({ timeout: 180_000 })
    await page.waitForLoadState('networkidle')
    await c.show()
    await beat(page, 3000)

    c.step('explain')
    const panel = page.getByTestId('dashboard-panel').filter({ hasText: 'CPU used by pod' })
    await panel.hover()
    await beat(page, 600)
    await panel.getByTestId('panel-menu').click()
    await beat(page, 800)
    await page.getByTestId('panel-menu-explain').click()
    const answer = page.getByTestId('view-explain')
    await expect(answer).toBeVisible()
    await beat(page, 800)
    c.hide()
    await expect(page.getByTestId('view-explain-text').or(page.getByTestId('view-explain-failure'))).toBeVisible({ timeout: 180_000 })
    await expect(page.getByTestId('view-explain-text')).toBeVisible()
    await c.show()
    await beat(page, 4500)

    c.step('query')
    const link = answer.getByTestId('explore-link').first()
    await link.scrollIntoViewIfNeeded()
    await link.hover()
    await beat(page, 1800)
    await link.evaluate((a) => a.removeAttribute('target'))
    await link.click()
    c.hide()
    await expect(page.getByTestId('explore-ran')).toBeVisible({ timeout: 30_000 })
    await page.waitForLoadState('networkidle')
    await c.show()
    await beat(page, 4000)
    await c.save()
  } finally {
    await removeDashboards(admin, TITLE)
    await admin.dispose()
  }
})
