import { test, expect, type APIRequestContext } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// GET /api/v1/clusters/target-rbac answers the RBAC the chart rendered for a cluster Kubeast does not run in, and it is
// what scripts/render-target-rbac.sh renders from the dev values, document for document, for the namespace Kubeast is
// installed in (a render without -n puts the service accounts' namespace as "default"). The answer holds no secret value.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PASSWORD = 'e2e-target-rbac-throwaway'
const NAMESPACE = process.env.KUBEAST_NAMESPACE || 'kubeast'
const ROOT = path.resolve(__dirname, '..', '..')

// The values scripts/kind-deploy.sh installs with.
function devValues(): string[] {
  const files = ['deploy/kind/values.yaml', 'deploy/kind/values.local.yaml'].filter((f) => fs.existsSync(path.join(ROOT, f)))
  return files.flatMap((f) => ['-f', path.join(ROOT, f)])
}

type Headers = Record<string, string>

async function login(request: APIRequestContext, email: string, password: string): Promise<Headers> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}`).toBeTruthy()
  return { Authorization: `Bearer ${sessionToken(res)}`, 'X-Requested-With': 'XMLHttpRequest' }
}

// One entry per document: comments, blank lines and indentation left out, sorted (helm template orders by kind).
function documents(text: string): string[] {
  return text
    .split(/^---$/m)
    .map((d) =>
      d
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
        .join('\n'),
    )
    .filter(Boolean)
    .sort()
}

// The second dev cluster's context, as scripts/add-kind-cluster.sh names it.
function secondClusterKubeconfig(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-target-rbac-'))
  const file = path.join(dir, 'kubeconfig')
  fs.writeFileSync(file, execFileSync('kind', ['get', 'kubeconfig', '--name', runKind('kubeast-b')], { encoding: 'utf8' }), { mode: 0o600 })
  return file
}

test.describe('target RBAC for the Register cluster window', () => {
  test('the answer is what the render script prints from the dev values', async ({ request }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const res = await request.get('/api/v1/clusters/target-rbac', { headers: admin })
    expect(res.status()).toBe(200)
    expect(res.headers()['cache-control']).toMatch(/^no-store/)
    const body = await res.json()
    expect(body.available, `the chart mounts the ConfigMap on this install: ${body.reason ?? ''}`).toBe(true)
    expect(typeof body.chart_version).toBe('string')

    const printed = execFileSync(path.join(ROOT, 'scripts/render-target-rbac.sh'), ['-n', NAMESPACE, ...devValues()], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    expect(documents(body.rbac)).toEqual(documents(printed))

    expect(body.credential).toContain('type: kubernetes.io/service-account-token')
    expect(body.credential).toContain('name: kubeast-impersonator-sa')
    expect(body.credential).not.toMatch(/^\s*(token|ca\.crt|data|stringData):/m)
  })

  test('the RBAC and the credential apply to the second cluster (server dry run)', async ({ request }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const body = await (await request.get('/api/v1/clusters/target-rbac', { headers: admin })).json()
    expect(body.available).toBe(true)
    const kubeconfig = secondClusterKubeconfig()
    try {
      for (const [name, text] of [['rbac', body.rbac], ['credential', body.credential]] as const) {
        const out = execFileSync('kubectl', ['--kubeconfig', kubeconfig, 'apply', '--dry-run=server', '-f', '-'], {
          input: text,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        expect(out, `${name} dry-run output`).toContain('(server dry run)')
      }
    } finally {
      fs.rmSync(path.dirname(kubeconfig), { recursive: true, force: true })
    }
  })

  test('a person without a cluster registration permission is refused, and so is a request with no token', async ({ request, playwright, baseURL }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const roles = await (await request.get('/api/v1/auth/roles', { headers: admin })).json()
    const member = ((Array.isArray(roles) ? roles : roles.items) as Array<{ id: number; name: string }>).find((r) => r.name === 'Member')!.id
    const email = `e2e-target-rbac-${Date.now().toString(36)}@kubeast.local`
    const created = await request.post('/api/v1/auth/admin/users', { headers: admin, data: { name: 'E2E target rbac', email, password: PASSWORD, role_id: member } })
    expect(created.status(), await created.text()).toBe(201)
    const userId = (await created.json()).id as string
    // a context of its own: the project's stored admin cookie is not sent
    const bare = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
    try {
      const person = await login(bare, email, PASSWORD)
      const refused = await bare.get('/api/v1/clusters/target-rbac', { headers: person, failOnStatusCode: false })
      expect(refused.status()).toBe(403)
      expect(await refused.text()).not.toContain('ClusterRole')

      // the sign-in above set the session cookie in `bare`, which counts as a token: ask with a context that never signed in
      const nobody = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
      try {
        const none = await nobody.get('/api/v1/clusters/target-rbac', { failOnStatusCode: false })
        expect(none.status()).toBe(401)
      } finally {
        await nobody.dispose()
      }
    } finally {
      await bare.dispose()
      await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: admin, failOnStatusCode: false })
    }
  })
})
