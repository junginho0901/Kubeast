import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { stubDefaultModel } from './stub-default-model'

// Model config tier: with an enabled economy-tier config the floating assistant runs on it and the chat stays on
// the active (default) config; each stream names its tier in model_info. The economy config here is an Ollama
// address at the dev model-stub's working endpoint (/ok/, deploy/kind/devtools.yaml, answers "ok"), so the spec works
// whichever model is the default (the subscription, Haiku through scripts/kind-model-haiku.sh, or Ollama) and needs no
// local model server.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const STUB = 'http://model-stub.kubeast-devtools.svc.cluster.local:8090/ok'

async function adminHeaders(request: APIRequestContext) {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), 'admin login').toBeTruthy()
  return { Authorization: `Bearer ${sessionToken(res)}`, 'X-Requested-With': 'XMLHttpRequest' }
}

async function modelInfo(request: APIRequestContext, headers: Record<string, string>, path: string, message: string) {
  const res = await request.post(path, {
    headers: { ...headers, Accept: 'text/event-stream', 'X-Cluster-Name': 'self' },
    data: { message },
    timeout: 180_000,
  })
  expect(res.ok(), `${path}: ${res.status()}`).toBeTruthy()
  const line = (await res.text()).split('\n').find((l) => l.startsWith('data: ') && l.includes('"model_info"'))
  expect(line, 'the stream names its model').toBeTruthy()
  return JSON.parse(line!.slice(6)).model_info as { provider: string; model: string; tier: string }
}

test.describe('AI model tier', () => {
  test.setTimeout(400_000)
  let removeModel: Awaited<ReturnType<typeof stubDefaultModel>> | undefined
  test.beforeAll(async ({ request }) => { removeModel = await stubDefaultModel(request) })
  test.afterAll(async ({ request }) => { await removeModel?.(request) })

  test('the floating assistant runs on the economy config, the chat on the default one', async ({ request, page }) => {
    const admin = await adminHeaders(request)
    const listed = await request.post('/api/v1/ai/model-configs/models', { headers: admin, data: { provider: 'ollama', base_url: `${STUB}/v1` } })
    const models = (await listed.json()) as { models: Array<{ name: string }>; error?: string }
    test.skip(!models.models?.length, `the dev model-stub is not reachable — kubectl apply -f deploy/kind/devtools.yaml (${models.error})`)
    const economyModel = 'stub-small'

    const name = `e2e-economy-${Date.now().toString(36)}`
    const created = await request.post('/api/v1/ai/model-configs', {
      headers: admin,
      data: { name, provider: 'ollama', model: economyModel, base_url: STUB, tier: 'economy', enabled: true, is_default: false },
    })
    expect(created.ok(), `create: ${await created.text()}`).toBeTruthy()
    const config = withUndo(await created.json(), (c) => request.delete(`/api/v1/ai/model-configs/${c.id}`, { headers: admin, failOnStatusCode: false }))
    expect(config.tier).toBe('economy')
    const sessions: string[] = []
    try {
      const newSession = async () => {
        const s = await request.post('/api/v1/sessions', { headers: admin, data: { title: `e2e-tier-${Date.now().toString(36)}` } })
        expect(s.ok()).toBeTruthy()
        const id = withUndo((await s.json()).id as string, (i) => request.delete(`/api/v1/sessions/${i}`, { headers: admin, failOnStatusCode: false }))
        sessions.push(id)
        return id
      }
      const active = await (await request.get('/api/v1/ai/model-configs/active', { headers: admin })).json()

      const chat = await modelInfo(request, admin, `/api/v1/ai/sessions/${await newSession()}/chat`, 'ok라고만 답해.')
      expect(chat.tier).toBe('default')
      expect(chat.model).toBe(active.model)

      const floating = await modelInfo(request, admin, `/api/v1/ai/sessions/${await newSession()}/floating-chat`, 'ok라고만 답해.')
      expect(floating).toMatchObject({ tier: 'economy', provider: 'ollama', model: economyModel })

      // The admin page marks the config as economy.
      await page.goto('/admin/ai-models')
      const card = page.locator('div.group.relative').filter({ hasText: name })
      await expect(card.getByTestId('tier-economy')).toHaveText(/Economy|경제형/)
    } finally {
      for (const id of sessions) await request.delete(`/api/v1/sessions/${id}`, { headers: admin })
      await request.delete(`/api/v1/ai/model-configs/${config.id}`, { headers: admin })
    }

    // Without it, the floating assistant is back on the default config.
    const id = withUndo((await (await request.post('/api/v1/sessions', { headers: admin, data: { title: 'e2e-tier-after' } })).json()).id as string, (i) => request.delete(`/api/v1/sessions/${i}`, { headers: admin, failOnStatusCode: false }))
    try {
      const after = await modelInfo(request, admin, `/api/v1/ai/sessions/${id}/floating-chat`, 'ok라고만 답해.')
      expect(after.tier).toBe('default')
    } finally {
      await request.delete(`/api/v1/sessions/${id}`, { headers: admin })
    }
  })

  test('the API refuses a tier other than default or economy (400)', async ({ request }) => {
    const admin = await adminHeaders(request)
    const res = await request.post('/api/v1/ai/model-configs', {
      headers: admin,
      data: { name: `e2e-tier-bad-${Date.now().toString(36)}`, provider: 'ollama', model: 'x', base_url: STUB, tier: 'cheap' },
      failOnStatusCode: false,
    })
    // The model-config API answers a schema error with 400 and the first error's message.
    expect(res.status()).toBe(400)
    expect(String((await res.json()).detail)).toContain("'economy'")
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
