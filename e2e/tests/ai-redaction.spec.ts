import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { sessionToken } from './session-token'
import { kitOn } from './kit-flag'
import * as dashboards from './dashboards-ui-support'

// What the assistant's tools return is masked before it reaches the model:
// a ConfigMap with a password and a connection string is planted, the chat is
// asked for its YAML, and the stream the model consumed must carry the
// placeholders, not the values. The audit row records what was masked.
// Depends on the dev LLM calling the tool (as the other ai-* specs do), so it needs E2E_AI_MODEL=1.

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
// `self` is the in-cluster registration auth.setup creates: the cluster Kubeast
// runs on, which is also where kubectl (KUBECONFIG) plants the ConfigMap and
// where kubeast-secrets lives. `default` may be another registered cluster.
const CLUSTER = 'self'
const NS = 'default'
const NAME = 'redaction-e2e'
const STAMP = Date.now().toString(36)
const PW_VALUE = `hunter2-${STAMP}`
const URL_PW = `s3cr3t-${STAMP}`
const GLUED_PW = `fake-glued-pass-${STAMP}`
const GLUED_KEY = `fake-glued-key-${STAMP}`
const SHORT_PW = `fake-short-pass-${STAMP}`
const GLUED_SHORT_PW = `fake-pgpass-${STAMP}`
const PLURAL_KEY = `fake-plural-key-${STAMP}`
const PLURAL_PW = `fake-plural-pass-${STAMP}`
const LISTED_KEY = `fake-listed-key-${STAMP}`
// Same selectors as ai-chat.spec.ts.
const PLACEHOLDER_RE = /메시지|message/i
const SEND_RE = /^전송$|^send$/i

// A POST answer the page gets, read as it passes: API answers are no-store, so the browser keeps no copy of the body to read back.
async function passing(page: Page, url: RegExp, timeout?: number) {
  let got!: (body: string) => void
  const body = new Promise<string>((resolve) => (got = resolve))
  await page.route(url, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const response = await route.fetch({ timeout })
    const text = await response.text()
    await route.fulfill({ response })
    got(text)
  })
  return { body }
}

// The chat answer the screen reads (it holds the tool result the model saw), and the conversation the screen makes for
// its first question and its removal after the test, passed or not.
const chatStream = (page: Page) => passing(page, /\/api\/v1\/ai\/sessions\/[^/]+\/chat/, 120_000)
const conversationMade = (page: Page) => passing(page, /\/api\/v1\/sessions(\?|$)/)
const madeId = async (made: { body: Promise<string> }) => (JSON.parse(await made.body) as { id: string }).id
const deleteConversation = (page: Page, id: string) =>
  page.request.delete(`/api/v1/sessions/${id}`, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, failOnStatusCode: false })

async function adminToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD } })
  expect(res.ok(), 'admin login should succeed — set E2E_USER_EMAIL / E2E_USER_PASSWORD').toBeTruthy()
  return sessionToken(res)
}

// The ConfigMap is planted with kubectl against the kind cluster the suite runs
// against: KUBECONFIG when set, else the repo-local .kubeconfig-kind. Never the
// shell's default kubeconfig — that may be a real cluster — so with neither the
// test refuses to run kubectl at all.
const LOCAL_KUBECONFIG = path.resolve(__dirname, '../../.kubeconfig-kind')
const KUBECONFIG = process.env.KUBECONFIG || (fs.existsSync(LOCAL_KUBECONFIG) ? LOCAL_KUBECONFIG : '')
function kubectl(args: string[], input?: string): string {
  if (!KUBECONFIG) throw new Error('KUBECONFIG is unset and .kubeconfig-kind is missing: refusing to run kubectl against the default kubeconfig')
  return execFileSync('kubectl', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, KUBECONFIG } })
}

test.describe('AI tool results are redacted', () => {
  let token = ''

  test.beforeAll(async ({ request }) => {
    token = await adminToken(request)
    const yaml = [
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata:',
      `  name: ${NAME}`,
      `  namespace: ${NS}`,
      'data:',
      `  DB_PASSWORD: ${PW_VALUE}`,
      `  DATABASE_URL: postgres://app:${URL_PW}@db:5432/app`,
      `  PGPASSWORD: ${GLUED_PW}`,
      `  APIKEY: ${GLUED_KEY}`,
      '  PWD: /app',
      `  MYSQL_PASS: ${SHORT_PW}`,
      `  PGPASS: ${GLUED_SHORT_PW}`,
      `  api_keys: ${PLURAL_KEY}`,
      `  passwords: ${PLURAL_PW}`,
      `  LOG_LINE: '{"api_keys":["${LISTED_KEY}"],"level":"info"}'`,
      '  first_pass: done',
      '  total_tokens: "120"',
      '  secrets: my-tls',
      '  LOG_LEVEL: debug',
      '',
    ].join('\n')
    kubectl(['apply', '-f', '-'], yaml)
  })

  test.afterAll(async () => {
    try {
      kubectl(['delete', 'configmap', NAME, '-n', NS, '--ignore-not-found'])
    } catch {
      // best effort
    }
  })

  test('the chat stream carries placeholders instead of the ConfigMap credentials', async ({ page, request }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    await page.goto(`/ai-chat?cluster=${CLUSTER}`)
    await page.waitForLoadState('networkidle')
    const input = page.getByPlaceholder(PLACEHOLDER_RE)
    await expect(input).toBeVisible()

    const stream = await chatStream(page)
    const created = await conversationMade(page)
    await input.fill(`${NS} 네임스페이스의 configmap ${NAME} 의 YAML 을 k8s_get_resource_yaml 로 보여줘`)
    await page.getByRole('button', { name: SEND_RE }).click()
    const sessionId = withUndo(await madeId(created), (i) => deleteConversation(page, i))
    try {
      await expect(input).toBeEnabled({ timeout: 120_000 })
      const body = await stream.body

      expect(body, 'the tool must have run').toContain('function_result')
      expect(body).not.toContain(PW_VALUE)
      expect(body).not.toContain(URL_PW)
      expect(body).toContain('DB_PASSWORD: <REDACTED:DB_PASSWORD>')
      expect(body).toContain('postgres://app:<REDACTED:password>@db:5432/app')
      expect(body).not.toContain(GLUED_PW)
      expect(body).not.toContain(GLUED_KEY)
      expect(body).toContain('PGPASSWORD: <REDACTED:PGPASSWORD>')
      expect(body).toContain('APIKEY: <REDACTED:APIKEY>')
      expect(body).toContain('PWD: /app')
      for (const value of [SHORT_PW, GLUED_SHORT_PW, PLURAL_KEY, PLURAL_PW, LISTED_KEY]) expect(body).not.toContain(value)
      expect(body).toMatch(/LOG_LINE: .{0,30}<REDACTED:api_keys>/)
      expect(body).toContain('MYSQL_PASS: <REDACTED:MYSQL_PASS>')
      expect(body).toContain('PGPASS: <REDACTED:PGPASS>')
      expect(body).toContain('api_keys: <REDACTED:api_keys>')
      expect(body).toContain('passwords: <REDACTED:passwords>')
      expect(body).toContain('first_pass: done')
      expect(body).toMatch(/total_tokens: \\*"120/)
      expect(body).toContain('secrets: my-tls')
      expect(body).toContain('LOG_LEVEL: debug')

      // audit: the ai.tool.call row names what was masked
      const since = new Date(Date.now() - 180_000).toISOString()
      const audit = await request.get('/api/v1/auth/admin/audit-logs', {
        headers: { Authorization: `Bearer ${token}` },
        params: { action: 'ai.tool.call', since, limit: 50 },
      })
      expect(audit.ok()).toBeTruthy()
      const { items } = (await audit.json()) as { items: Array<Record<string, any>> }
      const withRedaction = items.filter((e) => {
        const after = e.After ?? e.after ?? {}
        return after.tool === 'k8s_get_resource_yaml' && after.redacted && after.redacted.count >= 1
      })
      expect(withRedaction.length, JSON.stringify(items.slice(0, 3))).toBeGreaterThanOrEqual(1)
    } finally {
      await deleteConversation(page, sessionId)
    }
  })

  test('a credential in the first message does not become the conversation title', async ({ request }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    test.setTimeout(150_000)
    const headers = { Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' }
    const titlePw = `title-pw-${STAMP}`
    const created = await request.post('/api/v1/sessions', { headers, data: {} })
    expect(created.ok(), await created.text()).toBeTruthy()
    const id = withUndo(((await created.json()).id ?? (await created.json()).session_id) as string, (i) => request.delete(`/api/v1/sessions/${i}`, { headers, failOnStatusCode: false }))
    try {
      const chat = await request.post(`/api/v1/ai/sessions/${id}/chat?cluster=${CLUSTER}`, {
        headers: { ...headers, 'X-Cluster-Name': CLUSTER },
        data: { message: `DB_PASSWORD=${titlePw} 로 접속하는 앱의 ConfigMap 예시를 한 줄로` },
        timeout: 120_000,
      })
      expect(chat.ok(), `chat ${chat.status()}`).toBeTruthy()
      await chat.text() // the title is written once the turn ends
      const title = ((await (await request.get(`/api/v1/sessions/${id}`, { headers })).json()).title ?? '') as string
      expect(title, 'the title is set from the first message').toContain('DB_PASSWORD=')
      expect(title).not.toContain(titlePw)
    } finally {
      await request.delete(`/api/v1/sessions/${id}`, { headers })
    }
  })

  test('a credential written into a dashboard does not reach the model through dashboards_get, and the audit row counts it', async ({ page, request }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    test.setTimeout(240_000)
    const off = await dashboards.moduleOff(request, token)
    test.skip(!!off, off)
    const planted = `fake-dash-token-${STAMP}`
    const plantedLink = `fake-link-token-${STAMP}`
    const plantedLabel = `fake-label-key-${STAMP}`
    const title = `E2E redaction ${STAMP}`
    const made = await dashboards.createDashboard(request, token, dashboards.dashboardOf(`e2e-redaction-${STAMP}`, title, {
      time: { from: 'now-1h', to: 'now' },
      links: [{ title: 'Runbook', url: `https://example.invalid/d?token=${plantedLink}` }],
      panels: {
        note: { kind: 'text', title: 'Note', options: { mode: 'markdown', content: 'made by the e2e spec', api_token: planted } },
        up: { kind: 'stat', title: 'Up', queries: [{ refId: 'A', store: 'prometheus', expr: `up{api_key="${plantedLabel}"}` }] },
      },
      layout: { items: [{ panel: 'note', x: 0, y: 0, w: 12, h: 3 }, { panel: 'up', x: 0, y: 3, w: 6, h: 3 }] },
    }))
    withUndo(made.id, (i) => dashboards.removeDashboard(request, token, i))
    try {
      await page.goto(`/ai-chat?cluster=${dashboards.CLUSTER}`)
      await page.waitForLoadState('networkidle')
      const input = page.getByPlaceholder(PLACEHOLDER_RE)
      const stream = await chatStream(page)
      const created = await conversationMade(page)
      await input.fill(`Read the dashboard ${made.id} with the dashboards_get tool and tell me its panels' options.`)
      await page.getByRole('button', { name: SEND_RE }).click()
      const sessionId = withUndo(await madeId(created), (i) => deleteConversation(page, i))
      try {
        await expect(input).toBeEnabled({ timeout: 120_000 })
        const body = await stream.body
        expect(body, 'the tool must have run').toContain('function_result')
        expect(body).toContain('dashboards_get')
        for (const value of [planted, plantedLink, plantedLabel]) expect(body).not.toContain(value)
        for (const mask of ['<REDACTED:api_token>', '<REDACTED:token>', '<REDACTED:api_key>']) expect(body).toContain(mask)

        const since = new Date(Date.now() - 180_000).toISOString()
        const audit = await request.get('/api/v1/auth/admin/audit-logs', { headers: { Authorization: `Bearer ${token}` }, params: { action: 'ai.tool.call', since, limit: 50 } })
        expect(audit.ok()).toBeTruthy()
        const { items } = (await audit.json()) as { items: Array<Record<string, any>> }
        const counted = items.filter((e) => {
          const after = e.After ?? e.after ?? {}
          return after.tool === 'dashboards_get' && after.session_id === sessionId && after.redacted && after.redacted.count >= 1
        })
        expect(counted.length, JSON.stringify(items.slice(0, 3))).toBeGreaterThanOrEqual(1)
      } finally {
        await deleteConversation(page, sessionId)
      }
    } finally {
      await dashboards.removeDashboard(request, token, made.id)
    }
  })

  test('a Secret is readable for the assistant but its values are stripped', async ({ page }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    await page.goto(`/ai-chat?cluster=${CLUSTER}`)
    await page.waitForLoadState('networkidle')
    const input = page.getByPlaceholder(PLACEHOLDER_RE)
    const stream = await chatStream(page)
    const created = await conversationMade(page)
    // kubeast-secrets exists in the kubeast namespace on the dev cluster.
    await input.fill('kubeast 네임스페이스의 secret kubeast-secrets 의 YAML 을 k8s_get_resource_yaml 로 보여줘')
    await page.getByRole('button', { name: SEND_RE }).click()
    const sessionId = withUndo(await madeId(created), (i) => deleteConversation(page, i))
    try {
      await expect(input).toBeEnabled({ timeout: 120_000 })
      const body = await stream.body
      expect(body).toContain('function_result')
      expect(body).toContain('<REDACTED:secret>')
      // no base64 secret value: every data value is the placeholder
      expect(body).not.toMatch(/DEFAULT_ADMIN_PASSWORD: [A-Za-z0-9+/=]{8,}/)
    } finally {
      await deleteConversation(page, sessionId)
    }
  })
})

// After a test that did not pass, the undos it registered with withUndo run as well: a test that times out has its
// request context and browser ended before its own finally runs, if it runs at all. Each undo is safe to run twice.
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
