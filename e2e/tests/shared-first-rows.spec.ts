import fs from 'node:fs'
import path from 'node:path'

import { test, expect, type Page, type Route } from '@playwright/test'

// A shared list's first rows over its watch's socket (features.sharedWatch.firstRows). A list whose own read failed says
// so under its table (services/listStatusStore, "Could not load … (server error 503): <reason>", fed by the API client's
// failed read). When the first rows of a later turn come over the socket (ROWS and ROWS_END, no read through the API
// client), the list shows them and that note goes: an empty list under it would read as a failed read, not as a list
// with nothing in it. The frames of that one list are answered in the browser (page.routeWebSocket), so the case needs no
// server with firstRows on and no list that is really empty: /cluster/features is answered with sharedWatch.firstRows,
// every read of the list with a 503 (the read and its one retry), and its REQUEST with rows is kept from the server.

const EN = JSON.parse(fs.readFileSync(path.join(__dirname, '../../frontend/src/i18n/locales/en.json'), 'utf8'))
const REASON = 'e2e stand-in: the store did not answer'
const LIST_PATH = '/apis/coordination.k8s.io/v1/leases'
const LIST_READ = '/api/v1/cluster/leases/all'

async function featuresWithFirstRows(page: Page) {
  await page.route((u) => u.pathname === '/api/v1/cluster/features', async (route: Route) => {
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, sharedWatch: { firstRows: true } } })
  })
}

// the address changed in the page, as a link changes it (page.goto would load the app again)
async function navigate(page: Page, to: string) {
  await page.evaluate((next) => {
    window.history.pushState({}, '', next)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, to)
}

test('a list whose read failed loses its failure note when its first rows come over the socket', async ({ page }) => {
  await featuresWithFirstRows(page)
  let reads = 0
  await page.route((u) => u.pathname === LIST_READ, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    reads++
    return route.fulfill({ status: 503, json: { detail: REASON } })
  })
  let toScreen: ((frame: object) => void) | undefined
  let asked: { clusterId: string; path: string; query: string } | undefined
  await page.routeWebSocket(/\/api\/v1\/cluster\/wsMultiplexer/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((m) => {
      const msg = JSON.parse(String(m))
      if (msg.type === 'REQUEST' && msg.path === LIST_PATH && msg.rows) {
        asked = { clusterId: msg.clusterId, path: msg.path, query: msg.query }
        toScreen = (frame) => ws.send(JSON.stringify({ ...asked, ...frame }))
        // no turn: the screen reads the list itself at once (answered 503 above)
        toScreen({ type: 'ROWS_NONE', data: { reason: 'nohub' } })
        return
      }
      server.send(m)
    })
  })

  // a list loaded with the page reads itself by GET unless the /cluster/features answer came first, so open it in the app
  const features = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/cluster/features')
  await page.goto('/?cluster=self')
  await features
  await page.waitForTimeout(500)
  await navigate(page, '/cluster/leases?cluster=self')
  const note = page.getByTestId('table-load-error')
  await expect(note).toContainText(REASON, { timeout: 30_000 })
  expect(asked, 'the list asked for its first rows').toBeTruthy()
  const readsBefore = reads
  expect(readsBefore, 'the list read itself and failed').toBeGreaterThanOrEqual(1)

  // a turn whose first rows are an empty list: RESYNC{rows, n} opens it, ROWS and ROWS_END{count: 0} close it
  toScreen!({ type: 'RESYNC', n: 1, data: { rows: true } })
  await page.waitForTimeout(200)
  toScreen!({ type: 'ROWS', n: 1, data: [] })
  toScreen!({ type: 'ROWS_END', n: 1, data: { count: 0 } })

  await expect(note, 'the first rows replaced the failed read').toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByText(EN.common.listEmpty, { exact: true })).toBeVisible()
  expect(reads, 'the turn was answered by its rows, with no read of the list').toBe(readsBefore)
})
