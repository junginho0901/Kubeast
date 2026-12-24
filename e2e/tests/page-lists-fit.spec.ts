import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { coveredByChatButton, pageScroll, pagerRange, readEveryPage, underChatButton } from './list-pages'
import { sessionToken } from './session-token'

// The lists of Change History, a Helm release's History and Resources tabs and Monitoring's two tabs are a page at a
// time in a box sized to the screen (1440×900, the project's viewport): the page itself does not scroll, the footer
// is on screen with none of its buttons under the floating chat button, the rows drawn are the range it says, and
// reading every page gives every item once — compared with what the API answers. The Alerts inbox's first page, whose
// rows wrap to different heights, holds the rows that end inside its table and no fewer, at one row count from the
// first frame with rows.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''

async function headers(request: APIRequestContext) {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `login: ${res.status()}`).toBeTruthy()
  return { Authorization: `Bearer ${sessionToken(res)}`, 'X-Requested-With': 'XMLHttpRequest' }
}

// the page does not scroll, the footer's bottom is inside the window, the rows on screen are the footer's range and
// the floating chat button lies over none of the footer's buttons
async function fits(page: Page, pagerId: string, rows: string) {
  await expect.poll(async () => {
    const range = await pagerRange(page, pagerId, { uncounted: 'nan' })
    const box = await page.getByTestId(pagerId).boundingBox()
    const height = await page.evaluate(() => window.innerHeight)
    return {
      scroll: (await pageScroll(page)) <= 1,
      footerOnScreen: !!box && box.y + box.height <= height,
      rows: (await page.locator(rows).count()) === (range.total === 0 ? 0 : range.end - range.start + 1),
      underChat: await underChatButton(page, pagerId),
    }
  }, { timeout: 20_000, message: `${pagerId}: the list and its footer fit the screen` }).toEqual({ scroll: true, footerOnScreen: true, rows: true, underChat: [] })
}

test.describe('Lists sized to the screen', () => {
  test('Change History: the window a page at a time, the footer counting what the count says', async ({ page }) => {
    await page.goto('/timeline?cluster=self')
    await expect(page.getByTestId('timeline-count')).toHaveText(/\d+/, { timeout: 20_000 })
    await fits(page, 'timeline-pager', '[data-testid="timeline-row"]')
    const items = Number((await page.getByTestId('timeline-count').innerText()).match(/\d+/)?.[0])
    expect((await pagerRange(page, 'timeline-pager')).total).toBe(items)
  })

  test('Helm release History and Resources: every revision and object once over the pages, as the API lists them', async ({ page, request }) => {
    const h = await headers(request)
    const base = '/api/v1/helm/releases/kubeast/kubeast'
    const history = await request.get(`${base}/history?cluster=self`, { headers: h })
    test.skip(!history.ok(), `no Helm release kubeast/kubeast on cluster self (${history.status()})`)
    const revisions = ((await history.json()).items as { revision: number }[]).map((r) => r.revision).sort((a, b) => b - a)
    const resources = ((await (await request.get(`${base}/resources?cluster=self`, { headers: h })).json()).items as { kind: string; name: string }[])
      .map((r) => `${r.kind}/${r.name}`).sort()

    await page.goto('/helm/releases/kubeast/kubeast?cluster=self')
    await page.getByRole('button', { name: /^(History|이력)$/ }).first().click()
    await fits(page, 'helm-history-pager', 'main table tbody tr')
    const shownRevisions = await readEveryPage(page, 'helm-history-pager', () => page.locator('main table tbody tr td:first-child').allInnerTexts())
    expect(shownRevisions.map((s) => Number(s.replace(/\D/g, '')))).toEqual(revisions)

    await page.getByRole('button', { name: /^(Resources|리소스)$/ }).first().click()
    await fits(page, 'helm-resources-pager', 'main table tbody tr')
    const shownResources = await readEveryPage(page, 'helm-resources-pager', () =>
      page.locator('main table tbody tr').evaluateAll((rows) => rows.map((r) => `${(r as HTMLTableRowElement).cells[0].innerText.trim()}/${(r as HTMLTableRowElement).cells[2].innerText.trim()}`)))
    expect(shownResources.sort()).toEqual(resources)
  })

  // the pods are stood in: more than the 500 shown, so the notice is above the rows
  test('Advanced Search: over 500 results, the rows of a page end inside their box', async ({ page }) => {
    const items = Array.from({ length: 600 }, (_, i) => ({ metadata: { name: `e2e-fit-${i}`, namespace: 'default', creationTimestamp: '2026-01-01T00:00:00Z' } }))
    await page.route((u) => u.pathname === '/api/v1/cluster/resources', (route) => route.fulfill({ json: { apiVersion: 'v1', kind: 'PodList', items } }))
    await page.addInitScript(() => localStorage.setItem('advanced-search-resources', '["pods"]'))
    await page.goto('/cluster/search?cluster=self')
    await page.locator('.monaco-editor').first().click()
    await page.keyboard.type('true')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('search-page-info')).toContainText('of 500', { timeout: 30_000 })
    // a few heights, so the room left over under the last row differs
    for (const height of [900, 913, 926, 939]) {
      await page.setViewportSize({ width: 1440, height })
      await expect.poll(() => page.locator('[data-search-box]').evaluate((box) => ({
        over: box.scrollHeight - box.clientHeight,
        more: box.querySelectorAll('tbody tr').length > 1,
        pager: document.querySelector('[data-testid="search-pager"]')!.getBoundingClientRect().bottom <= window.innerHeight,
      })), { message: `rows inside their box at ${height}` }).toEqual({ over: 0, more: true, pager: true })
    }
  })

  test('Monitoring: the Nodes and Pods tabs fit their rows and footer to the screen', async ({ page, request }) => {
    const h = await headers(request)
    const nodes = await request.get('/api/v1/cluster/metrics/nodes?cluster=default', { headers: h })
    test.skip(!nodes.ok() || ((await nodes.json()) as unknown[]).length === 0, `no node metrics on cluster default (${nodes.status()})`)

    await page.goto('/monitoring?cluster=default')
    await fits(page, 'monitoring-node-pager', '[data-testid="monitoring-node"]')

    await page.getByRole('button', { name: /pod resources|pod 리소스/i }).first().click()
    await page.getByTestId('monitoring-namespace').click()
    await page.getByTestId('monitoring-namespace-opt-kube-system').click()
    await fits(page, 'monitoring-pod-pager', '[data-testid="monitoring-pod-row"]')
    const [picker, search] = await Promise.all([page.getByTestId('monitoring-namespace').boundingBox(), page.locator('.field-box').filter({ has: page.getByTestId('monitoring-pod-search') }).boundingBox()])
    expect({ top: picker?.y, height: picker?.height }, 'one row, one height').toEqual({ top: search?.y, height: search?.height })
    // Fit measures each row (useAdaptiveRowsPerPage rowsThatFit: a long pod name wraps to two lines), so with a next page
    // the rows end inside the box and the room left under the last one would not hold one more at the height of the
    // tallest drawn
    const range = await pagerRange(page, 'monitoring-pod-pager')
    test.skip(range.end >= range.total, `kube-system on cluster default fits one page (${range.total} pods): no next page whose fit to read`)
    const { left, tallest } = await page.locator('[data-testid="monitoring-pod-row"]').evaluateAll((rows) => {
      const box = (rows[0] as HTMLElement).closest('table')!.parentElement!
      const bottom = box.getBoundingClientRect().top + box.clientHeight
      return { left: bottom - rows[rows.length - 1].getBoundingClientRect().bottom, tallest: Math.max(...rows.map((r) => r.getBoundingClientRect().height)) }
    })
    expect(left, 'the last row of a fitted page ends inside its box').toBeGreaterThanOrEqual(-0.5)
    expect(left, 'room left under the last row of a fitted page').toBeLessThan(tallest + 1)
  })

  test('Alerts: with Fit the first page holds the rows that end inside the table, each as tall as its text', async ({ page }) => {
    // the inbox stood in: a short first row, then names that wrap to a second line with a summary under them
    const at = new Date(Date.now() - 10 * 60_000).toISOString()
    const item = (i: number) => ({
      id: `e2e-fit-${i}`, cluster: 'self', fingerprint: `e2e-fit-fp-${i}`, severity: 'info', namespace: 'default',
      alertname: i === 0 ? 'E2EFitShort' : `E2EFitInboxAlertNamedLongEnoughToWrapOntoASecondLineOfTheAlertColumn${i}`,
      labels: { alertname: `E2EFit${i}`, severity: 'info' }, summary: i === 0 ? '' : `fit inbox ${i}`, status: 'firing',
      starts_at: at, resolved_at: null, first_received_at: at, last_received_at: at, received_count: 1, acknowledged: false,
      acked_by: '', acked_at: null, assignee: '', done: false, done_by: '', done_at: null, investigation: null,
    })
    const all = Array.from({ length: 60 }, (_, i) => item(i))
    await page.route((u) => u.pathname === '/api/v1/alerts/inbox', async (route) => {
      const u = new URL(route.request().url())
      const offset = Number(u.searchParams.get('offset') ?? 0)
      const limit = Number(u.searchParams.get('limit') ?? 50)
      await route.fulfill({ json: { items: all.slice(offset, offset + limit), total: all.length, counts: { firing: all.length, stale: 0, resolved: 0 }, stale_hours: 24, severities: ['info'] } })
    })
    // Alertmanager's answer stood in too, after the rows: the line it puts under a status makes a one-line row taller
    await page.route((u) => u.pathname === '/api/v1/alertstore/alerts', async (route) => {
      await new Promise((answer) => setTimeout(answer, 500))
      await route.fulfill({ json: { alerts: [], total: 0, truncated: false } })
    })
    // the rows drawn in each painted frame
    await page.addInitScript(() => {
      const w = window as unknown as { __rows: number[] }
      w.__rows = []
      const tick = () => {
        const rows = document.querySelectorAll('tr[data-testid^="alert-row-"]').length
        if (rows) w.__rows.push(rows)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await page.goto('/alerts?cluster=self')
    await expect(page.getByTestId('alert-inbox-table').or(page.getByTestId('alert-inbox-disabled')).first()).toBeVisible({ timeout: 20_000 })
    test.skip(await page.getByTestId('alert-inbox-disabled').isVisible(), 'alert investigation is off on this install: no inbox')
    await expect(page.locator('tr[data-testid^="alert-row-"]').first()).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(1500)

    const geometry = await page.getByTestId('alert-inbox-table').evaluate((table) => {
      const box = table.parentElement as HTMLElement
      const top = box.getBoundingClientRect().top + box.clientTop
      const rows = [...table.querySelectorAll('tr[data-testid^="alert-row-"]')].map((r) => r.getBoundingClientRect())
      return {
        room: box.clientHeight,
        bottoms: rows.map((r) => r.bottom - top),
        heights: rows.map((r) => r.height),
        scrolls: box.scrollHeight - box.clientHeight,
      }
    })
    const range = await pagerRange(page, 'list-pager')
    expect(new Set(geometry.heights.map(Math.round)).size, 'rows of different heights').toBeGreaterThan(1)
    expect(geometry.bottoms.filter((b) => b > geometry.room + 0.5), `rows ending below the table's box of ${geometry.room}px`).toEqual([])
    expect(geometry.scrolls, 'the table\'s box does not scroll').toBeLessThanOrEqual(1)
    expect(geometry.room - geometry.bottoms[geometry.bottoms.length - 1], 'room left under the last row, less than a row').toBeLessThan(Math.max(...geometry.heights))
    expect({ start: range.start, end: range.end }, 'the footer\'s range is the rows drawn').toEqual({ start: 1, end: geometry.bottoms.length })
    const frames = await page.evaluate(() => (window as unknown as { __rows: number[] }).__rows)
    expect([...new Set(frames)], 'row counts painted from the first frame with rows').toEqual([geometry.bottoms.length])
  })

  // The detail drawer open on a screen 1348 px wide or more moves the floating chat button to the drawer's left, over
  // the footer's rows-per-page choice and range rather than its page buttons: none of the footer's buttons or fields
  // is under it there either.
  test('Namespaces with the detail drawer open: no footer button or field under the floating chat button', async ({ page }) => {
    for (const width of [1348, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/cluster/namespaces?cluster=self&detail=Namespace/kube-system')
      await expect(page.locator('[data-testid="resource-drawer"]').last()).toContainText('kube-system', { timeout: 20_000 })
      await expect(page.getByTestId('list-pager'), `${width}: the footer says what it shows`).toContainText(/Showing \d+-\d+ of \d+/, { timeout: 20_000 })
      const chat = page.getByTestId('floating-chat-toggle')
      // the button left of the drawer (right-[756px]) once its move has ended
      await expect.poll(async () => {
        const b = await chat.boundingBox()
        return b ? Math.round(width - b.x - b.width) : null
      }, { timeout: 5_000, message: `${width}: the button left of the drawer` }).toBe(756)
      expect(await underChatButton(page, 'list-pager'), `${width}×900`).toEqual([])
    }
  })

  // Advanced Search's results end the page with page buttons of their own, which sat under the floating chat button
  // on a screen narrower than the page's 1 200 px: they keep the list footer's room from it.
  test('Advanced Search: no page button under the floating chat button at 1280×800, 1440×900 and 1920×1080', async ({ page }) => {
    const chat = page.getByTestId('floating-chat-toggle')
    for (const size of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
      const at = `${size.width}×${size.height}`
      await page.setViewportSize(size)
      await page.goto('/cluster/search?cluster=self')
      const editor = page.locator('.monaco-editor').first()
      await expect(editor, `${at}: the expression box`).toBeVisible({ timeout: 20_000 })
      await editor.click()
      await page.keyboard.type('true')
      await expect(page.getByTestId('search-page-info'), `${at}: the results' footer`).toHaveText(/^Showing 1-\d+ of \d+/, { timeout: 30_000 })
      await expect(chat, `${at}: the chat button shows`).toHaveAttribute('aria-hidden', 'false')
      expect(await coveredByChatButton(page, 'search-pager'), `Advanced Search footer at ${at}`).toEqual([])
    }
  })
})

test.describe('Lists in a narrow window', () => {
  for (const path of ['/configuration/configmaps?cluster=self', '/cost?cluster=default']) {
    test(`at 390x844 the list's card keeps room for rows: ${path}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(path)
      const card = page.locator('[data-list-card]').first()
      await expect(card.locator('tbody tr').first()).toBeVisible({ timeout: 30_000 })
      await expect.poll(async () => (await card.boundingBox())!.height).toBeGreaterThanOrEqual(320)
      // rows that end inside the box they scroll in
      await expect.poll(() => card.evaluate((c) => {
        const box = c.querySelector('table')!.parentElement!.getBoundingClientRect()
        return [...c.querySelectorAll('tbody tr:not([aria-hidden="true"])')].filter((r) => r.getBoundingClientRect().bottom <= box.bottom + 1).length
      })).toBeGreaterThanOrEqual(2)
    })
  }
  for (const size of [{ width: 390, height: 844 }, { width: 720, height: 450 }]) {
    test(`at ${size.width}x${size.height} the results of Advanced Search keep room for rows`, async ({ page }) => {
      await page.setViewportSize(size)
      await page.goto('/cluster/search?cluster=self')
      const editor = page.locator('.monaco-editor').first()
      await expect(editor).toBeVisible({ timeout: 20_000 })
      await editor.click()
      await page.keyboard.type('true')
      await expect(page.getByTestId('search-page-info')).toHaveText(/^Showing 1-\d+ of \d+/, { timeout: 30_000 })
      await expect.poll(() => page.getByTestId('search-page-info').evaluate(() => {
        const table = [...document.querySelectorAll('[data-list-card] table')].pop()
        const box = table?.parentElement?.getBoundingClientRect()
        return box ? [...table!.querySelectorAll('tbody tr')].filter((r) => r.getBoundingClientRect().bottom <= box.bottom + 1).length : 0
      })).toBeGreaterThanOrEqual(2)
    })
  }
  test('a list inside a card of its own stays inside that card in a short window (Monitoring)', async ({ page, request }) => {
    const h = await headers(request)
    const nodes = await request.get('/api/v1/cluster/metrics/nodes?cluster=default', { headers: h })
    test.skip(!nodes.ok() || ((await nodes.json()) as unknown[]).length === 0, `no node metrics on cluster default (${nodes.status()})`)
    await page.setViewportSize({ width: 720, height: 450 })
    await page.goto('/monitoring?cluster=default')
    await expect(page.getByTestId('monitoring-node').first()).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => page.locator('[data-list-card]').evaluate((c) => Math.round(c.getBoundingClientRect().bottom - c.closest('.card')!.getBoundingClientRect().bottom))).toBeLessThanOrEqual(0)
    // a narrow window with height to spare: the list fills it instead of stopping at its least height
    await page.setViewportSize({ width: 720, height: 900 })
    await expect.poll(async () => (await page.locator('[data-list-card]').boundingBox())!.height).toBeGreaterThan(400)
  })

  for (const [name, path, rows, width, height] of [
    ['Timeline', '/timeline?cluster=self', false, 720, 450],
    ['Teams', '/admin/organizations', true, 720, 450],
    ['Investigations', '/admin/investigations', false, 720, 450],
    ['Session Recordings', '/admin/session-recordings', false, 390, 600],
  ] as const) {
    test(`at ${width}x${height} the list of ${name} keeps its height`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.goto(path)
      const card = page.locator('[data-list-card]').first()
      await expect(card).toBeVisible({ timeout: 30_000 })
      // the box the list scrolls in: the table's, else the card's first
      await expect.poll(() => card.evaluate((c) => (c.querySelector('table')?.parentElement ?? c.firstElementChild)!.getBoundingClientRect().height)).toBeGreaterThanOrEqual(150)
      if (rows) await expect.poll(() => card.evaluate((c) => {
        const box = c.querySelector('table')!.parentElement!.getBoundingClientRect()
        return [...c.querySelectorAll('tbody tr:not([aria-hidden="true"])')].filter((r) => r.getBoundingClientRect().bottom <= box.bottom + 1).length
      })).toBeGreaterThanOrEqual(1)
    })
  }
})
