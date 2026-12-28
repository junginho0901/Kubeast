import { test, expect, type Page } from '@playwright/test'
import { expectQuery, setQuery } from './helpers/queryBox'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// Explore (/explore) and the stores a cluster offers: the store picker shows only with more than one store to pick,
// an address naming a store the cluster lacks gets the quiet "store missing" block (with a button for each store there
// is, and no query box, no Run, no read), and with no store at all it says there is nothing to explore and offers none.
// The AI under the query box ("Write the query", "Fix with AI") makes one request each, when pressed, puts the query it
// gets in the box and runs it as a press of Run would (useAnswerRun.ts), saves nothing, and can be undone; it is not
// drawn where the AI is off.
//
// The stores and the AI switch are stood in on the features and Prometheus status answers, and the model's answer on
// POST /api/v1/ai/screen-assist, so the spec needs no model and spends no tokens. "Write the query" first reads the metric names from the cluster's Prometheus for the model's
// request, so the "Write the query" test is best run on a cluster whose Prometheus answers.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER (else E2E_CLICKPATH_CLUSTER, else "default"); it
// skips with the reason otherwise.

const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const PROM_STATUS = /\/api\/v1\/cluster\/prometheus\/status(\?|$)/
const SCREEN_ASSIST = /\/api\/v1\/ai\/screen-assist(\?|$)/
const RANGE = /\/prometheus\/query_range/

interface Has { metrics: boolean; logs: boolean; traces: boolean; ai?: boolean }

async function standIn(page: Page, has: Has): Promise<void> {
  await page.route(FEATURES, async (route) => {
    const res = await route.fetch()
    const f = await res.json()
    await route.fulfill({
      response: res,
      json: {
        ...f,
        prometheus: { ...(f.prometheus ?? {}), enabled: has.metrics },
        logSearch: has.logs ? { ...(f.logSearch ?? {}), enabled: true, clusters: [CLUSTER], backend: 'loki' } : { enabled: false, clusters: [] },
        traceStore: has.traces ? { ...(f.traceStore ?? {}), enabled: true, clusters: [CLUSTER], backend: 'tempo' } : { enabled: false, clusters: [] },
        ...(has.ai === undefined ? {} : { ai: { ...(f.ai ?? {}), enabled: has.ai } }),
      },
    })
  })
  await page.route(PROM_STATUS, (route) => route.fulfill({ json: { available: has.metrics, source: has.metrics ? 'proxy' : 'none' } }))
}

const explore = (extra: Record<string, string> = {}) =>
  `/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus', kind: 'timeseries', from: 'now-1h', to: 'now', ...extra })}`

/** The queries of the range reads the page sends, in order. */
function rangeReads(page: Page): string[] {
  const out: string[] = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (RANGE.test(u.pathname)) out.push(u.searchParams.get('query') ?? '')
  })
  return out
}

/** The page ran `expr` and nothing else: the reads, the address and the line over the result say so. */
async function expectRan(page: Page, reads: string[], expr: string): Promise<void> {
  await expect(page.getByTestId('explore-ran')).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => [...new Set(reads)], { timeout: 20_000 }).toEqual([expr])
  await expect.poll(() => new URL(page.url()).searchParams.get('expr')).toBe(expr)
}

const answer = (expr: string) => ({ say: 'A query for it.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr } }], ask: [], dropped: [], tries: 1 })

test.describe('explore: the stores and the AI under the query box', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('three stores: the picker lists them and choosing Logs changes the address and shows that store\'s hint', async ({ page }) => {
    await standIn(page, { metrics: true, logs: true, traces: true })
    await page.goto(explore())
    await expect(page.getByTestId('explore-store')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('explore-store').click()
    await expect(page.getByRole('option')).toHaveCount(3)
    await page.getByRole('option', { name: 'Logs (LogQL)', exact: true }).click()
    await expect(page).toHaveURL(/[?&]store=loki(&|$)/)
    await page.getByTestId('explore-keys-toggle').click()
    await expect(page.getByTestId('explore-store-hint')).toBeVisible()
    await expect(page.getByTestId('explore-store-missing')).toHaveCount(0)
  })

  test('one store only: no picker and no missing-store block', async ({ page }) => {
    await standIn(page, { metrics: true, logs: false, traces: false })
    await page.goto(explore())
    await expect(page.getByTestId('explore-query')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-store')).toHaveCount(0)
    await expect(page.getByTestId('explore-store-missing')).toHaveCount(0)
  })

  test('an address naming a store the cluster lacks: the quiet block, a button for the store there is, no box, no Run, no read', async ({ page }) => {
    const reads: string[] = []
    page.on('request', (r) => { if (/\/logsearch\/(query|search)/.test(new URL(r.url()).pathname)) reads.push(r.url()) })
    await standIn(page, { metrics: true, logs: false, traces: false })
    await page.goto(explore({ store: 'loki', expr: '{app="x"}' }))
    await expect(page.getByTestId('explore-store-missing')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-store-missing-text')).not.toBeEmpty()
    await expect(page.getByTestId('explore-query')).toHaveCount(0)
    await expect(page.getByTestId('explore-run')).toHaveCount(0)
    await expect(page.getByTestId('explore-ai')).toHaveCount(0)
    await expect(page.getByTestId('explore-switch-loki')).toHaveCount(0)
    expect(reads).toEqual([])
    await page.getByTestId('explore-switch-prometheus').click()
    await expect(page).toHaveURL(/[?&]store=prometheus(&|$)/)
    await expect(page.getByTestId('explore-store-missing')).toHaveCount(0)
    await expect(page.getByTestId('explore-query')).toBeVisible()
  })

  test('no store at all: it says there is nothing to explore and offers no store to switch to', async ({ page }) => {
    await standIn(page, { metrics: false, logs: false, traces: false })
    await page.goto(explore())
    await expect(page.getByTestId('explore-store-missing')).toBeVisible({ timeout: 20_000 })
    for (const s of ['prometheus', 'loki', 'tempo']) await expect(page.getByTestId(`explore-switch-${s}`)).toHaveCount(0)
    await expect(page.getByTestId('explore-run')).toHaveCount(0)
    await expect(page.getByTestId('explore-query')).toHaveCount(0)
  })

  test('"Write the query": one request when pressed, the query goes in the box and is run, Undo puts the old one back, and only Refine sends the old one', async ({ page }) => {
    await standIn(page, { metrics: true, logs: false, traces: false, ai: true })
    const bodies: any[] = []
    const ranges = rangeReads(page)
    await page.route(SCREEN_ASSIST, (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: answer('sum(rate(up[5m]))') })
    })
    await page.goto(explore())
    await expect(page.getByTestId('explore-ai')).toBeVisible({ timeout: 20_000 })
    expect(bodies, 'nothing is asked until the person presses').toHaveLength(0)
    await setQuery(page, 'up')
    await page.getByTestId('explore-ai-text').fill('how many are up')
    expect(ranges, 'nothing is run before the press').toEqual([])
    await expect(page.getByTestId('explore-ran')).toHaveCount(0)
    // with a query in the box the button writes a new one, sent without it
    await expect(page.getByTestId('explore-ai-write')).toHaveText('Write new')
    await page.getByTestId('explore-ai-write').click()
    await expect(page.getByTestId('explore-ai-say')).toHaveText('A query for it.', { timeout: 30_000 })
    await expectQuery(page, 'sum(rate(up[5m]))')
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ task: 'write_query', text: 'how many are up', actions: ['set_query', 'set_time_range'] })
    expect(bodies[0].panel.queries[0]).toMatchObject({ ref_id: 'A', store: 'prometheus', expr: '' })
    await expectRan(page, ranges, 'sum(rate(up[5m]))')
    await expect(page.getByTestId('explore-ai-text'), 'the words that were answered are taken out').toHaveValue('')
    await page.getByTestId('explore-ai-undo').click()
    await expectQuery(page, 'up')
    await expect(page.getByTestId('explore-ai-undo')).toHaveCount(0)
    await page.getByTestId('explore-ai-text').fill('by job')
    await page.getByTestId('explore-ai-refine').click()
    await expect.poll(() => bodies.length).toBe(2)
    expect(bodies[1].panel.queries[0]).toMatchObject({ ref_id: 'A', store: 'prometheus', expr: 'up' })
  })

  test('an example question of the empty result asks the AI once on this screen: the question is what is sent, the answer is in the box and is run, and no chat draft is sent', async ({ page }) => {
    await standIn(page, { metrics: true, logs: false, traces: false, ai: true })
    const bodies: any[] = []
    const ranges = rangeReads(page)
    await page.route(SCREEN_ASSIST, (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: answer('sum(rate(up[5m]))') })
    })
    await page.addInitScript(() => {
      ;(window as unknown as { __drafts: number }).__drafts = 0
      window.addEventListener('kubeast:floating-chat-draft', () => { (window as unknown as { __drafts: number }).__drafts += 1 })
    })
    await page.goto(explore({ expr: '' }))
    const chip = page.getByTestId('explore-ai-q-a')
    await expect(chip).toBeVisible({ timeout: 20_000 })
    const asked = (await chip.innerText()).trim()
    expect(ranges, 'nothing is run before the press').toEqual([])
    await chip.click()
    await expectQuery(page, 'sum(rate(up[5m]))', { timeout: 30_000 })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ task: 'write_query', text: asked, actions: ['set_query', 'set_time_range'] })
    await expectRan(page, ranges, 'sum(rate(up[5m]))')
    await expect(page.getByTestId('explore-ai-text'), 'the question that was answered is taken out').toHaveValue('')
    expect(await page.evaluate(() => (window as unknown as { __drafts: number }).__drafts)).toBe(0)
  })

  test('"Write the query" of a log store sends the store\'s label names and no metric name', async ({ page }) => {
    await standIn(page, { metrics: true, logs: true, traces: false, ai: true })
    await page.route(/\/logsearch\/labels(\?|$)/, (route) => route.fulfill({ json: { values: ['k8s_namespace_name', 'k8s_pod_name'] } }))
    const bodies: any[] = []
    await page.route(SCREEN_ASSIST, (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: answer('{k8s_namespace_name="alpha"}') })
    })
    await page.goto(explore({ store: 'loki', kind: 'logs' }))
    await expect(page.getByTestId('explore-ai')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('explore-ai-text').fill('pods of the alpha namespace')
    await page.getByTestId('explore-ai-write').click()
    await expectQuery(page, '{k8s_namespace_name="alpha"}', { timeout: 30_000 })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ task: 'write_query', metrics: [], labels: ['k8s_namespace_name', 'k8s_pod_name'] })
    expect(bodies[0].panel.queries[0]).toMatchObject({ ref_id: 'A', store: 'loki' })
  })

  test('a query held back for a namespace the person cannot see is put in only when they pick a name', async ({ page }) => {
    await standIn(page, { metrics: true, logs: false, traces: false, ai: true })
    await page.route(/\/cluster\/namespaces(\?|$)/, (route) => route.fulfill({ json: [{ name: 'default' }, { name: 'shop-api' }] }))
    const held = { ref_id: 'A', names: ['shop'], expr: 'kube_pod_info{namespace="shop"}', choices: [{ name: 'shop-api', expr: 'kube_pod_info{namespace="shop-api"}' }] }
    const bodies: any[] = []
    await page.route(SCREEN_ASSIST, (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: { say: 'Done.', actions: [], ask: [], dropped: [{ id: 'set_query', reason: 'namespace_not_listed' }], tries: 1, namespace_held: [held] } })
    })
    await page.goto(explore())
    await expect(page.getByTestId('explore-ai')).toBeVisible({ timeout: 20_000 })
    await setQuery(page, 'up')
    await page.getByTestId('explore-ai-text').fill('pods of the shop namespace')
    await page.getByTestId('explore-ai-write').click()
    await expect(page.getByTestId('ai-namespace-missing')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('explore-ai-say')).toHaveCount(0)
    await expectQuery(page, 'up')
    expect(bodies[0]).toMatchObject({ namespaces: ['default', 'shop-api'], namespaces_truncated: false, other_stores: [] })
    await page.getByTestId('ai-namespace-choice').click()
    await expectQuery(page, 'kube_pod_info{namespace="shop-api"}')
    await expect(page.getByTestId('ai-namespace-missing')).toHaveCount(0)
    expect(bodies, 'picking a name asks nothing').toHaveLength(1)
  })

  test('what is in another store is pointed to, and the same words are asked there only when pressed', async ({ page }) => {
    await standIn(page, { metrics: true, logs: true, traces: false, ai: true })
    await page.route(/\/logsearch\/labels(\?|$)/, (route) => route.fulfill({ json: { values: ['k8s_namespace_name'] } }))
    await page.route(/\/cluster\/namespaces(\?|$)/, (route) => route.fulfill({ json: [{ name: 'shop-api' }] }))
    const bodies: any[] = []
    await page.route(SCREEN_ASSIST, (route) => {
      const body = route.request().postDataJSON()
      bodies.push(body)
      return route.fulfill({ json: body.panel.queries[0].store === 'loki' ? answer('{k8s_namespace_name="shop-api"}') : { say: '', actions: [], ask: [], dropped: [], tries: 0, store: 'logs' } })
    })
    await page.goto(explore())
    await expect(page.getByTestId('explore-ai')).toBeVisible({ timeout: 20_000 })
    await setQuery(page, 'up')
    await page.getByTestId('explore-ai-text').fill('error lines of shop-api')
    await page.getByTestId('explore-ai-write').click()
    await expect(page.getByTestId('ai-other-store')).toBeVisible({ timeout: 30_000 })
    await expect(page).toHaveURL(/[?&]store=prometheus(&|$)/)
    expect(bodies).toHaveLength(1)
    expect(bodies[0].other_stores).toEqual(['logs'])
    await page.getByTestId('ai-other-store-go').click()
    await expect(page).toHaveURL(/[?&]store=loki(&|$)/)
    await expectQuery(page, '{k8s_namespace_name="shop-api"}', { timeout: 30_000 })
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toMatchObject({ task: 'write_query', text: 'error lines of shop-api' })
    expect(bodies[1].panel.queries[0]).toMatchObject({ store: 'loki', expr: '' })
  })

  test('an answer that cannot be read changes nothing and says so', async ({ page }) => {
    await standIn(page, { metrics: true, logs: false, traces: false, ai: true })
    await page.route(SCREEN_ASSIST, (route) => route.fulfill({ json: { say: '', actions: [], ask: [], dropped: [], invalid: true, tries: 1 } }))
    await page.goto(explore())
    await expect(page.getByTestId('explore-ai')).toBeVisible({ timeout: 20_000 })
    await setQuery(page, 'up')
    await page.getByTestId('explore-ai-text').fill('anything')
    await page.getByTestId('explore-ai-write').click()
    await expect(page.getByTestId('explore-ai-failure')).toBeVisible({ timeout: 30_000 })
    await expectQuery(page, 'up')
    await expect(page.getByTestId('explore-ai-undo')).toHaveCount(0)
  })

  test('a failed run offers "Fix with AI", whose request carries the failure and whose answer fills the box', async ({ page }) => {
    await standIn(page, { metrics: true, logs: false, traces: false, ai: true })
    await page.route(RANGE, (route) => route.fulfill({ status: 400, json: { detail: '1:5: parse error: unexpected end of input' } }))
    const bodies: any[] = []
    await page.route(SCREEN_ASSIST, (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: answer('sum(up)') })
    })
    await page.goto(explore({ expr: 'sum(' }))
    await expect(page.getByTestId('explore-ai-fix')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('explore-ai-fix').click()
    await expectQuery(page, 'sum(up)', { timeout: 30_000 })
    expect(bodies).toHaveLength(1)
    expect(bodies[0].task).toBe('fix_query')
    expect(bodies[0].panel.error).toContain('parse error')
    expect(bodies[0].panel.queries[0].expr).toBe('sum(')
  })

  test('with the AI off nothing of it is drawn and no request goes to the AI', async ({ page }) => {
    await standIn(page, { metrics: true, logs: false, traces: false, ai: false })
    const asked: string[] = []
    page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/v1/ai/')) asked.push(r.url()) })
    await page.goto(explore({ expr: 'up' }))
    await expect(page.getByTestId('explore-query')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-ai')).toHaveCount(0)
    await expect(page.getByTestId('explore-ai-write')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(asked).toEqual([])
  })
})
