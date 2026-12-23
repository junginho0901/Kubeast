import { test, expect } from '@playwright/test'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// A long trace read from a file (?traceFiles=1) is drawn to its end: 250 spans are past the 200 rows drawn whole, so the
// list is a window with each row's place (aria-posinset of aria-setsize), and End reaches the last row though it was
// not drawn before. The file is made here and read by the page; nothing is sent. Needs no trace store.

const SPANS = 250
const file = () => JSON.stringify({
  data: [{
    traceID: 'cc03',
    processes: { p1: { serviceName: 'web' } },
    spans: Array.from({ length: SPANS }, (_, i) => ({
      traceID: 'cc03', spanID: `s${String(i).padStart(4, '0')}`, operationName: `op-${i}`, startTime: 1_700_000_000_000_000 + i * 1000, duration: 500, processID: 'p1',
      references: i === 0 ? [] : [{ refType: 'CHILD_OF', traceID: 'cc03', spanID: 's0000' }],
    })),
  }],
})

test.describe('a long trace from a file', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('is a window of rows, and End reaches the last of the 250', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/dashboards?cluster=${CLUSTER}&traceFiles=1`)
    await expect(page.getByTestId('trace-files')).toBeVisible({ timeout: 20_000 })
    const chooser = page.waitForEvent('filechooser')
    await page.getByTestId('trace-files-input').click()
    await (await chooser).setFiles([{ name: 'long.json', mimeType: 'application/json', buffer: Buffer.from(file()) }])
    await expect(page.getByTestId('trace-files-row')).toHaveCount(1)
    await page.getByTestId('trace-files-open').first().click()
    const list = page.getByTestId('trace-spans')
    await expect(list).toHaveAttribute('data-drawn', 'window')
    const drawn = await page.getByTestId('trace-span-row').count()
    expect(drawn).toBeGreaterThan(0)
    expect(drawn).toBeLessThan(SPANS)
    await expect(page.getByTestId('trace-span-row').first()).toHaveAttribute('aria-setsize', String(SPANS))
    await page.getByTestId('trace-span-row').first().locator('button[data-row-button]').focus()
    await page.keyboard.press('End')
    const last = page.locator(`button[data-row-button][data-span-id="s${String(SPANS - 1).padStart(4, '0')}"]`)
    await expect(last).toBeVisible()
    await expect(last).toBeFocused()
  })
})
