import path from 'node:path'
import { test, expect } from '@playwright/test'

import { pagerRange, readEveryPage } from './list-pages'
import { sidebarStill } from './sidebar-screens'
import { kitOn } from './kit-flag'

// Monitoring page — split in Phase 0 (Monitoring.tsx 739 → 93 + 4
// sub-files). Both tabs (Nodes / Pods) are mounted on demand so we
// exercise both.

// With the dashboards module on the page has a "More in Metrics" line above the cards, which pushes everything below it
// down; with it off the line is not there. The pictures are of the page without it (its row is taken out of the layout, not
// masked, so the pictures read the same in both states), and the test below holds that the line shows with the module on.
const WITHOUT_METRICS_LINK = path.join(__dirname, 'monitoring-snapshot.css')

test.describe('Monitoring', () => {
  test('the More in Metrics line shows exactly while the dashboards module is on', async ({ page }) => {
    const features = page.waitForResponse((r) => /\/api\/v1\/cluster\/features(\?|$)/.test(r.url()) && r.ok(), { timeout: 30_000 })
    await page.goto('/monitoring')
    const f = await (await features).json()
    const on = ((f.modules?.enabled ?? []) as string[]).includes('dashboards')
    // whether the run turned the module on is told from outside the product (E2E_DASHBOARDS=1): then a features answer without it fails
    // (the line also needs Prometheus, a readable status and resource.pod.read, which the run's admin has)
    if (kitOn('E2E_DASHBOARDS')) expect(on, 'E2E_DASHBOARDS=1 but features has no dashboards module').toBe(true)
    const link = page.getByTestId('monitoring-more-in-metrics')
    if (on) {
      await expect(link).toBeVisible({ timeout: 15_000 })
      await expect(link).toHaveAttribute('href', /^\/metrics/)
    } else {
      await expect(page.locator('h1.text-screen-title').first()).toBeVisible()
      await expect(link).toHaveCount(0)
    }
  })

  test('Nodes tab — initial render', async ({ page }) => {
    await page.goto('/monitoring')
    await page.waitForLoadState('networkidle')
    // Page title is the stable selector (i18n: "리소스 모니터링" / "Resource Monitoring").
    await expect(page.locator('h1.text-screen-title').first()).toBeVisible()

    // Each node card shows live CPU/Memory percentages + progress bars
    // that move every 5s. Mask the per-node card bodies plus the
    // "Metrics sampled at <time>" / "Auto refresh every Ns" header
    // strip — both update on every render. The surrounding page chrome
    // (header, layout, tab buttons) is what we want to catch
    // regressions on.
    await sidebarStill(page)
    await expect(page).toHaveScreenshot('monitoring-nodes.png', {
      fullPage: true,
      animations: 'disabled',
      // Header strip text ("Metrics sampled at <time>", etc.) has
      // variable glyph width, so the mask boxes don't perfectly align
      // between baseline and actual. Bump the per-pixel tolerance just
      // for this spec — 500/1.3M pixels (~0.04 %) is well below any
      // meaningful UI change.
      maxDiffPixels: 500,
      stylePath: WITHOUT_METRICS_LINK,
      mask: [
        // the menu lists a group more with a module on (Observability): the page is the picture, not the menu's entries
        page.getByTestId('sidebar-nav'),
        page.locator('.bg-bg-neutral-weak.rounded-lg'),
        // the node rows' live numbers and bars
        page.getByTestId('monitoring-node'),
        page.locator('text=/Metrics sampled at|메트릭 기준 수집 시각/'),
        page.locator('text=/Auto refresh every/'),
        page.locator('text=/Data labels/'),
        page.locator('text=/Total \\d+ node/'),
      ],
    })
  })

  test('Pods tab — switch and render', async ({ page }) => {
    await page.goto('/monitoring')
    await page.waitForLoadState('networkidle')

    // The two tab buttons are the only buttons containing "Pod" /
    // "파드" in the page header — match by accessible name.
    await page.getByRole('button', { name: /pod resources|pod 리소스/i }).first().click()
    await page.waitForLoadState('networkidle')

    await sidebarStill(page)
    await expect(page).toHaveScreenshot('monitoring-pods-empty.png', {
      fullPage: true,
      animations: 'disabled',
      // the menu lists a group more with a module on (Observability): the page is the picture, not the menu's entries
      mask: [page.getByTestId('sidebar-nav')],
      stylePath: WITHOUT_METRICS_LINK,
    })
  })

  // A gateway or a cluster failing for a moment is an error, and the screen comes back by itself. Only the answer that
  // says metrics-server is missing stops the polling and puts up that notice. Cluster default runs metrics-server.
  test.describe('a failed metrics read', () => {
    const MISSING = /Metrics server not available for this cluster|이 클러스터에 메트릭 서버가 없습니다/
    const gateway503 = { status: 503, contentType: 'text/plain', body: 'gateway temporarily unavailable' }

    test('a 503 on the node metrics is an error, and the Nodes tab recovers by itself', async ({ page }) => {
      let failing = true
      await page.route('**/api/v1/cluster/metrics/nodes*', (route) => (failing ? route.fulfill(gateway503) : route.continue()))
      await page.goto('/monitoring?cluster=default')
      await expect(page.getByTestId('node-metrics-error')).toHaveText(/Could not load node metrics|Node 메트릭을 불러오지/, { timeout: 30_000 })
      await expect(page.getByText(MISSING)).toHaveCount(0)

      failing = false
      await expect.poll(() => page.getByTestId('monitoring-node').count(), { timeout: 30_000 }).toBeGreaterThan(0)
      await expect(page.getByTestId('node-metrics-error')).toHaveCount(0)
    })

    test('a 503 on the pod metrics is an error, and the Pods tab recovers by itself', async ({ page }) => {
      let failing = true
      await page.route('**/api/v1/cluster/metrics/pods*', (route) => (failing ? route.fulfill(gateway503) : route.continue()))
      await page.goto('/monitoring?cluster=default')
      await page.getByRole('button', { name: /pod resources|pod 리소스/i }).first().click()
      await page.getByTestId('monitoring-namespace').click()
      await page.getByTestId('monitoring-namespace-opt-kube-system').click()
      await expect(page.getByTestId('pod-metrics-error')).toHaveText(/Could not load pod metrics|Pod 메트릭을 불러오지/, { timeout: 30_000 })
      await expect(page.getByText(MISSING)).toHaveCount(0)

      failing = false
      await expect.poll(() => page.getByTestId('monitoring-pod-row').count(), { timeout: 30_000 }).toBeGreaterThan(0)
      await expect(page.getByTestId('pod-metrics-error')).toHaveCount(0)
    })

    const OLD_VALUES = /Could not refresh\. These values are from \d+s ago\.|새로고침하지 못했습니다\. \d+s 전 값입니다\./

    test('a refresh of the Nodes tab that fails keeps the numbers, says how old they are and goes when a read works', async ({ page }) => {
      let failing = false
      await page.route('**/api/v1/cluster/metrics/nodes*', (route) => (failing ? route.fulfill(gateway503) : route.continue()))
      await page.goto('/monitoring?cluster=default')
      await expect.poll(() => page.getByTestId('monitoring-node').count(), { timeout: 30_000 }).toBeGreaterThan(0)
      const nodes = await page.getByTestId('monitoring-node').count()

      failing = true
      const notice = page.getByTestId('node-metrics-refresh-failed')
      await expect(notice).toContainText(OLD_VALUES, { timeout: 30_000 })
      expect(await page.getByTestId('monitoring-node').count(), 'the cards stay').toBe(nodes)
      await expect(page.getByTestId('node-metrics-error')).toHaveCount(0)

      failing = false
      await expect(notice).toHaveCount(0, { timeout: 30_000 })
      expect(await page.getByTestId('monitoring-node').count()).toBe(nodes)
    })

    test('a refresh of the Pods tab that fails keeps the numbers, says how old they are and goes when a read works', async ({ page }) => {
      let failing = false
      await page.route('**/api/v1/cluster/metrics/pods*', (route) => (failing ? route.fulfill(gateway503) : route.continue()))
      await page.goto('/monitoring?cluster=default')
      await page.getByRole('button', { name: /pod resources|pod 리소스/i }).first().click()
      await page.getByTestId('monitoring-namespace').click()
      await page.getByTestId('monitoring-namespace-opt-kube-system').click()
      await expect.poll(() => page.getByTestId('monitoring-pod-row').count(), { timeout: 30_000 }).toBeGreaterThan(0)
      const names = () => page.getByTestId('monitoring-pod-row').locator('td:nth-child(1)').allInnerTexts()
      const before = await names()
      const total = (await pagerRange(page, 'monitoring-pod-pager')).total

      failing = true
      const notice = page.getByTestId('pod-metrics-refresh-failed')
      await expect(notice).toContainText(OLD_VALUES, { timeout: 30_000 })
      // the notice takes a row's height, so the Fit page may hold one row less; the rows are the same pods
      const after = await names()
      expect(after.length, 'the rows stay').toBeGreaterThan(0)
      expect(after, 'the rows stay').toEqual(before.slice(0, after.length))
      expect((await pagerRange(page, 'monitoring-pod-pager')).total, 'the count stays').toBe(total)
      await expect(page.getByTestId('pod-metrics-error')).toHaveCount(0)

      failing = false
      await expect(notice).toHaveCount(0, { timeout: 30_000 })
    })

    test('choosing another namespace on the Pods tab shows nothing of the last one while the new rows come', async ({ page }) => {
      let release: () => void = () => {}
      const held = new Promise<void>((resolve) => { release = resolve })
      await page.route('**/api/v1/cluster/metrics/pods*', async (route) => {
        if (new URL(route.request().url()).searchParams.get('namespace') === 'monitoring') await held
        return route.continue()
      })
      await page.goto('/monitoring?cluster=default')
      await page.getByRole('button', { name: /pod resources|pod 리소스/i }).first().click()
      await page.getByTestId('monitoring-namespace').click()
      await page.getByTestId('monitoring-namespace-opt-kube-system').click()
      const rows = page.getByTestId('monitoring-pod-row')
      await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThan(0)
      const numbers = page.locator('.card').filter({ has: page.getByTestId('monitoring-namespace') }).locator('p.tabular-nums')
      await expect(numbers).toHaveCount(3)
      await expect(numbers.first()).not.toHaveText('-')

      await page.getByTestId('monitoring-namespace').click()
      await page.getByTestId('monitoring-namespace-opt-monitoring').click()
      await expect(rows).toHaveCount(0)
      await expect(page.getByText(/^(Loading data…|데이터를 불러오는 중…)$/)).toHaveCount(1)
      expect(await numbers.allInnerTexts(), 'the cards keep their place with no number').toEqual(['-', '-', '-'])

      release()
      await expect.poll(() => rows.count(), { timeout: 30_000 }).toBeGreaterThan(0)
      const namespaces = await readEveryPage(page, 'monitoring-pod-pager', () => rows.locator('td:nth-child(2)').allInnerTexts())
      expect([...new Set(namespaces)]).toEqual(['monitoring'])
      expect(await numbers.first().innerText()).toBe(String(namespaces.length))
    })

    test('a 503 on the top resources is an error on the dashboard, and it recovers by itself', async ({ page }) => {
      let failing = true
      await page.route('**/api/v1/cluster/metrics/top-resources*', (route) => (failing ? route.fulfill(gateway503) : route.continue()))
      await page.goto('/?cluster=default')
      // the card says the read failed and why (the gateway's page has no reason, so the request's own words)
      const failed = page.getByTestId('top-resources-read-failed')
      await expect(failed.first()).toHaveText(/^(Could not read the list: |목록을 읽지 못했습니다: ).*503/, { timeout: 30_000 })
      await expect(page.getByText(MISSING)).toHaveCount(0)

      failing = false
      await expect(failed).toHaveCount(0, { timeout: 30_000 })
      await expect(page.getByText(MISSING)).toHaveCount(0)
    })

    test('the answer that says metrics-server is missing puts up the notice and stops asking', async ({ page }) => {
      let asked = 0
      await page.route('**/api/v1/cluster/metrics/nodes*', (route) => {
        asked += 1
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'metrics_unavailable' }) })
      })
      await page.goto('/monitoring?cluster=default')
      await expect(page.getByText(MISSING)).toHaveText(MISSING, { timeout: 30_000 })
      await expect(page.getByTestId('node-metrics-error')).toHaveCount(0)
      const askedThen = asked
      await page.waitForTimeout(7_000)
      expect(asked).toBe(askedThen)
    })
  })
})
