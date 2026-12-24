import { test, expect } from '@playwright/test'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// Trace files opened in the browser (?traceFiles=1) and two of them compared. The files are made here and set on the
// file input, read by the page and sent nowhere: no request to the query pool or the chat is made while they are read
// and drawn. A file that is not JSON is named with its line. It runs when the dashboards module is on for the cluster,
// else it skips with the reason; it needs no trace store.

const jaeger = (traceID: string, rootMs: number, dbMs: number) => JSON.stringify({
  data: [{
    traceID,
    processes: { p1: { serviceName: 'web' }, p2: { serviceName: 'db' } },
    spans: [
      { traceID, spanID: 'a1', operationName: 'GET /orders', startTime: 1_700_000_000_000_000, duration: rootMs * 1000, processID: 'p1', references: [] },
      { traceID, spanID: 'b2', operationName: 'select orders', startTime: 1_700_000_000_001_000, duration: dbMs * 1000, processID: 'p2', references: [{ refType: 'CHILD_OF', traceID, spanID: 'a1' }] },
    ],
  }],
})

test.describe('trace files and comparison', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('two files are read in the browser, compared, and nothing is sent', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/dashboards?cluster=${CLUSTER}&traceFiles=1`)
    await expect(page.getByTestId('trace-files')).toBeVisible({ timeout: 20_000 })
    const sent: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET' && /\/api\/v1\/(obs|chat|sessions|ai)/.test(r.url())) sent.push(r.url())
      if (/\/api\/v1\/obs\//.test(r.url())) sent.push(r.url())
    })
    const chooser = page.waitForEvent('filechooser')
    await page.getByTestId('trace-files-input').click()
    await (await chooser).setFiles([
      { name: 'fast.json', mimeType: 'application/json', buffer: Buffer.from(jaeger('aa01', 100, 40)) },
      { name: 'slow.json', mimeType: 'application/json', buffer: Buffer.from(jaeger('bb02', 220, 160)) },
      { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{\n  "data": [\n    {,\n  ]\n}') },
    ])
    await expect(page.getByTestId('trace-files-row')).toHaveCount(2)
    await expect(page.getByTestId('trace-files-error')).toHaveCount(1)
    await expect(page.getByTestId('trace-files-error')).toContainText('broken.json')
    await page.getByTestId('trace-files-pick').nth(0).check()
    await page.getByTestId('trace-files-pick').nth(1).check()
    await expect(page.getByTestId('trace-diff')).toBeVisible()
    await expect(page.getByTestId('trace-diff-row')).toHaveCount(2)
    await expect(page.getByTestId('trace-diff-row').first()).toHaveAttribute('data-state', 'slower')
    await expect(page.getByTestId('trace-deps-row')).toHaveCount(1)
    await expect(page.getByTestId('trace-deps-basis')).toContainText('2')
    await page.getByTestId('trace-files-open').first().click()
    await expect(page.getByTestId('trace-files-waterfall')).toBeVisible()
    expect(sent).toEqual([])
  })
})
