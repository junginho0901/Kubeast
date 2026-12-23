import { test, expect, type Page } from '@playwright/test'

// The shared log view in the Pod and workload drawers: the answers of the log routes are stood in (page.route on the
// gateway's paths, and an EventSource of the test's own that writes the lines), so nothing on the cluster moves and no
// pod is needed to print a hundred lines a second. What the screen says for a one-time read that fails (Previous
// container with no previous run), for a followed log that is scrolled up, for a merged log of three pods and for one whose
// pods could not be listed is checked here. Written, not run: the main session runs the e2e.

const CLUSTER = 'self'

async function openFirstPodDrawer(page: Page) {
  await page.goto(`/workloads/pods?cluster=${CLUSTER}`)
  const row = page.locator('tbody tr').first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  await expect(page.getByTestId('pod-logs-container')).toBeVisible({ timeout: 20_000 })
}

async function openFirstDeploymentDrawer(page: Page) {
  await page.goto(`/workloads/deployments?cluster=${CLUSTER}`)
  const row = page.locator('tbody tr').first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  await page.getByTestId('workload-logs-container').click()
  await page.getByRole('option').first().click()
}

// An EventSource that writes what the test says: `lines` a second for a pod's log, or the merged stream's events for a
// workload's. The page's own code reads it as it reads the server's.
const FAKE_EVENT_SOURCE = `
  (() => {
    const real = window.EventSource
    window.__lineCount = 0
    class Fake {
      constructor(url) {
        this.url = url
        this.readyState = 0
        this.l = {}
        const merged = url.includes('/workloads/')
        setTimeout(() => {
          this.readyState = 1
          this.onopen && this.onopen()
          if (merged) {
            this.fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'web-a' }, { i: 1, name: 'web-b' }, { i: 2, name: 'web-c' }], total: 3, all: ['web-a', 'web-b', 'web-c'] }))
          }
          const per = merged ? 3 : Number(new URLSearchParams(url.split('?')[1]).get('rate') || 100)
          this.timer = setInterval(() => {
            for (let k = 0; k < Math.max(1, Math.round(per / 10)); k++) {
              const n = ++window.__lineCount
              const at = new Date(Date.UTC(2026, 11, 19, 10, 0, 0, n % 1000)).toISOString().replace('Z', '000000Z')
              const text = 'line ' + n
              const data = merged ? (n % 3) + ' 1 ' + at + ' ' + text : at + ' ' + text
              this.onmessage && this.onmessage({ data, lastEventId: '' })
            }
          }, 100)
        }, 20)
      }
      addEventListener(n, f) { (this.l[n] = this.l[n] || []).push(f) }
      fire(n, data) { (this.l[n] || []).forEach((f) => f({ data })) }
      close() { this.readyState = 2; clearInterval(this.timer) }
    }
    window.EventSource = Fake
    window.__realEventSource = real
  })()
`

test.describe('the log view of the Pod drawer (log routes stood in)', () => {
  test('Previous container with no earlier run says the server\'s words, not "no logs"', async ({ page }) => {
    await page.route(/\/pods\/[^/]+\/logs(\?|$)/, (route) =>
      route.request().url().includes('previous=1')
        ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ detail: 'previous terminated container "app" in pod "x" not found' }) })
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify('2026-12-19T10:00:00Z hello') }),
    )
    await openFirstPodDrawer(page)
    await page.getByTestId('log-previous').check()
    await page.getByTestId('log-load').click()
    await expect(page.getByTestId('pod-logs-error')).toContainText('previous terminated container', { timeout: 20_000 })
    await expect(page.getByTestId('pod-log-box')).not.toContainText('No logs available')
    // Previous container turns Follow off: a finished container cannot be followed
    await expect(page.getByTestId('log-follow')).toBeDisabled()
  })

  test('a one-time read shows its lines, and the level filter says how many it hides when it leaves none', async ({ page }) => {
    await page.route(/\/pods\/[^/]+\/logs(\?|$)/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify('2026-12-19T10:00:00Z level=info ok\n2026-12-19T10:00:01Z level=info fine\n') }),
    )
    await openFirstPodDrawer(page)
    await page.getByTestId('log-load').click()
    await expect(page.getByTestId('pod-log-box')).toContainText('level=info ok', { timeout: 20_000 })
    await page.getByTestId('pod-logs-level').click()
    await page.getByRole('option', { name: 'Errors' }).click()
    await expect(page.getByTestId('pod-log-box')).toContainText('2 lines are hidden by the level filter')
  })

  test('a pod that prints 100 lines a second: scrolled up, the same line is still there 10 seconds later, and Resume counts what came', async ({ page }) => {
    test.setTimeout(90_000) // holds 10 s by design
    await page.addInitScript(FAKE_EVENT_SOURCE)
    await openFirstPodDrawer(page)
    // the drawer's log reads on a press (Once is its default): Follow is chosen, then Load logs starts the stream
    await page.getByTestId('log-follow').click()
    await page.getByTestId('log-load').click()
    const box = page.getByTestId('pod-log-box')
    await expect(box).toContainText('line 3', { timeout: 20_000 })
    // scroll up with the wheel: the view stops following and holds what comes
    await box.hover()
    await page.mouse.wheel(0, -400)
    await expect(page.getByTestId('log-resume')).toBeVisible({ timeout: 10_000 })
    const firstShown = () => box.locator('[data-row]').first().innerText()
    const before = await firstShown()
    await page.waitForTimeout(10_000)
    expect(await firstShown(), 'the first line in view did not move while lines kept coming').toBe(before)
    const resume = await page.getByTestId('log-resume').innerText()
    expect(Number(/\+([\d,]+) lines/.exec(resume)?.[1].replace(',', '')), 'the lines held while it was stopped').toBeGreaterThan(500)
    // at most the last 5,000 lines are kept, and the view says how many it let go once it passes that
    await page.getByTestId('log-resume').click()
    await expect(page.getByTestId('log-resume')).toHaveCount(0)
    expect(await box.locator('[data-row]').count()).toBeLessThanOrEqual(5000)
  })
})

test.describe('a workload\'s merged log', () => {
  test('three pods in one view: each line carries its pod, and the view says the lines come as they arrive', async ({ page }) => {
    await page.addInitScript(FAKE_EVENT_SOURCE)
    await openFirstDeploymentDrawer(page)
    await page.getByTestId('log-load').click()
    const box = page.getByTestId('pod-log-box')
    await expect(box).toContainText('line 6', { timeout: 20_000 })
    // the pods share their name's start, so the tag is the part that tells them apart
    for (const tag of ['[a]', '[b]', '[c]']) await expect(box).toContainText(tag)
    await expect(page.getByTestId('log-pods')).toContainText('Lines of several pods come in the order they arrive.')
    await expect(page.getByTestId('log-pods')).not.toContainText('Choose which ones')
  })

  test('a refused pod list is told with the cluster\'s words, never an empty log', async ({ page }) => {
    await page.route(/\/workloads\/[^/]+\/[^/]+\/logs\/stream/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: refused\ndata: {"status":403,"reason":"pods is forbidden: cannot list pods"}\n\n',
      }),
    )
    await openFirstDeploymentDrawer(page)
    await page.getByTestId('log-load').click()
    await expect(page.getByTestId('pod-logs-error')).toContainText('pods is forbidden', { timeout: 20_000 })
    await expect(page.getByTestId('pod-log-box')).not.toContainText('No logs available')
  })
})
