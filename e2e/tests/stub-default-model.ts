import { expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// For a spec whose chat needs some default model and no real answer: on an install with none, one on the dev
// model-stub (deploy/kind/devtools.yaml) is the default for the run of the file. Where a default model is set,
// nothing is made and the spec runs on it. Call in beforeAll, and what it returns in afterAll.

async function adminHeaders(request: APIRequestContext) {
  const res = await request.post('/api/v1/auth/login', {
    data: { email: process.env.E2E_USER_EMAIL || 'admin', password: process.env.E2E_USER_PASSWORD || '' },
  })
  expect(res.ok(), 'admin login').toBeTruthy()
  return { Authorization: `Bearer ${sessionToken(res)}`, 'X-Requested-With': 'XMLHttpRequest' }
}

export async function stubDefaultModel(request: APIRequestContext): Promise<(request: APIRequestContext) => Promise<void>> {
  const headers = await adminHeaders(request)
  const active = await request.get('/api/v1/ai/model-configs/active', { headers })
  expect(active.ok(), `active model: ${active.status()}`).toBeTruthy()
  if ((await active.json()) !== null) return async () => {}
  const created = await request.post('/api/v1/ai/model-configs', {
    headers,
    data: {
      name: `e2e-default-${Date.now().toString(36)}`, provider: 'ollama', model: 'stub-large',
      base_url: 'http://model-stub.kubeast-devtools.svc.cluster.local:8090/ok', tier: 'default', enabled: true, is_default: true,
    },
  })
  expect(created.ok(), `create the stub default model: ${await created.text()}`).toBeTruthy()
  const { id } = (await created.json()) as { id: number }
  return async (later) => {
    const res = await later.delete(`/api/v1/ai/model-configs/${id}`, { headers: await adminHeaders(later), failOnStatusCode: false })
    expect([200, 204, 404], `delete the stub default model: ${res.status()}`).toContain(res.status())
  }
}
