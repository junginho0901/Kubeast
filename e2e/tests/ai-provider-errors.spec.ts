import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { hasStandIn, STAND_IN, STAND_IN_ADDRESS, STAND_IN_SKIP } from './model-address-standin'
import { sessionToken } from './session-token'

// A model provider's refusals reach the user as what they are — no credit, too many requests, a refused key, an
// outage — named in the screen language with who acts on it. The model endpoint is the refusing stand-in in
// deploy/kind/devtools.yaml (the OpenAI answers as OpenAI documents them); each case is an economy-tier ModelConfig of
// provider custom (OpenAI-compatible, no key), which the floating assistant runs on, so the default model stays as it
// is. The Claude API answers go through the Anthropic adapter in the ai-service unit tests (that provider needs a key).

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const STUB = 'http://model-stub.kubeast-devtools.svc.cluster.local:8090'
const XRW = { 'X-Requested-With': 'XMLHttpRequest' }

async function adminHeaders(request: APIRequestContext) {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok()).toBeTruthy()
  return { ...XRW, Authorization: `Bearer ${sessionToken(res)}` }
}

type ErrorEvent = { error: string; error_key: string; error_args: Record<string, string> }

// Each ai-service replica reuses the economy config it read for 30 s, and a change clears it on the replica that took
// the change only: a question that reaches another replica soon after a config is made can still run on the config
// before it. That question is asked again, on a new conversation; one sent after this time is held to its answer.
const CONFIG_REUSED_MS = 35_000
const REFUSED = 'AI 모델을 호출하지 못했습니다'

// One economy config on the stand-in for the call, with the time it was made; it and the session are removed after.
async function withStubModel<T>(request: APIRequestContext, headers: Record<string, string>, path: string, fn: (configName: string, madeAt: number) => Promise<T>, endpoint = STUB) {
  const name = `e2e-refusal-${path.split('/')[0]}-${Date.now().toString(36)}`
  const created = await request.post('/api/v1/ai/model-configs', {
    // the stand-in takes no key: the config names no key variable, so no key is sent
    headers, data: { name, provider: 'custom', model: 'gpt-stub', base_url: `${endpoint}/${path}`, api_key_env: null, tier: 'economy', enabled: true, is_default: false },
  })
  expect(created.ok(), `create ${name}: ${await created.text()}`).toBeTruthy()
  const madeAt = Date.now()
  const id = withUndo((await created.json()).id, (i) => request.delete(`/api/v1/ai/model-configs/${i}`, { headers, failOnStatusCode: false }))
  try {
    return await fn(name, madeAt)
  } finally {
    await request.delete(`/api/v1/ai/model-configs/${id}`, { headers })
  }
}

// The events of one floating chat question on a new session
async function floatingEvents(request: APIRequestContext, headers: Record<string, string>): Promise<Record<string, unknown>[]> {
  const session = await request.post('/api/v1/sessions?cluster=self', { headers, data: { title: `e2e-refusal-${Date.now().toString(36)}` } })
  const sid = withUndo((await session.json()).id as string, (i) => request.delete(`/api/v1/sessions/${i}`, { headers, failOnStatusCode: false }))
  try {
    const res = await request.post(`/api/v1/ai/sessions/${sid}/floating-chat?cluster=self`, { headers, data: { message: 'hi' }, timeout: 120_000 })
    return (await res.text()).split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)))
  } finally {
    await request.delete(`/api/v1/sessions/${sid}`, { headers })
  }
}

// The floating chat's error on the config made at madeAt, asked until it is of the kind `key` or was asked after the
// time a replica reuses the config before; that error is returned, and none fails.
async function floatingError(request: APIRequestContext, headers: Record<string, string>, madeAt: number, key: string): Promise<ErrorEvent> {
  for (;;) {
    const sentAt = Date.now()
    const events = await floatingEvents(request, headers)
    const err = events.find((e) => typeof e.error === 'string') as ErrorEvent | undefined
    if (err?.error_key === key || sentAt - madeAt > CONFIG_REUSED_MS) {
      expect(err, JSON.stringify(events).slice(0, 500)).toBeTruthy()
      return err as ErrorEvent
    }
  }
}

// The floating chat makes a conversation for its first question and for each question after a new chat; they are
// removed after the test, passed or not.
const conversationMade = (page: Page) =>
  page.waitForResponse((r) => /\/api\/v1\/sessions(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 15_000 })
async function deleteConversations(page: Page, ids: string[]) {
  for (const id of ids) await page.request.delete(`/api/v1/sessions/${id}`, { headers: XRW, failOnStatusCode: false })
}

// The floating assistant on the home page in Korean, asked 안녕 until its answer has `expected` or was asked after the
// time a replica reuses the config made at madeAt. The panel is returned with that answer under the question.
async function askFloating(page: Page, madeAt: number, expected: string, made: string[]) {
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('i18nextLng', 'ko'))
  await page.goto('/')
  if ((await page.getByTestId('floating-chat-panel').count()) === 0) await page.getByTestId('floating-chat-toggle').click()
  const panel = page.getByTestId('floating-chat-panel')
  const input = page.getByTestId('floating-chat-input')
  // a refusal, or an answer of the model used when no economy config is read
  const answered = panel.getByText(REFUSED).or(panel.getByTestId('floating-copy')).first()
  for (let asked = 0; ; asked++) {
    if (asked > 0) await page.getByTestId('floating-new-chat').click()
    await expect(answered).toHaveCount(0)
    const sentAt = Date.now()
    await input.fill('안녕')
    const created = conversationMade(page)
    await input.press('Enter')
    made.push((await (await created).json()).id as string)
    await expect(answered).toBeVisible({ timeout: 90_000 })
    if ((await panel.innerText()).includes(expected) || sentAt - madeAt > CONFIG_REUSED_MS) return panel
  }
}

test.describe('AI provider refusals', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(300_000)

  test('each refusal comes with its kind', async ({ request }) => {
    const headers = await adminHeaders(request)
    for (const [path, key, words] of [
      ['credit/v1', 'modelCredit', 'insufficient_quota'], ['rate/v1', 'modelRateLimit', 'Rate limit reached'],
      ['auth/v1', 'modelAuthNoKey', 'Incorrect API key'], ['down/v1', 'modelUnavailable', 'overloaded'],
    ]) {
      const err = await withStubModel(request, headers, path, (_name, madeAt) => floatingError(request, headers, madeAt, key))
      expect(err.error_key, `${path}: ${err.error}`).toBe(key)
      expect(err.error_args.provider).toBe('OpenAI-compatible')
      expect(err.error_args.detail).toContain(words) // the provider's own words stay, masked
    }
  })

  test('the floating assistant says it in the screen language, with who acts on it', async ({ page, request }) => {
    const headers = await adminHeaders(request)
    const made = withUndo<string[]>([], (ids) => deleteConversations(page, ids))
    try {
      await withStubModel(request, headers, 'credit/v1', async (_name, madeAt) => {
        const panel = await askFloating(page, madeAt, '공급자 계정의 크레딧이나 사용 한도가 다 떨어졌습니다', made)
        // the question stays and the refusal comes under it, also on a new conversation's first question
        await expect(panel).toContainText('공급자 계정의 크레딧이나 사용 한도가 다 떨어졌습니다')
        await expect(panel).toContainText('안녕')
        await expect(panel).toContainText('관리자가 Admin → AI Models에서 확인하거나 다른 모델을 고르세요')
        await expect(panel).toContainText('(OpenAI-compatible)')
        await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'))
      })
    } finally {
      await deleteConversations(page, made)
    }
  })

  test('a model address refused when connecting says so to whoever asked, without the address', async ({ page, request }) => {
    test.skip(!hasStandIn(), STAND_IN_SKIP)
    const headers = await adminHeaders(request)
    const err = await withStubModel(request, headers, 'v1', (_name, madeAt) => floatingError(request, headers, madeAt, 'modelAddress'), STAND_IN)
    expect(err.error_key, err.error).toBe('modelAddress')
    expect(err.error_args.provider).toBe('OpenAI-compatible')
    expect(JSON.stringify(err)).not.toContain(STAND_IN_ADDRESS)

    const made = withUndo<string[]>([], (ids) => deleteConversations(page, ids))
    try {
      await withStubModel(request, headers, 'v1', async (_name, madeAt) => {
        const panel = await askFloating(page, madeAt, '모델 주소가 허용되지 않아 아무것도 보내지 않았습니다', made)
        await expect(panel).toContainText('모델 주소가 허용되지 않아 아무것도 보내지 않았습니다')
        await expect(panel).toContainText('Admin → AI Models에서 이 모델의 연결 테스트로')
        await expect(panel).not.toContainText(STAND_IN_ADDRESS)
        await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'))
      }, STAND_IN)
    } finally {
      await deleteConversations(page, made)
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

// Before the next test, no model config made during this one is still there, passed or not: an economy config left
// enabled is what every later floating chat runs on. Hooks run in the order they are declared, so this reads the list
// after the undos above; it fails on what it finds, and removes those named e2e- so the next test starts without them.
let configsBefore: { headers: Record<string, string>; ids: number[] } | undefined
async function modelConfigs(request: APIRequestContext, headers: Record<string, string>) {
  const res = await request.get('/api/v1/ai/model-configs', { headers })
  expect(res.ok(), `model configs: ${res.status()}`).toBeTruthy()
  return (await res.json()) as { id: number; name: string }[]
}
test.beforeEach(async ({ request }) => {
  configsBefore = undefined
  const headers = await adminHeaders(request)
  configsBefore = { headers, ids: (await modelConfigs(request, headers)).map((c) => c.id) }
})
test.afterEach(async ({ request }) => {
  if (!configsBefore) return // the list was not read before this test
  const { headers, ids } = configsBefore
  const left = (await modelConfigs(request, headers)).filter((c) => !ids.includes(c.id))
  for (const c of left) if (c.name.startsWith('e2e-')) await request.delete(`/api/v1/ai/model-configs/${c.id}`, { headers, failOnStatusCode: false })
  expect(left.map((c) => c.name), 'model configs this test made and left').toEqual([])
})
