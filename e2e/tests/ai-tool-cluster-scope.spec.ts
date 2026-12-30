import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { kitOn } from './kit-flag'

// C1: AI tool permissions are decided per cluster. A user with the Write role
// (ai.tool.*) on `test2` and only Read on `self` gets tool calls on both — the
// Read role carries the fifty-three read tools — but every tool call recorded on
// self is a read tool, even though both grants live in the same token.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PLACEHOLDER_RE = /메시지|message|질문|ask/i
const SEND_RE = /전송|send/i
// Assistant rows: the chat messages MessageBubble marks with the assistant role.
const ASSISTANT_MSG = '[data-testid="chat-message"][data-message-role="assistant"]'
const LIST_PODS_QUERY = 'kube-system 네임스페이스의 파드 목록을 보여줘'

async function login(request: APIRequestContext, email: string, password: string) {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}`).toBeTruthy()
  return sessionToken(res)
}

// The chat screen makes a conversation for the first question on a page just opened, one per chatReply. Only its
// owner can delete one, so they are deleted with the new user's token, before the account.
const conversationMade = (page: Page) =>
  page.waitForResponse((r) => /\/api\/v1\/sessions(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 15_000 })
async function deleteConversations(request: APIRequestContext, headers: Record<string, string>, ids: string[]) {
  for (const id of ids) await request.delete(`/api/v1/sessions/${id}`, { headers, failOnStatusCode: false })
}

async function chatReply(page: Page, cluster: string, made: string[]): Promise<string> {
  await page.goto(`/ai-chat?cluster=${cluster}`)
  await page.waitForLoadState('networkidle')
  const input = page.getByPlaceholder(PLACEHOLDER_RE)
  await input.fill(LIST_PODS_QUERY)
  const created = conversationMade(page)
  await page.getByRole('button', { name: SEND_RE }).click()
  made.push((await (await created).json()).id as string)
  await expect(input).toBeDisabled({ timeout: 15_000 })
  await expect(input).toBeEnabled({ timeout: 120_000 })
  return (await page.locator(ASSISTANT_MSG).last().innerText()).trim()
}

test.describe('AI tool permissions are per cluster (C1)', () => {
  test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
  test.setTimeout(10 * 60 * 1000)

  test('Write on test2 and Read on self both get tool calls; on self only read tools are ever called', async ({ browser, request }) => {
    const admin = { Authorization: `Bearer ${await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)}` }
    const email = `e2e-toolscope-${Date.now()}@kubeast.local`
    const password = 'toolscope1234'
    let userId = ''
    let owner: Record<string, string> = {}
    const made = withUndo<string[]>([], (ids) => deleteConversations(request, owner, ids))
    try {
      const created = await request.post('/api/v1/auth/admin/users', {
        headers: admin,
        data: { name: 'E2E tool scope', email, password },
      })
      expect(created.status()).toBe(201)
      userId = madeUser((await created.json()).id, admin)
      for (const [cluster, role] of [['test2', 'Write'], ['self', 'Read']]) {
        const r = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/${cluster}`, {
          headers: admin,
          data: { role },
        })
        expect(r.status(), `grant ${role} on ${cluster}`).toBe(200)
      }
      owner = { Authorization: `Bearer ${await login(request, email, password)}` }

      const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:30080' })
      const page = await ctx.newPage()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').first().fill(email)
      await page.locator('input[type="password"]').first().fill(password)
      await page.locator('button[type="submit"]').first().click()
      await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20000 })

      // test2 (Write → ai.tool.*): the model is offered tools and uses one.
      let toolOnTest2 = ''
      for (let attempt = 1; attempt <= 3 && !toolOnTest2.includes('🔧'); attempt++) {
        toolOnTest2 = await chatReply(page, 'test2', made)
      }
      expect(toolOnTest2, 'test2 reply should carry a tool call marker').toContain('🔧')

      // self (Read → the read tools only): the same list question is answered with a tool call too.
      let replyOnSelf = ''
      for (let attempt = 1; attempt <= 3 && !replyOnSelf.includes('🔧'); attempt++) {
        replyOnSelf = await chatReply(page, 'self', made)
      }
      expect(replyOnSelf, 'self reply should carry a tool call marker (read tools)').toContain('🔧')

      // Audit: every tool call recorded for this user on self is a read tool (after.tool), never a write tool.
      const audit = await request.get('/api/v1/auth/admin/audit-logs?action=ai.tool.call&limit=100', { headers: admin })
      expect(audit.ok(), 'audit log read').toBeTruthy()
      const rows = (await audit.json()) as any
      const list: any[] = Array.isArray(rows) ? rows : rows.items || rows.logs || []
      const mine = list.filter((r) => (r.actor_user_id ?? r.ActorUserID) === userId)
      expect(mine.length, 'tool calls recorded for this user').toBeGreaterThan(0)
      const onSelf = mine.filter((r) => (r.cluster ?? r.Cluster) === 'self')
      expect(onSelf.length, 'tool calls on self').toBeGreaterThan(0)
      for (const r of onSelf) {
        const tool = String((r.after ?? r.After)?.tool ?? '')
        expect(tool, `audit row ${r.id} on self`).not.toMatch(/^k8s_(apply|create|delete|patch|scale|rollout|execute|label|annotat|remove)/)
      }
      await ctx.close()
    } finally {
      await deleteConversations(request, owner, made)
      if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: admin })
    }
  })
})

// After a test that did not pass, the undos it registered with withUndo run as well: a test that times out has its
// request context and browser ended before its own finally runs, if it runs at all. Each undo is safe to run twice.
// Declared before the accounts' hook below, since hooks run in the order they are declared: a conversation's owner
// deletes it, so the conversations go before the account.
const undos: (() => unknown)[] = []
function withUndo<T>(value: T, undo: (value: T) => unknown): T {
  undos.push(() => undo(value))
  return value
}
test.afterEach(async ({}, testInfo) => {
  const registered = undos.splice(0).reverse()
  if (testInfo.status === 'passed' || testInfo.status === 'skipped') return
  for (const undo of registered) await (async () => undo())().catch(() => undefined)
})

// Accounts made by the tests above are deleted after each test as well: a test that times out has its request context
// ended before its own finally runs, so the delete there never reaches the server. A second delete answers 404.
const madeUsers: { id: string; headers: Record<string, string> }[] = []
function madeUser<T>(id: T, headers: Record<string, string>): T {
  madeUsers.push({ id: String(id), headers })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeUsers.splice(0)) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers, failOnStatusCode: false })
})
