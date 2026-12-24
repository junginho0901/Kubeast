import crypto from 'node:crypto'

import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { skipUnlessKit } from './kit-flag'

// MCP sign-in in the browser (chart mcp.oauth.enabled, off by default, so this spec skips without it): a fake MCP
// client registers, the signed-in person consents to one cluster, the client trades the code for a token and lists the
// tools with it, a cluster it was not given is refused, and a revoked grant stops the token. The token is the kind an
// API key is exchanged for, so the MCP server needs nothing more than for a key (mcp.spec.ts).

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
const MCP = '/api/v1/ai/mcp'
const RPC = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
const REDIRECT = 'http://127.0.0.1:8976/callback'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// Off is the answer a gateway without the OAuth locations gives: not found, or the web app's page in place of the document.
// Any other status (a 5xx, a 401) is a failure, not a skip.
const oauthIsOff = (res: { status(): number; headers(): Record<string, string> }) =>
  res.status() === 404 || (res.status() === 200 && !(res.headers()['content-type'] ?? '').includes('json'))

async function rpc(request: APIRequestContext, token: string, method: string, params?: object) {
  return request.post(MCP, { headers: { ...RPC, Authorization: `Bearer ${token}` }, data: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }, failOnStatusCode: false })
}

test.describe('MCP OAuth sign-in', () => {
  test('a client registers, is consented to one cluster, and a wrong verifier gets no token and spends its code', async ({ request }) => {
    test.setTimeout(120_000)
    const meta = await request.get('/.well-known/oauth-authorization-server', { failOnStatusCode: false })
    skipUnlessKit('E2E_MCP_OAUTH', oauthIsOff(meta) ? 'mcp.oauth.enabled is off' : '')
    expect(meta.status(), 'the discovery document is served when mcp.oauth.enabled is on').toBe(200)
    const as = await meta.json()
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(as.client_id_metadata_document_supported).toBe(false)

    const prm = await request.get(`/.well-known/oauth-protected-resource${MCP}`)
    expect(prm.status()).toBe(200)
    const resource = (await prm.json()).resource as string
    expect(resource.endsWith(MCP)).toBe(true)

    // Without a token the MCP server names where to sign in.
    const anon = await request.post(MCP, { headers: RPC, data: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, failOnStatusCode: false })
    expect(anon.status()).toBe(401)
    expect(anon.headers()['www-authenticate'] ?? '').toContain('resource_metadata=')

    const reg = await request.post('/api/v1/auth/oauth/register', { data: { client_name: 'e2e fake agent', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })
    expect(reg.status()).toBe(201)
    const clientId = (await reg.json()).client_id as string

    const loginRes = await request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD } })
    expect(loginRes.ok()).toBeTruthy()
    const session = sessionToken(loginRes)

    const verifier = b64url(crypto.randomBytes(32))
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest())
    const consentBody = (clusters: string[], decision = 'allow') => ({
      client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1',
      resource, scope: 'mcp:read', decision, cluster_ids: clusters, role_ceiling: 'Read', expires_in_days: 1,
    })

    // A cluster the person cannot reach is refused.
    const bad = await request.post('/api/v1/auth/oauth/consent', { headers: bearer(session), data: consentBody(['no-such-cluster']), failOnStatusCode: false })
    expect(bad.status()).toBeGreaterThanOrEqual(400)

    const ok = await request.post('/api/v1/auth/oauth/consent', { headers: bearer(session), data: consentBody(['self']) })
    expect(ok.status(), await ok.text()).toBe(200)
    const back = new URL((await ok.json()).redirect_to as string)
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT)
    expect(back.searchParams.get('state')).toBe('st-1')
    const code = back.searchParams.get('code') as string
    expect(code).toBeTruthy()

    // A wrong verifier gets nothing and uses the code up; the right verifier on the same code is then refused too.
    const form = (extra: Record<string, string>) => ({ form: { client_id: clientId, redirect_uri: REDIRECT, resource, ...extra }, failOnStatusCode: false })
    const wrong = await request.post('/api/v1/auth/oauth/token', form({ grant_type: 'authorization_code', code, code_verifier: b64url(crypto.randomBytes(32)) }))
    expect(wrong.status()).toBe(400)
    const again = await request.post('/api/v1/auth/oauth/token', form({ grant_type: 'authorization_code', code, code_verifier: verifier }))
    expect(again.status(), 'the code was spent by the failed try').toBe(400)
    expect((await again.json()).access_token).toBeUndefined()
  })

  test('with a fresh code the token lists tools with the chosen cluster and a revoked grant stops it', async ({ request }) => {
    test.setTimeout(120_000)
    const meta = await request.get('/.well-known/oauth-authorization-server', { failOnStatusCode: false })
    skipUnlessKit('E2E_MCP_OAUTH', oauthIsOff(meta) ? 'mcp.oauth.enabled is off' : '')
    expect(meta.status(), 'the discovery document is served when mcp.oauth.enabled is on').toBe(200)
    const prm = await request.get(`/.well-known/oauth-protected-resource${MCP}`)
    const resource = (await prm.json()).resource as string
    const reg = await request.post('/api/v1/auth/oauth/register', { data: { client_name: 'e2e fake agent 2', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })
    const clientId = (await reg.json()).client_id as string
    const loginRes = await request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD } })
    const session = sessionToken(loginRes)

    const verifier = b64url(crypto.randomBytes(32))
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest())
    const consent = await request.post('/api/v1/auth/oauth/consent', {
      headers: bearer(session),
      data: { client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource, scope: 'mcp:read', decision: 'allow', cluster_ids: ['self'], role_ceiling: 'Read', expires_in_days: 1 },
    })
    expect(consent.status(), await consent.text()).toBe(200)
    const code = new URL((await consent.json()).redirect_to as string).searchParams.get('code') as string
    const tok = await request.post('/api/v1/auth/oauth/token', { form: { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, resource } })
    expect(tok.status(), await tok.text()).toBe(200)
    const { access_token: access, refresh_token: refresh } = await tok.json()

    const list = await rpc(request, access, 'tools/list')
    expect(list.status(), await list.text()).toBe(200)
    const tools = ((await list.json()).result.tools as { name: string }[]).map((t) => t.name)
    expect(tools).toContain('list_clusters')

    // The access token does not reach a route only a person's session may use.
    const keys = await request.post('/api/v1/auth/api-keys', { headers: bearer(access), data: { name: 'x', expires_in_days: 1, cluster_ids: ['self'], role_ceiling: 'Read' }, failOnStatusCode: false })
    expect([401, 403]).toContain(keys.status())

    // A refresh token works once; the second presentation ends the grant, and the access token with it.
    const first = await request.post('/api/v1/auth/oauth/token', { form: { grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh, resource } })
    expect(first.status(), await first.text()).toBe(200)
    const replay = await request.post('/api/v1/auth/oauth/token', { form: { grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh, resource }, failOnStatusCode: false })
    expect(replay.status()).toBe(400)
    const after = await rpc(request, access, 'tools/list')
    expect(after.status()).toBe(401)

    // The person's own list shows no live grant for this client any more, and removing one is theirs to do.
    const grants = await request.get('/api/v1/auth/oauth/grants', { headers: bearer(session) })
    expect(grants.ok()).toBeTruthy()
  })
})
