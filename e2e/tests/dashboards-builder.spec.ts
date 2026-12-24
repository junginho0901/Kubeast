import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { kitOn } from './kit-flag'
import { CLUSTER, bearer, listByTitle, login, moduleOff, readDashboard, removeDashboard, stamp } from './dashboards-ui-support'

// The dashboards module's AI builder: a person asks in the chat for a dashboard, the AI writes it with
// dashboards_create, Kubeast checks it (the schema and each panel's query through the query pool) and the approval
// card shows the plan: a table of panels, queries and what the check found. Nothing is saved until the person
// approves; a rejection saves nothing; an approval saves the dashboard whose panels are the plan's.
//
// The model is the install's default one, as ai-tool-approval.spec.ts uses it (the question names the tool, a turn
// that shows no card is asked again, at most three times). It runs when the dashboards module is on for
// E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else "default" with its aiTools given and the chat's role allowed to write
// dashboards; it skips with the reason when the module is off, and fails when no card comes in three asks.

const PLACEHOLDER_RE = /메시지|message|질문|ask/i
const SEND_RE = /전송|send/i
const CARD = '[data-testid="tool-approval-card"]'

test.describe('dashboards builder in the chat', () => {
  test.setTimeout(900_000)
  let admin = ''
  let skip = ''
  const sessions: string[] = []
  const tag = stamp()
  const name = `e2e-builder-${tag}`
  const title = `E2E builder ${tag}`
  const ask = `In the ${CLUSTER} cluster make a dashboard named ${name}, titled "${title}", with one stat panel titled "Targets up" whose query is count(up), for the last hour. Use the dashboards_create tool.`

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (!skip && !kitOn('E2E_AI_MODEL')) skip = 'needs a real model answer (E2E_AI_MODEL=1)'
  })

  test.afterAll(async ({ request }) => {
    if (admin) for (const d of await listByTitle(request, admin, tag).catch(() => [])) await removeDashboard(request, admin, d.id)
    for (const id of sessions) await request.delete(`/api/v1/sessions/${id}`, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const made = async (request: APIRequestContext) => (await listByTitle(request, admin, tag)).filter((d) => d.name === name)

  async function askOnce(page: Page) {
    await page.goto(`/ai-chat?cluster=${CLUSTER}`)
    await page.waitForLoadState('networkidle')
    const input = page.getByPlaceholder(PLACEHOLDER_RE)
    await input.fill(ask)
    const created = page.waitForResponse((r) => /\/api\/v1\/sessions(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 15_000 })
    await page.getByRole('button', { name: SEND_RE }).click()
    sessions.push((await (await created).json()).id as string)
    await expect(input).toBeDisabled({ timeout: 15_000 })
    await expect(input).toBeEnabled({ timeout: 240_000 })
  }

  // asks until a card of dashboards_create is on screen (at most three asks) and returns it
  async function cardAfterAsking(page: Page) {
    const waiting = page.locator(`${CARD}[data-approval-status="pending"]`)
    for (let attempt = 1; attempt <= 3 && (await waiting.count()) === 0; attempt++) await askOnce(page)
    // the last card, not the pending filter: the card stays the one under test after it is decided
    const card = page.locator(CARD).last()
    await expect(card, 'an approval card for dashboards_create').toBeVisible({ timeout: 10_000 })
    await expect(card).toContainText('dashboards_create')
    return card
  }

  test('the card shows the checked plan, a rejection saves nothing, an approval saves the planned panels', async ({ page, request }) => {
    expect(await made(request)).toHaveLength(0)

    const first = await cardAfterAsking(page)
    await expect(first).toHaveAttribute('data-approval-status', 'pending')
    const plan = first.getByTestId('dashboard-plan')
    await expect(plan).toBeVisible()
    await expect(plan).toHaveAttribute('data-plan-problems', '0')
    await expect(plan.getByTestId('dashboard-plan-verdict')).toContainText(/Checked/)
    const panels = plan.getByTestId('dashboard-plan-panels')
    await expect(panels).toContainText('Targets up')
    await expect(panels).toContainText('count(up)')
    await expect(panels.locator('td[data-check]').first()).toHaveAttribute('data-check', 'ok')
    await expect(first.getByTestId('tool-approval-document')).toBeAttached()
    expect(await made(request), 'nothing is saved before approval').toHaveLength(0)

    // Reject is two steps: the first click opens the reason box, the second confirms (ApprovalCard.tsx)
    await first.getByTestId('approval-reject').click()
    await expect(first.getByTestId('approval-reject-reason')).toBeVisible()
    await first.getByTestId('approval-reject').click()
    await expect(first).toHaveAttribute('data-approval-status', 'rejected', { timeout: 15_000 })
    expect(await made(request), 'a rejection saves nothing').toHaveLength(0)

    const second = await cardAfterAsking(page)
    await expect(second).toHaveAttribute('data-approval-status', 'pending', { timeout: 10_000 })
    const planned = await second.getByTestId('dashboard-plan-panels').locator('tr[data-panel]').evaluateAll((rows) => [...new Set(rows.map((r) => r.getAttribute('data-panel')))])
    expect(planned.length).toBeGreaterThan(0)
    await second.getByRole('button', { name: /승인|approve/i }).click()
    await expect(second).toHaveAttribute('data-approval-status', /executed|failed/, { timeout: 90_000 })
    await expect(second).toHaveAttribute('data-approval-status', 'executed')

    const saved = await made(request)
    expect(saved).toHaveLength(1)
    const stored = await readDashboard(request, admin, saved[0].id)
    expect(stored.visibility).toBe('private')
    expect(stored.dashboard.metadata.scope.cluster).toBe(CLUSTER)
    expect(stored.dashboard.metadata.version).toBe(1)
    expect(Object.keys(stored.dashboard.spec.panels).sort(), 'the saved panels are the plan\'s').toEqual([...planned].sort() as string[])
    const targets = Object.values(stored.dashboard.spec.panels as Record<string, { title: string; queries?: { expr: string }[] }>).find((p) => p.title === 'Targets up')
    expect(targets?.queries?.[0].expr).toContain('count(up)')

    const audit = await request.get('/api/v1/auth/admin/audit-logs?action=ai.tool.approve&limit=5', { headers: bearer(admin), failOnStatusCode: false })
    if (audit.ok()) {
      const rows = await audit.json()
      const list: unknown[] = Array.isArray(rows) ? rows : rows.items || rows.logs || []
      expect(list.length, 'ai.tool.approve audit row').toBeGreaterThan(0)
    }
  })
})
