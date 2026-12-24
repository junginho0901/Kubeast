import crypto from 'node:crypto'

import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { kitOn, skipUnlessKit } from './kit-flag'

// The dashboards module's read tools over MCP (/api/v1/ai/mcp): an external agent that connects with a Kubeast API key
// is offered the module's nine reads (dashboards_search, _get, _signal_links, _versions, _version_get, _panel_query, _panel_state, _analysis, _profiles) next
// to the console's, each marked read-only, none of the module's four writes (create, patch, import, restore: a module's
// writes are the chat's, with its approval card), and a call runs as the key's person, so the dashboards it finds are
// the ones that person may read, and leaves an ai.mcp.call audit row. A token made for an OAuth grant is offered none of
// them: a module's tool goes through the gateway, which refuses such a token. With the dashboards module off, a key is
// offered none either.
//
// It runs when the MCP server is on (chart mcp.enabled), API keys are on and the dashboards module is on for
// E2E_MCP_CLUSTER (default "self"); the OAuth test also needs mcp.oauth.enabled. Each skips with its reason otherwise.
// The keys it issues are deleted at the end, and the OAuth grant it makes is removed.

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_MCP_CLUSTER || 'self'
const MCP = '/api/v1/ai/mcp'
const RPC = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
const REDIRECT = 'http://127.0.0.1:8976/callback'
const READS = ['dashboards_panel_query', 'dashboards_get', 'dashboards_search', 'dashboards_signal_links', 'dashboards_version_get', 'dashboards_versions', 'dashboards_panel_state', 'dashboards_analysis', 'dashboards_profiles'].sort()
const WRITES = ['dashboards_create', 'dashboards_patch', 'dashboards_import_grafana', 'dashboards_restore']
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const stamp = () => Date.now().toString(36)

async function rpc(request: APIRequestContext, token: string, method: string, params?: object) {
  return request.post(MCP, { headers: { ...RPC, Authorization: `Bearer ${token}` }, data: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }, failOnStatusCode: false })
}

async function toolList(request: APIRequestContext, token: string) {
  const list = await rpc(request, token, 'tools/list')
  expect(list.status(), await list.text()).toBe(200)
  return (await list.json()).result.tools as { name: string; annotations?: { readOnlyHint?: boolean }; inputSchema: { required?: string[] } }[]
}

test.describe('MCP: the dashboards module\'s tools', () => {
  let admin = ''
  let skip = ''
  let moduleOn = false
  const keys: string[] = []
  const dashboards: string[] = []

  test.beforeAll(async ({ request }) => {
    const res = await request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD } })
    expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
    admin = sessionToken(res)
    // whether the run turned the module on (and with it the MCP server and API keys the kind install has on) is told from
    // outside the product (E2E_DASHBOARDS=1): then an answer that has any of them off fails instead of skipping
    const off = (reason: string): void => {
      if (kitOn('E2E_DASHBOARDS')) throw new Error(`E2E_DASHBOARDS=1 but ${reason}`)
      skip = reason
    }
    const config = await request.get('/api/v1/ai/mcp/config', { headers: bearer(admin), failOnStatusCode: false })
    const cfg = config.ok() ? await config.json() : {}
    if (!cfg.enabled) return off(config.ok() ? 'the MCP server is off (mcp.enabled)' : `the MCP config was not read: ${config.status()}`)
    const keyCfg = await (await request.get('/api/v1/auth/api-keys/config', { headers: bearer(admin) })).json()
    if (!keyCfg.enabled) return off('API keys are off on this installation (auth.apiKeys.enabled)')
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    moduleOn = features.modules?.enabled?.includes('dashboards') === true
  })

  // With E2E_DASHBOARDS=1 the module is on for the run, so a features answer without it fails; without the flag the module is
  // off in this pass and the tests that need it are skipped.
  function needModule(): void {
    if (kitOn('E2E_DASHBOARDS')) expect(moduleOn, `E2E_DASHBOARDS=1 but the dashboards module is not on for ${CLUSTER}`).toBe(true)
    else test.skip(!moduleOn, `the dashboards module must be on for ${CLUSTER} (E2E_DASHBOARDS is not 1)`)
  }

  test.afterAll(async ({ request }) => {
    for (const id of keys.splice(0)) await request.delete(`/api/v1/auth/api-keys/${id}`, { headers: bearer(admin), failOnStatusCode: false })
    for (const id of dashboards.splice(0)) await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  async function issueKey(request: APIRequestContext): Promise<string> {
    const res = await request.post('/api/v1/auth/api-keys', { headers: bearer(admin), data: { name: `e2e mcp dashboards ${stamp()}`, expires_in_days: 1, cluster_ids: [CLUSTER], role_ceiling: 'Read' } })
    expect(res.status(), await res.text()).toBe(201)
    const key = await res.json()
    expect(key.key).toMatch(/^kbk_/)
    keys.push(key.id)
    return key.key as string
  }

  test('an API key is offered the nine reads of the module, each read-only, and none of its writes', async ({ request }) => {
    needModule()
    const tools = await toolList(request, await issueKey(request))
    const mods = tools.filter((t) => t.name.startsWith('dashboards_'))
    expect(mods.map((t) => t.name).sort()).toEqual(READS)
    for (const t of mods) expect(t.annotations?.readOnlyHint, t.name).toBe(true)
    for (const w of WRITES) expect(tools.map((t) => t.name), w).not.toContain(w)
    // each takes the cluster it acts on, as the console's tools do
    for (const t of mods) expect(t.inputSchema.required, t.name).toContain('cluster')
    // the console's reads are still there
    expect(tools.map((t) => t.name)).toContain('list_clusters')
  })

  test('a call of dashboards_search runs as the key\'s person, finds a dashboard of theirs and leaves an ai.mcp.call row', async ({ request }) => {
    needModule()
    const title = `E2E mcp module ${stamp()}`
    const created = await request.post('/api/v1/dashboards/', {
      headers: bearer(admin),
      data: {
        dashboard: {
          apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { name: `e2e-mcp-${stamp()}`, title, scope: { cluster: CLUSTER } },
          spec: { time: { from: 'now-1h', to: 'now' }, panels: { note: { kind: 'text', title: 'Note', options: { mode: 'markdown', content: 'e2e' } } }, layout: { items: [{ panel: 'note', x: 0, y: 0, w: 12, h: 3 }] } },
        },
        visibility: 'private', message: 'e2e mcp',
      },
    })
    expect(created.ok(), `a dashboard could not be made on ${CLUSTER}: ${created.status()} ${await created.text()}`).toBeTruthy()
    const id = (await created.json()).dashboard.metadata.id as string
    dashboards.push(id)
    // the newest 50 rows are a window that does not grow once it is full: a new row is one the window did not hold before
    const rows = async () => ((await (await request.get('/api/v1/auth/admin/audit-logs?action=ai.mcp.call&limit=50', { headers: bearer(admin) })).json()).items ?? []).map((r: unknown) => JSON.stringify(r)) as string[]
    const before = new Set(await rows())
    const key = await issueKey(request)
    const call = await rpc(request, key, 'tools/call', { name: 'dashboards_search', arguments: { cluster: CLUSTER, q: title } })
    expect(call.status(), await call.text()).toBe(200)
    const result = (await call.json()).result
    expect(result.isError, result.content?.[0]?.text).toBeFalsy()
    expect(result.content[0].text as string).toContain(title)
    const got = await rpc(request, key, 'tools/call', { name: 'dashboards_get', arguments: { cluster: CLUSTER, id } })
    const read = (await got.json()).result
    expect(read.isError, read.content?.[0]?.text).toBeFalsy()
    expect(read.content[0].text as string).toContain(id)
    // a new row that is one of the two calls above (tool in its `after`) by this key's person (the admin that made the key), not any row another worker wrote
    const mine = (r: string) => /tool\\?"\s*:\s*\\?"dashboards_(search|get)\\?"/.test(r) && r.includes(EMAIL)
    await expect.poll(async () => (await rows()).filter((r) => !before.has(r) && mine(r)).length, { timeout: 20_000 }).toBeGreaterThan(0)
  })

  test('a call of a write the module has (dashboards_create) is refused: it is not a tool of this server', async ({ request }) => {
    needModule()
    const key = await issueKey(request)
    for (const name of WRITES) {
      const call = await rpc(request, key, 'tools/call', { name, arguments: { cluster: CLUSTER } })
      const body = await call.json().catch(() => ({}))
      const refused = call.status() >= 400 || !!body.error || body.result?.isError === true
      expect(refused, `${name}: ${JSON.stringify(body).slice(0, 200)}`).toBe(true)
    }
  })

  test('with the dashboards module off a key is offered none of its tools', async ({ request }) => {
    // told by the run, not by the answer: the pass that turns the module off runs it (E2E_DASHBOARDS is not 1 there)
    test.skip(kitOn('E2E_DASHBOARDS'), 'the module-off pass runs this (E2E_DASHBOARDS is 1)')
    expect(moduleOn, `the dashboards module is on for ${CLUSTER} in the module-off pass`).toBe(false)
    const tools = await toolList(request, await issueKey(request))
    expect(tools.filter((t) => t.name.startsWith('dashboards_'))).toEqual([])
  })

  test('a token of an OAuth sign-in is offered none of the module\'s tools, and a call of one is refused', async ({ request }) => {
    needModule()
    const meta = await request.get('/.well-known/oauth-authorization-server', { failOnStatusCode: false })
    // off is a 404 or the web app's page (200, not JSON), as mcp-oauth.spec.ts reads it
    skipUnlessKit('E2E_MCP_OAUTH', meta.status() === 404 || (meta.status() === 200 && !(meta.headers()['content-type'] ?? '').includes('json')) ? 'mcp.oauth.enabled is off' : '')
    expect(meta.status(), 'the discovery document is served when mcp.oauth.enabled is on').toBe(200)
    const resource = (await (await request.get(`/.well-known/oauth-protected-resource${MCP}`)).json()).resource as string
    const reg = await request.post('/api/v1/auth/oauth/register', { data: { client_name: `e2e module tools ${stamp()}`, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })
    expect(reg.status()).toBe(201)
    const clientId = (await reg.json()).client_id as string
    const verifier = b64url(crypto.randomBytes(32))
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest())
    try {
      const consent = await request.post('/api/v1/auth/oauth/consent', {
        headers: bearer(admin),
        data: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource, scope: 'mcp:read', decision: 'allow', cluster_ids: [CLUSTER], role_ceiling: 'Read', expires_in_days: 1 },
      })
      expect(consent.status(), await consent.text()).toBe(200)
      const code = new URL((await consent.json()).redirect_to as string).searchParams.get('code') as string
      const tok = await request.post('/api/v1/auth/oauth/token', { form: { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, resource } })
      expect(tok.status(), await tok.text()).toBe(200)
      const access = (await tok.json()).access_token as string
      const tools = await toolList(request, access)
      expect(tools.map((t) => t.name)).toContain('list_clusters')
      expect(tools.filter((t) => t.name.startsWith('dashboards_'))).toEqual([])
      const call = await rpc(request, access, 'tools/call', { name: 'dashboards_search', arguments: { cluster: CLUSTER, q: 'x' } })
      const body = await call.json().catch(() => ({}))
      expect(call.status() >= 400 || !!body.error || body.result?.isError === true, JSON.stringify(body).slice(0, 200)).toBe(true)
    } finally {
      // the grant this client made is the person's to remove: removing it ends the token
      const grants = await request.get('/api/v1/auth/oauth/grants', { headers: bearer(admin), failOnStatusCode: false })
      const body = grants.ok() ? await grants.json() : {}
      const items = (Array.isArray(body) ? body : body.items ?? body.grants ?? []) as { id?: string | number }[]
      for (const g of items) {
        if (g.id !== undefined && JSON.stringify(g).includes(clientId)) await request.delete(`/api/v1/auth/oauth/grants/${g.id}`, { headers: bearer(admin), failOnStatusCode: false })
      }
    }
  })
})
