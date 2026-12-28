import { test, expect, type Page, type Route } from '@playwright/test'
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, dropPerson, login, makePerson, moduleOff, openAs, stamp, type Person,
} from './dashboards-crud-support'

// "Make it with the AI" on the new-dashboard screen (AI-D1). Every AI request is a stand-in: the dashboard-draft stream,
// the approval read and its rejection, and the session read for the usage. The spec checks that the box sits above the
// tabs, that an example only fills it, that the draft shows a plan, a preview link and the usage, that "Put into the
// editor" rejects the card and never approves it, that Undo takes the draft out, that the Save dialog is where it is
// saved, and that on every case the AI requests the page made are exactly those the stand-ins answered (none to
// chat, floating-chat or approve). The session the page makes and the dashboard it saves are the install's own and are
// deleted at the end.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER; it skips with the reason otherwise.

const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const DRAFT = /\/api\/v1\/ai\/sessions\/[^/]+\/dashboard-draft(\?|$)/
const APPROVAL = /\/api\/v1\/ai\/tool-approvals\/00000000-e2e-draft-000\d(\?|$)/
const REJECT = /\/api\/v1\/ai\/tool-approvals\/[^/]+\/reject(\?|$)/
const APPROVE = /\/api\/v1\/ai\/tool-approvals\/[^/]+\/approve(\?|$)/
const SESSION = /\/api\/v1\/sessions\/[0-9a-f-]{36}(\?|$)/
const CARD = '00000000-e2e-draft-0001'
const SIZES = [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 1024, height: 768 }]

const sse = (events: object[]) => `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`
const PLAN = {
  tool: 'dashboards_create', title: 'E2E draft', name: 'e2e-draft', cluster: CLUSTER, time: { from: 'now-6h', to: 'now' }, variables: [], schema: [], problems: 0, checked: { ok: 2 },
  panels: [
    { id: 'up', title: 'Targets up', kind: 'stat', queries: [{ ref_id: 'A', store: 'prometheus', expr: 'sum(up)', check: 'ok', series: 1, message: '' }] },
    { id: 'rate', title: 'Up over time', kind: 'timeseries', queries: [{ ref_id: 'A', store: 'prometheus', expr: 'sum(up)', check: 'ok', series: 1, message: '' }] },
  ],
}
const stream = (extra: object[] = [], card = true) => sse([
  { model_info: { provider: 'stub', model: 'stub-model', role: 'chat' } },
  { function: 'prometheus_metrics', args: {}, call_id: 1 },
  { function_result: 'prometheus_metrics', result: '{"items":["up"]}', is_json: true, call_id: 1 },
  { function: 'dashboards_create', args: { dashboard: 'doc' }, call_id: 2 },
  ...(card ? [{ approval_required: CARD, function: 'dashboards_create', call_id: 2, cluster: CLUSTER, expires_at: new Date(Date.now() + 600_000).toISOString() }] : []),
  { function_result: 'dashboards_create', result: 'waiting', plan: PLAN, call_id: 2 },
  { content: 'A two panel dashboard of the targets that are up. ' },
  { content: 'It waits for you to put it into the editor.' },
  ...extra,
])

function docFor(run: string) {
  const query = (id: string) => [{ refId: 'A', store: 'prometheus', expr: 'sum(up)', legend: id }]
  return {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { name: `e2e-draft-${run}`, title: `E2E draft ${run}`, scope: { cluster: '' } },
    spec: {
      time: { from: 'now-6h', to: 'now' },
      panels: { up: { kind: 'stat', title: 'Targets up', queries: query('up') }, rate: { kind: 'timeseries', title: 'Up over time', queries: query('rate') } },
      layout: { items: [{ panel: 'up', x: 0, y: 0, w: 12, h: 6 }, { panel: 'rate', x: 12, y: 0, w: 12, h: 6 }] },
    },
  }
}

test.describe('new dashboard: Make it with the AI', () => {
  let admin = ''
  let skip = ''
  let reader: Person | undefined
  const made = new Made()
  const run = `e2edash${stamp()}`
  const sessions: string[] = []

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    reader = await makePerson(request, admin, 'draft-read', 'Read')
  })
  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    for (const id of sessions) await request.delete(`/api/v1/sessions/${id}`, { headers: bearer(admin), failOnStatusCode: false })
    await dropPerson(request, admin, reader)
  })
  test.beforeEach(() => test.skip(!!skip, skip))

  // what the page asked of the AI: every request under /api/v1/ai/ against the ones a stand-in answered
  async function watch(page: Page, o: { ai?: boolean; draft?: (route: Route, n: number) => Promise<void> | void } = {}) {
    const seen: string[] = []
    const answered: string[] = []
    const calls = { draft: 0, bodies: [] as any[], headers: [] as string[], rejects: [] as any[], saved: 0 }
    await page.addInitScript(() => {
      ;(window as any).__draftEvents = 0
      window.addEventListener('kubeast:floating-chat-draft', () => { (window as any).__draftEvents++ })
    })
    page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/v1/ai/')) seen.push(`${r.method()} ${new URL(r.url()).pathname}`) })
    page.on('response', async (r) => {
      const url = new URL(r.url())
      if (r.request().method() === 'POST' && url.pathname === '/api/v1/sessions') { try { sessions.push((await r.json()).id) } catch { /* not a session */ } }
      if (r.request().method() === 'POST' && url.pathname === '/api/v1/dashboards/') {
        calls.saved++
        try { made.track((await r.json()).dashboard.metadata.id, admin) } catch { /* a refused save */ }
      }
    })
    await page.route(FEATURES, async (route) => {
      const res = await route.fetch()
      const f = await res.json()
      await route.fulfill({ response: res, json: { ...f, ai: { ...(f.ai ?? {}), enabled: o.ai !== false } } })
    })
    const stub = async (re: RegExp, route: Route, fulfil: () => Promise<void> | void) => { answered.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`); await fulfil() }
    await page.route(DRAFT, (route) => stub(DRAFT, route, async () => {
      calls.draft++
      calls.bodies.push(route.request().postDataJSON())
      calls.headers.push(route.request().headers()['x-cluster-name'] ?? '')
      if (o.draft) return o.draft(route, calls.draft)
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: stream() })
    }))
    await page.route(APPROVAL, (route) => stub(APPROVAL, route, () => route.fulfill({ json: {
      id: CARD, session_id: 's', cluster: CLUSTER, tool: 'dashboards_create', status: 'pending', result: null, created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 600_000).toISOString(), decided_at: null, args: { dashboard: docFor(run), visibility: 'private' },
    } })))
    await page.route(REJECT, (route) => stub(REJECT, route, () => { calls.rejects.push(route.request().postDataJSON()); return route.fulfill({ json: { id: CARD, status: 'rejected' } }) }))
    await page.route(APPROVE, (route) => route.abort())
    await page.route(SESSION, (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      return route.fulfill({ json: { id: 'stub', title: 'stub', messages: [
        { id: 1, role: 'user', content: 'q' },
        { id: 2, role: 'assistant', content: 'a', usage: { prompt_tokens: 12345, completion_tokens: 1234, model_calls: 6, model: 'stub-model' } },
      ] } })
    })
    const check = async () => {
      expect(seen.filter((s) => /\/(chat|floating-chat)$/.test(s)), 'no chat or floating-chat request').toEqual([])
      expect(seen.filter((s) => /\/approve$/.test(s)), 'no approve request').toEqual([])
      expect(seen.length, `AI requests ${JSON.stringify(seen)} against ${JSON.stringify(answered)} (MISMATCH)`).toBe(answered.length)
      expect(await page.evaluate(() => (window as any).__draftEvents)).toBe(0)
    }
    return { seen, answered, calls, check }
  }

  const openNew = (page: Page) => page.goto(`/dashboards/new?cluster=${CLUSTER}`)
  const box = (page: Page) => page.getByTestId('ai-draft')

  test('1 · the box is above the tabs on every size, and nothing is asked', async ({ page }, info) => {
    const w = await watch(page)
    const shots: Record<string, unknown> = {}
    for (const size of SIZES) {
      await page.setViewportSize(size)
      await openNew(page)
      await expect(box(page)).toBeVisible({ timeout: 20_000 })
      const b = await box(page).boundingBox()
      const t = await page.getByRole('tablist').boundingBox()
      expect(b!.y + b!.height).toBeLessThanOrEqual(t!.y + 0.5)
      // an example is a chip that may wrap to a second line (at least 28.8 high, min-h-8); every other control is SEED's small button, 32.4 high; none leaves the box
      for (const control of await box(page).locator('button').all()) {
        const c = (await control.boundingBox())!
        if ((await control.getAttribute('data-testid'))?.startsWith('ai-draft-example-')) {
          // two lines of its own line height, with its padding and border
          const two = await control.evaluate((e) => {
            const s = getComputedStyle(e)
            return [s.paddingTop, s.paddingBottom, s.borderTopWidth, s.borderBottomWidth].reduce((sum, v) => sum + parseFloat(v), 2 * parseFloat(s.lineHeight))
          })
          expect(c.height).toBeGreaterThanOrEqual(28.3)
          expect(c.height).toBeLessThanOrEqual(Math.max(two, 28.8) + 1)
          expect(await control.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1)
        }
        else expect(c.height).toBeCloseTo(32.4, 0)
        expect(c.x + c.width).toBeLessThanOrEqual(b!.x + b!.width + 0.5)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      shots[`${size.width}x${size.height}`] = { box: b, tablist: t }
    }
    await info.attach('boxes.json', { body: JSON.stringify(shots, null, 1), contentType: 'application/json' })
    expect(w.seen).toEqual([])
    await w.check()
  })

  test('2 · an example fills the box and asks nothing', async ({ page }) => {
    const w = await watch(page)
    await openNew(page)
    for (const k of ['a', 'b', 'c']) {
      await expect(page.getByTestId('ai-draft-run')).toBeDisabled()
      await page.getByTestId(`ai-draft-example-${k}`).click()
      const text = await page.getByTestId(`ai-draft-example-${k}`).innerText()
      await expect(page.getByTestId('ai-draft-text')).toHaveValue(text)
      await expect(page.getByTestId('ai-draft-text')).toBeFocused()
      await page.getByTestId('ai-draft-text').fill('')
    }
    expect(w.seen).toEqual([])
    await w.check()
  })

  test('3 to 6 · a draft shows its plan, preview and usage; Put into the editor rejects the card; Undo; save is the approval', async ({ page }) => {
    const w = await watch(page)
    await openNew(page)
    await page.getByTestId('ai-draft-example-a').click()
    await page.getByTestId('ai-draft-run').click()
    await expect(page.getByTestId('ai-draft-say')).toContainText('two panel dashboard', { timeout: 30_000 })
    expect(w.calls.draft).toBe(1)
    expect(Object.keys(w.calls.bodies[0])).toEqual(['message'])
    expect(w.calls.headers[0]).toBe(CLUSTER)
    // beside the preview of the card the plan is folded: a press on its line opens it
    const plan = page.getByTestId('ai-draft-plan')
    await expect(plan).not.toHaveAttribute('open')
    await expect(plan.getByText('Targets up')).toBeHidden()
    await plan.locator(':scope > summary').click()
    await expect(plan.getByText('Targets up')).toBeVisible()
    const preview = page.getByTestId('ai-draft-preview')
    await expect(preview).toHaveAttribute('href', `/dashboards/preview/${CARD}`)
    await expect(preview).toHaveAttribute('target', '_blank')
    await expect(page.getByTestId('ai-draft-usage')).toContainText('12,345')
    await expect(page.getByTestId('ai-draft-usage')).toContainText('1,234')
    expect(w.calls.saved, 'nothing is saved before the editor saves').toBe(0)

    await page.getByTestId('ai-draft-use').click()
    await expect(page.getByTestId('editor-tab-layout')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('editor-undo')).toHaveAttribute('data-by', 'ai')
    await expect(page.getByTestId('ai-draft')).toHaveCount(0)
    await expect(page.getByTestId('ai-draft-loaded')).toBeVisible()
    await expect(page.getByTestId('editor-state')).toContainText(/\S/)
    expect(w.calls.rejects).toHaveLength(1)

    await page.getByTestId('editor-undo').click()
    await expect(page.getByTestId('ai-draft')).toBeVisible()

    // the draft goes in again: the same card document, and the save dialog is where it is approved. Undo takes the box out and it is drawn again with nothing in it, so Make a draft waits for words
    await expect(page.getByTestId('ai-draft-run')).toBeDisabled()
    await page.getByTestId('ai-draft-text').fill('make it again')
    await page.getByTestId('ai-draft-run').click()
    await expect(page.getByTestId('ai-draft-use')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('ai-draft-use').click()
    await page.getByTestId('editor-save').click()
    await expect(page.getByTestId('save-ai-draft')).toBeVisible()
    await expect(page.getByTestId('editor-message')).toHaveValue(/00000000/)
    await page.getByTestId('editor-save-confirm').click()
    await expect(page).toHaveURL(/\/dashboards\/[0-9a-f-]{36}/, { timeout: 30_000 })
    expect(w.calls.saved).toBe(1)
    await w.check()
  })

  test('7 · making it again goes to the same session', async ({ page }) => {
    const w = await watch(page)
    await openNew(page)
    await page.getByTestId('ai-draft-example-b').click()
    await page.getByTestId('ai-draft-run').click()
    await expect(page.getByTestId('ai-draft-use')).toBeVisible({ timeout: 30_000 })
    // the card empties the box once; the next words are what to change
    await expect(page.getByTestId('ai-draft-text')).toHaveValue('')
    await page.getByTestId('ai-draft-text').fill('leave the memory panel out')
    await page.getByTestId('ai-draft-run').click()
    await expect.poll(() => w.calls.draft, { timeout: 30_000 }).toBe(2)
    expect(sessions.length).toBeGreaterThan(0)
    await w.check()
  })

  for (const [status, detail] of [[403, 'permission required: ai.tool.dashboards_create'], [503, 'no model is set up'], [409, 'AI_WRITE_APPROVAL is off'], [404, 'the dashboards module is off']] as const) {
    test(`8 · a ${status} answer is said and the text stays`, async ({ page }) => {
      const w = await watch(page, { draft: (route) => route.fulfill({ status, json: { detail } }) })
      await openNew(page)
      await page.getByTestId('ai-draft-text').fill('nodes')
      await page.getByTestId('ai-draft-run').click()
      await expect(page.getByTestId('ai-draft-failed')).toContainText(detail, { timeout: 30_000 })
      // the first line is in words; the server text is only in the folded details
      await expect(page.getByTestId('ai-draft-failed').locator('p').first()).not.toContainText(detail)
      await expect(page.getByTestId('ai-draft-failed-detail')).toContainText(detail)
      await expect(page.getByTestId('ai-draft-text')).toHaveValue('nodes')
      await expect(page.getByTestId('ai-draft-plan')).toHaveCount(0)
      await w.check()
    })
  }

  test('8 · an error event in the stream is said', async ({ page }) => {
    const w = await watch(page, { draft: (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse([{ error: 'the model failed' }]) }) })
    await openNew(page)
    await page.getByTestId('ai-draft-text').fill('nodes')
    await page.getByTestId('ai-draft-run').click()
    await expect(page.getByTestId('ai-draft-failed')).toContainText('the model failed', { timeout: 30_000 })
    await w.check()
  })

  test('9 · an answer with no card has no Put into the editor button', async ({ page }) => {
    const w = await watch(page, { draft: (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: stream([], false) }) })
    await openNew(page)
    await page.getByTestId('ai-draft-text').fill('nodes')
    await page.getByTestId('ai-draft-run').click()
    await expect(page.getByTestId('ai-draft-plan')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('ai-draft-use')).toHaveCount(0)
    await w.check()
  })

  test('10 · with the AI off, or for a Read account, there is no box and no AI request', async ({ page, browser }) => {
    const off = await watch(page, { ai: false })
    await openNew(page)
    await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
    await expect(box(page)).toHaveCount(0)
    expect(off.seen).toEqual([])
    const { context, page: readPage } = await openAs(browser, reader!)
    try {
      const asked: string[] = []
      readPage.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/v1/ai/')) asked.push(r.url()) })
      await readPage.goto(`/dashboards/new?cluster=${CLUSTER}`)
      await expect(readPage.getByTestId('ai-draft')).toHaveCount(0)
      expect(asked).toEqual([])
    } finally {
      await context.close()
    }
  })

  test('11 and 12 · the empty view links to the box, and Coverage fills it', async ({ page, request }) => {
    const w = await watch(page)
    // the service saves no dashboard with no panel, so an empty view is reached one way: Edit on the view, then every panel deleted
    const made1 = await made.dashboard(request, admin, { ...docFor(`${run}v`), metadata: { name: `e2e-draft-${run}v`, title: `E2E draft ${run} empty`, scope: { cluster: CLUSTER } } }, 'private')
    await page.goto(`/dashboards/${made1.dashboard.metadata.id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('view-ai-draft-link')).toHaveCount(0)
    await page.getByTestId('dashboard-edit').click()
    const del = page.getByTestId('layout-delete')
    await expect(del).toHaveCount(2, { timeout: 20_000 })
    for (const left of [2, 1]) {
      await expect(del).toHaveCount(left)
      await del.first().click()
      await page.getByTestId('confirm-dialog-ok').click()
    }
    await expect(del).toHaveCount(0)
    await expect(page.getByTestId('ai-starters')).toHaveCount(0)
    await page.getByTestId('view-ai-draft-link').click()
    await expect(page).toHaveURL(/\/edit/)
    await expect(page.getByTestId('ai-draft')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('ai-draft-text')).toBeFocused()
    // the live edit's deletions came along: the editor holds no panel, while the saved dashboard still has both
    await expect(page.getByTestId('layout-box')).toHaveCount(0)
    await expect(page.getByTestId('editor-state')).toContainText('Changes not saved yet.')
    await page.goto(`/coverage?cluster=${CLUSTER}`)
    const button = page.locator('[data-testid^="coverage-ai-"]').first()
    if (await button.count()) {
      await button.click()
      await expect(page).toHaveURL(/\/dashboards\/new$/)
      await expect(page.getByTestId('ai-draft-text')).not.toHaveValue('')
    }
    expect(w.seen).toEqual([])
    await w.check()
  })

  test('13 · Continue in AI Chat opens that session and sends nothing', async ({ page }) => {
    const w = await watch(page)
    await openNew(page)
    await page.getByTestId('ai-draft-text').fill('nodes')
    await page.getByTestId('ai-draft-run').click()
    await expect(page.getByTestId('ai-draft-continue')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('ai-draft-continue').click()
    await expect(page).toHaveURL(/\/ai-chat/)
    // AI Chat's own page reads its lists from /api/v1/ai/, so only the sends are held to zero here
    expect(w.seen.filter((s) => /\/(chat|floating-chat|approve)$/.test(s))).toEqual([])
  })

  const SCREEN_ASSIST = /\/api\/v1\/ai\/screen-assist(\?|$)/
  const openMenu = async (page: Page) => {
    await page.getByTestId('panel-menu').first().click({ timeout: 20_000 })
    await expect(page.getByTestId('panel-menu-list')).toBeVisible()
  }

  test('14 · a panel editor chip makes one screen-assist explain_panel request with the chip text and opens no chat', async ({ page, request }) => {
    const w = await watch(page)
    const bodies: any[] = []
    await page.route(SCREEN_ASSIST, (route) => {
      w.answered.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: { say: 'The highest series is up.', actions: [], ask: [], dropped: [], tries: 0 } })
    })
    const made1 = await made.dashboard(request, admin, { ...docFor(`${run}p`), metadata: { name: `e2e-draft-${run}p`, title: `E2E draft ${run} panel`, scope: { cluster: CLUSTER } } }, 'private')
    await page.goto(`/dashboards/${made1.dashboard.metadata.id}?cluster=${CLUSTER}`)
    await openMenu(page)
    await page.getByTestId('panel-menu-edit').click()
    await expect(page.getByTestId('panel-editor')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('ai-panel-q-d')).toHaveCount(0)
    const chip = page.getByTestId('ai-panel-q-a')
    const text = (await chip.textContent()) ?? ''
    await chip.click()
    await expect(page.getByTestId('ai-explanation')).toContainText('highest series', { timeout: 30_000 })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ task: 'explain_panel', text })
    expect(w.seen.filter((s) => /\/screen-assist$/.test(s))).toHaveLength(1)
    await w.check()
  })

  test('15 · an alert draft goes to the AI Chat input box and sends nothing', async ({ page, request }) => {
    const w = await watch(page)
    const made2 = await made.dashboard(request, admin, { ...docFor(`${run}a`), metadata: { name: `e2e-draft-${run}a`, title: `E2E draft ${run} alert`, scope: { cluster: CLUSTER } } }, 'private')
    await page.goto(`/dashboards/${made2.dashboard.metadata.id}?cluster=${CLUSTER}`)
    await openMenu(page)
    // the menu line is drawn after the sources and the cluster's CRD list are read, so it is waited for, not counted once. It is
    // missing for a reason the cluster gives: the PrometheusRule kind, which the CRD list says (a missing kind is a failure of the test machine, not a skip)
    const crds = await request.get('/api/v1/cluster/crds', { params: { cluster: CLUSTER }, headers: bearer(admin) })
    expect(crds.ok(), `CRD list: ${crds.status()}`).toBeTruthy()
    const hasRuleKind = ((await crds.json()) as Array<{ group?: string; kind?: string }>).some((c) => c.group === 'monitoring.coreos.com' && c.kind === 'PrometheusRule')
    expect(hasRuleKind, `cluster ${CLUSTER} has no PrometheusRule CRD (monitoring.coreos.com): the test machine needs it for the alert rule draft`).toBe(true)
    const item = page.getByTestId('panel-menu-rule-draft')
    await item.waitFor({ state: 'visible', timeout: 20_000 })
    await item.click()
    // the rule is made only once the form is whole: the dialog asks for the number the query is held against
    await expect(page.getByTestId('rule-to-chat')).toHaveText('Apply in AI Chat')
    await expect(page.getByTestId('rule-to-chat')).toBeDisabled()
    await page.getByTestId('rule-threshold').fill('1')
    await expect(page.getByTestId('rule-to-chat')).toBeEnabled()
    await page.getByTestId('rule-to-chat').click()
    await expect(page).toHaveURL(/\/ai-chat/)
    await expect(page.getByTestId('chat-input')).toHaveValue(/PrometheusRule/)
    expect(w.seen.filter((s) => /\/(chat|floating-chat|approve)$/.test(s))).toEqual([])
  })
})
