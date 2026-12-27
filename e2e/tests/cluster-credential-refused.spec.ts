import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { bearer, login } from './dashboards-ui-support'
import { runKind } from './kind-names'

// A registered cluster whose API server stops accepting the credential Kubeast holds: the console stays signed in, the
// screens say which cluster refused, and another cluster still reads. The cluster registered is the run's own, by a
// ServiceAccount token that is deleted after registering; the registration and the account are removed at the end.

const name = `e2e-refused-${Date.now()}`
const account = name

function kubectl(): ((args: string[]) => string) | null {
  try {
    const kc = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-refused-')), 'kubeconfig')
    fs.writeFileSync(kc, execFileSync('kind', ['get', 'kubeconfig', '--name', runKind('kubeast')], { encoding: 'utf8' }), { mode: 0o600 })
    return (args) => execFileSync('kubectl', ['--kubeconfig', kc, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 })
  } catch {
    return null
  }
}

test.describe('a registered cluster that refuses its credential', () => {
  let admin = ''
  let k: ((args: string[]) => string) | null = null
  let id = ''
  let skip = ''

  const pods = (request: APIRequestContext, cluster: string) =>
    request.get(`/api/v1/cluster/namespaces/kube-system/pods?cluster=${cluster}`, { headers: bearer(admin), failOnStatusCode: false })

  test.beforeAll(async ({ request }) => {
    k = kubectl()
    if (!k) { skip = 'no kubeconfig of the run\'s kind cluster'; return }
    admin = await login(request)
    k(['create', 'serviceaccount', account, '-n', 'default'])
    const ca = k(['get', 'configmap', 'kube-root-ca.crt', '-n', 'default', '-o', 'jsonpath={.data.ca\\.crt}'])
    const token = k(['create', 'token', account, '-n', 'default', '--duration=1h']).trim()
    const kubeconfig = JSON.stringify({
      apiVersion: 'v1', kind: 'Config', 'current-context': 'c',
      clusters: [{ name: 'c', cluster: { server: 'https://kubernetes.default.svc', 'certificate-authority-data': Buffer.from(ca).toString('base64') } }],
      contexts: [{ name: 'c', context: { cluster: 'c', user: 'u' } }],
      users: [{ name: 'u', user: { token } }],
    })
    const res = await request.post('/api/v1/clusters', { headers: bearer(admin), data: { mode: 'external', display_name: name, kubeconfig }, failOnStatusCode: false })
    // an install that holds the in-cluster API to be Kubeast's own refuses a second name for it
    if (res.status() === 409) { skip = `the registry refused this kubeconfig: ${await res.text()}`; return }
    expect(res.status(), await res.text()).toBeLessThan(300)
    id = (await res.json()).id
    k(['delete', 'serviceaccount', account, '-n', 'default'])
    // the API server keeps a token review for a few seconds
    await expect.poll(async () => (await pods(request, id)).status(), { timeout: 90_000, intervals: [2_000] }).toBe(502)
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await request.delete(`/api/v1/clusters/${id}`, { headers: bearer(admin), failOnStatusCode: false })
    k?.(['delete', 'serviceaccount', account, '-n', 'default', '--ignore-not-found'])
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('the answer names the cluster, and is not a sign-out', async ({ request }) => {
    const res = await pods(request, id)
    expect(res.status()).toBe(502)
    expect(await res.json()).toMatchObject({ code: 'cluster_credentials_refused', cluster: id })
    expect((await request.get('/api/v1/auth/me', { headers: bearer(admin) })).status()).toBe(200)
    expect((await pods(request, 'self')).status()).toBe(200)
  })

  test('the screens stay signed in, say which cluster, and read again on another', async ({ page }) => {
    const said = page.getByText(`Cluster ${id} refused Kubeast's credentials`).first()
    for (const path of ['/workloads/pods', '/workloads/deployments', '/cluster/namespaces']) {
      await page.goto(`${path}?cluster=${id}`)
      await expect(said, path).toBeVisible({ timeout: 40_000 })
      expect(new URL(page.url()).pathname, path).toBe(path)
    }
    await page.goto('/workloads/pods?cluster=self')
    await expect(page.getByRole('row').filter({ hasText: 'kube-system' }).first()).toBeVisible({ timeout: 30_000 })
    await expect(said).toHaveCount(0)
  })
})
