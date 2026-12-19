import { test, expect, type Page } from '@playwright/test'
import { patchFeatures } from './screen-stand-ins'

// To run: an install with at least one Deployment on self (the rollback window opens from its drawer). The chart switch
// (features.timelineDiff) and the revision, diff and rollback answers are stood in by the browser, so the chart's values do
// not matter, the Deployment is only opened and nothing is changed or left in the cluster. The Timeline case is answered
// whole by stand-ins (/cluster/timeline and the diffs).

const REVISIONS = /\/api\/v1\/cluster\/namespaces\/[^/]+\/deployments\/[^/]+\/revisions(\?|$)/
const DIFF = /\/api\/v1\/cluster\/namespaces\/([^/]+)\/(?:deployments|statefulsets|daemonsets)\/([^/]+)\/revisions\/diff/
const ROLLBACK = /\/api\/v1\/cluster\/namespaces\/[^/]+\/deployments\/[^/]+\/rollback/
const longDiff = (name: string) => ['--- before', '+++ after', ...Array.from({ length: 36 }, (_, i) => `+  ${name}-line-${i}: changed`)].join('\n')
const diffAnswer = (ns: string, name: string) => ({ kind: 'Deployment', name, namespace: ns, from: 4, to: 5, diff: longDiff(name), identical: false })

async function standInRollbackWindow(page: Page) {
  await patchFeatures(page, { timelineDiff: { enabled: true } })
  await page.route(REVISIONS, (route) => route.request().method() !== 'GET' ? route.fallback() : route.fulfill({
    json: [5, 4, 3, 2, 1].map((revision) => ({ revision, is_current: revision === 5, images: [`registry.example/app:${revision}`], created_at: new Date(Date.now() - revision * 3600_000).toISOString() })),
  }))
  await page.route(DIFF, (route) => { const m = DIFF.exec(route.request().url())!; return route.fulfill({ json: diffAnswer(m[1], m[2]) }) })
  await page.route(ROLLBACK, (route) => route.fulfill({ status: 409, json: { detail: 'e2e stand-in: this workload is managed elsewhere' } }))
}

// An Argo CD managed Deployment offers no Rollback (the drawer blocks writes to it): rows are tried in turn, each from the
// list again, until one shows the button.
async function openRollback(page: Page) {
  const button = page.getByTestId('workload-rollback')
  let rows = 0
  for (let i = 0; i < 15; i++) {
    await page.goto('/workloads/deployments?cluster=self')
    const list = page.locator('main tbody tr.cursor-pointer')
    if (!(await list.first().waitFor({ timeout: 20_000 }).then(() => true, () => false))) break
    rows = await list.count()
    if (i >= rows) break
    await list.nth(i).click()
    if (await button.waitFor({ timeout: 6_000 }).then(() => true, () => false)) {
      await button.click()
      await page.getByText('Revision 3', { exact: false }).first().click()
      return
    }
  }
  test.skip(true, rows === 0
    ? 'self lists no Deployment to open: this case needs one, so a skip here is not a pass'
    : `none of the first ${Math.min(rows, 15)} Deployments on self offers Rollback (managed by Argo CD, or the user may not roll back): this case needs one, so a skip here is not a pass`)
}

async function insideViewport(page: Page, testId: string) {
  const box = await page.getByTestId(testId).boundingBox()
  const view = page.viewportSize()!
  expect(box, `${testId} is drawn`).not.toBeNull()
  expect(box!.y, `${testId} top`).toBeGreaterThanOrEqual(0)
  expect(box!.y + box!.height, `${testId} bottom`).toBeLessThanOrEqual(view.height)
}

for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 600 }]) {
  test.describe(`rollback window at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size })
    test('five revisions and a 30-line diff: Rollback and a refusal stay inside the screen', async ({ page }) => {
      // up to 15 Deployments are tried one by one, each opened from its list
      test.setTimeout(150_000)
      await standInRollbackWindow(page)
      await openRollback(page)
      await expect(page.getByTestId('revision-diff')).toBeVisible()
      await insideViewport(page, 'workload-rollback-confirm')
      await page.getByTestId('workload-rollback-confirm').click()
      await expect(page.getByTestId('rollback-error')).toBeVisible()
      await insideViewport(page, 'rollback-error')
      await insideViewport(page, 'workload-rollback-confirm')
    })
  })
}

const rollout = (name: string, minutesAgo: number) => ({
  kind: 'Deployment', name, namespace: 'shop', revision: 7, change_cause: null, images: [`registry.example/${name}:7`], replicas: 1,
  created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
})
const event = (i: number, ageSeconds: number) => ({
  timestamp: new Date(Date.now() - ageSeconds * 1000).toISOString(), type: 'Normal', reason: `Reason${i}`, message: `event ${i}`, source: 'e2e',
  resource: { kind: 'Pod', name: `pod-${i}`, namespace: 'shop' }, involved_object: { kind: 'Pod', name: `pod-${i}`, namespace: 'shop' }, count: 1,
  first_seen: new Date().toISOString(), last_seen: new Date().toISOString(),
})

test('Timeline: an opened diff stays on its workload through Refresh with a new event on top, and is closed on the next page', async ({ page }) => {
  await patchFeatures(page, { timelineDiff: { enabled: true } })
  let extra = 0
  await page.route((u) => u.pathname === '/api/v1/cluster/timeline', (route) => {
    // 150 events older than both rollouts, and `extra` newer than them (the new events a Refresh brings on top)
    const events = [...Array.from({ length: extra }, (_, i) => event(1000 + i, 10 + i)), ...Array.from({ length: 150 }, (_, i) => event(i, 600 + i))]
    const now = new Date().toISOString()
    return route.fulfill({ json: { events, rollout_history: [rollout('alpha', 1), rollout('beta', 2)], summary: { total_events: events.length, normal_count: events.length, warning_count: 0, time_range: { start: now, end: now } } } })
  })
  await page.route(DIFF, (route) => { const m = DIFF.exec(route.request().url())!; return route.fulfill({ json: diffAnswer(m[1], m[2]) }) })
  await page.goto('/timeline?cluster=self')
  const rowOf = (name: string) => page.getByTestId('timeline-row').filter({ hasText: `Deployment/${name}` })
  await rowOf('alpha').getByTestId('rollout-diff-toggle').click()
  await expect(rowOf('alpha').getByTestId('revision-diff')).toBeVisible()
  extra = 1
  await page.getByRole('button', { name: /^Refresh$/ }).click()
  // the new event is on the list: only then is what the rows hold read
  await expect(page.getByText('Reason1000', { exact: true })).toBeVisible()
  await expect(rowOf('alpha').getByTestId('revision-diff')).toBeVisible()
  await expect(page.getByTestId('revision-diff')).toHaveCount(1)
  await page.getByTestId('timeline-pager').getByRole('button', { name: 'Next' }).click()
  await expect(page.getByTestId('revision-diff')).toHaveCount(0)
})
