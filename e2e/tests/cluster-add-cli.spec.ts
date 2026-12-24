import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, bearer, login } from './dashboards-crud-support'
import { skipUnlessKit } from './kit-flag'

// Register cluster > CLI, from the window to a registered cluster, on a kind cluster this spec makes and deletes: the
// window makes a one-time code and the command, the script it points at runs against that cluster's kubeconfig (--server
// is the control plane's name on the docker network, which Kubeast reaches and the laptop's 127.0.0.1 is not), the window
// shows the host the script sent, and only the administrator's press registers it. Then the cluster's Check rows are ok,
// the three audit rows are there without the kubeconfig's content, the same code is refused (410), and the service
// account token Secret the script made is still there. Everything made is taken away at the end: the registration, what
// the script made (--remove) and the kind cluster. A heavy run, one cluster, in order. It is skipped on an install where
// auth.clusterRegisterCodes.enabled is off (the CLI tab is not offered there).
// kind and kubectl go to the kubeconfig file this spec writes (kind create cluster --kubeconfig), never the default one.

const NAME = `e2e-add-cli-${Date.now().toString(36)}`
const DISPLAY = `e2e-cli-${Date.now().toString(36)}`
const CONTEXT = `kind-${NAME}`
const SERVER = `https://${NAME}-control-plane:6443`
const SERVER_HOST = `${NAME}-control-plane:6443`
const TOKEN_SECRET = ['-n', 'kube-system', 'get', 'secret', 'kubeast-token']

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-cluster-add-cli-'))
const KUBECONFIG = path.join(work, 'kubeconfig')
const SCRIPT = path.join(work, 'kubeast-cluster-add.sh')

const kubectl = (args: string[]) => execFileSync('kubectl', ['--context', CONTEXT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, KUBECONFIG } })

type Row = { id: string; state: string; detail: string; verify?: string }
type Answer = { cached: boolean; sections: { id: string; rows: Row[] }[] }

async function auditRows(request: APIRequestContext, token: string, action: string): Promise<any[]> {
  const res = await request.get(`/api/v1/auth/admin/audit-logs?action=${encodeURIComponent(action)}&limit=200`, { headers: bearer(token) })
  expect(res.ok(), `audit list ${action}`).toBeTruthy()
  const body = await res.json()
  return (Array.isArray(body) ? body : body.items || []) as any[]
}

test.describe.configure({ mode: 'serial' })

test.describe('register cluster: the CLI way on a new kind cluster', () => {
  test.setTimeout(600_000)
  let admin = ''
  let codeId = ''
  let code = ''
  let clusterId = ''
  let script: ChildProcess | null = null
  let scriptOut = ''
  let scriptExit: Promise<number | null> = Promise.resolve(null)
  let created = false

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const mode = await (await request.get('/api/v1/system/deployment-mode', { headers: bearer(admin) })).json()
    skipUnlessKit('E2E_REGISTER_CODES', mode.cluster_register_codes !== true ? 'auth.clusterRegisterCodes.enabled is off on this install: the CLI tab is not offered' : '')
    execFileSync('kind', ['create', 'cluster', '--name', NAME, '--kubeconfig', KUBECONFIG, '--wait', '120s'], { stdio: 'pipe', timeout: 300_000 })
    created = true
  })

  test.afterAll(async ({ request }) => {
    if (script && script.exitCode === null) script.kill()
    if (!clusterId && admin) {
      // a test that failed after the press leaves no id: the registration is found by its name
      const res = await request.get('/api/v1/clusters', { headers: bearer(admin), failOnStatusCode: false })
      const body = res.ok() ? await res.json() : []
      clusterId = ((Array.isArray(body) ? body : body.items ?? []) as { id: string; display_name: string }[]).find((c) => c.display_name === DISPLAY)?.id ?? ''
    }
    if (clusterId) await request.delete(`/api/v1/clusters/${clusterId}`, { headers: bearer(admin), failOnStatusCode: false })
    if (created) {
      try {
        if (fs.existsSync(SCRIPT)) execFileSync('bash', [SCRIPT, '--remove', '--yes', '--context', CONTEXT], { stdio: 'pipe', env: { ...process.env, KUBECONFIG } })
      } catch { /* the cluster is deleted next */ }
      try {
        execFileSync('kind', ['delete', 'cluster', '--name', NAME, '--kubeconfig', KUBECONFIG], { stdio: 'pipe' })
      } catch { /* nothing more to take away */ }
    }
    fs.rmSync(work, { recursive: true, force: true })
  })

  test('the window makes the code and the command, the script hands over the server, and the press registers it', async ({ page, request }) => {
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId('register-cluster-btn').click(ACT)
    const dialog = page.getByTestId('register-cluster-dialog')
    await expect(dialog).toBeVisible(ACT)
    await dialog.getByTestId('register-tab-cli').click(ACT)
    await dialog.getByTestId('register-name').fill(DISPLAY)
    await dialog.getByTestId('register-cli-context').fill(CONTEXT)

    const [made] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/clusters/register-codes' && r.request().method() === 'POST', ACT),
      dialog.getByTestId('register-cli-make').click(ACT),
    ])
    expect(made.status()).toBe(201)
    const madeBody = await made.json()
    codeId = madeBody.id
    code = madeBody.code
    expect(code).toMatch(/^kbr_/)

    const command = (await dialog.getByTestId('register-cli-command').textContent()) ?? ''
    expect(command).toContain('/downloads/kubeast-cluster-add.sh')
    expect(command).toContain(`KUBEAST_REGISTER_CODE=${code}`)
    expect(command).toContain(`--context ${CONTEXT}`)
    await expect(dialog.getByTestId('register-cli-waiting')).toBeVisible(ACT)
    const url = /--url (\S+)/.exec(command)?.[1]?.replace(/^'|'$/g, '')
    expect(url, command).toBeTruthy()

    // the file the command downloads
    const file = await request.get('/downloads/kubeast-cluster-add.sh')
    expect(file.status()).toBe(200)
    fs.writeFileSync(SCRIPT, await file.body(), { mode: 0o700 })

    // the script runs on this laptop against the new cluster and waits for the window
    script = spawn('bash', [SCRIPT, '--url', url!, '--context', CONTEXT, '--server', SERVER, '--yes'], {
      env: { ...process.env, KUBECONFIG, KUBEAST_REGISTER_CODE: code },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    script.stdout?.on('data', (d) => { scriptOut += String(d) })
    script.stderr?.on('data', (d) => { scriptOut += String(d) })
    scriptExit = new Promise((resolve) => script!.on('close', resolve))

    await expect(dialog.getByTestId('register-cli-received')).toBeVisible({ timeout: 180_000 })
    await expect(dialog.getByTestId('register-cli-host')).toHaveText(SERVER_HOST, ACT)
    // nothing is registered until the administrator presses
    const before = await (await request.get('/api/v1/clusters', { headers: bearer(admin) })).json()
    const listed = ((Array.isArray(before) ? before : before.items) as { display_name: string }[]).map((c) => c.display_name)
    expect(listed).not.toContain(DISPLAY)

    await dialog.getByTestId('register-cli-register').click(ACT)
    // the press closes the window and opens the new cluster's connection check (Clusters.tsx onRegistered)
    await expect(dialog).toBeHidden({ timeout: 60_000 })
    await expect(page.getByTestId('cluster-check')).toContainText(DISPLAY, { timeout: 60_000 })
    expect(await scriptExit, scriptOut).toBe(0)
    expect(scriptOut).not.toContain(code)

    const after = await (await request.get('/api/v1/clusters', { headers: bearer(admin) })).json()
    const found = ((Array.isArray(after) ? after : after.items) as { id: string; display_name: string }[]).find((c) => c.display_name === DISPLAY)
    expect(found, 'the cluster is registered').toBeTruthy()
    clusterId = found!.id
  })

  test('Check: each connection and RBAC row says what this install finds on the new cluster, and there is no viewer proxy row', async ({ request }) => {
    let answer = {} as Answer
    await expect.poll(async () => {
      const res = await request.get(`/api/v1/cluster/connection-check?cluster=${encodeURIComponent(clusterId)}`, { headers: bearer(admin) })
      expect(res.status(), await res.text()).toBe(200)
      answer = await res.json()
      return answer.cached
    }, { timeout: 90_000, intervals: [3_000] }).toBe(false)
    // this install (deploy/kind/values.yaml: AI and alert investigation on, custom role groups, sharedReadChecks on) on a new
    // kind cluster the script prepared, every row by id: a row missing or added fails too
    const want: Record<string, Record<string, string>> = {
      connection: { api_server: 'ok', kube_system_uid: 'ok', credential_identity: 'ok', server_version_needs: 'ok' },
      rbac: {
        viewer_reads: 'ok', viewer_no_secrets: 'ok', operator_writes: 'ok', admin_all: 'ok', cache_rbac_watch: 'ok',
        investigator: 'ok', custom_role_groups: 'ok',
        flowschemas: 'off', // the script makes none (multicluster.flowSchemas is off by default)
        shared_read_checks: 'manual', // the API cannot answer its premise: its check is run by hand below
      },
    }
    const all = answer.sections.flatMap((s) => s.rows)
    for (const [section, states] of Object.entries(want)) {
      const rows = (answer.sections.find((s) => s.id === section)?.rows ?? []).filter((r) => !r.id.startsWith('viewer_proxy_'))
      expect(Object.fromEntries(rows.map((r) => [r.id, r.state])), JSON.stringify(rows)).toEqual(states)
    }
    // the hand check of shared_read_checks: the row names it, and this cluster's API server authorizes with Node and RBAC only
    expect(all.find((r) => r.id === 'shared_read_checks')?.verify ?? '').toContain("grep -E 'authorization-(mode|config)'")
    expect(kubectl(['-n', 'kube-system', 'get', 'pod', '-l', 'component=kube-apiserver', '-o', 'yaml'])).toContain('--authorization-mode=Node,RBAC')
    // no store Service is on a new kind cluster (Prometheus and OpenCost are missing), so there is no proxy row
    expect(all.filter((r) => r.id.startsWith('viewer_proxy_'))).toEqual([])
  })

  test('three audit rows, none holding the kubeconfig, and the same code is refused', async ({ request }) => {
    const create = (await auditRows(request, admin, 'admin.cluster.code.create')).find((r) => r.TargetID === codeId)
    expect(create, 'code.create row').toBeTruthy()
    expect(create.Result).toBe('success')
    const use = (await auditRows(request, admin, 'admin.cluster.code.use')).find((r) => r.TargetID === codeId && r.Result === 'success')
    expect(use, 'code.use row').toBeTruthy()
    expect(use.After?.server_host).toBe(SERVER_HOST)
    const register = (await auditRows(request, admin, 'admin.cluster.register')).find((r) => r.Result === 'success' && JSON.stringify(r).includes(clusterId))
    expect(register, 'register row').toBeTruthy()
    expect(register.After?.via).toBe('cli_code')

    // what the rows must not hold: the code, the token the script put in the kubeconfig, the CA
    const token = kubectl([...TOKEN_SECRET, '-o', 'go-template={{.data.token | base64decode}}']).trim()
    expect(token.length).toBeGreaterThan(20)
    const text = JSON.stringify([create, use, register])
    expect(text).not.toContain(code)
    expect(text).not.toContain(token)
    expect(text).not.toContain('certificate-authority-data')
    expect(text).not.toContain('kind: Config')

    const again = await request.put('/api/v1/clusters/register-code/credential', {
      headers: { 'X-Kubeast-Register-Code': code, 'Content-Type': 'application/json' },
      data: { kubeconfig_base64: 'e30=' },
      failOnStatusCode: false,
    })
    expect(again.status(), await again.text()).toBe(410)
  })

  test('the service account token Secret the script made is still there, and still a token', async () => {
    const secret = JSON.parse(kubectl([...TOKEN_SECRET, '-o', 'json']))
    expect(secret.type).toBe('kubernetes.io/service-account-token')
    expect(secret.metadata.annotations['kubernetes.io/service-account.name']).toBe('kubeast')
    expect(Object.keys(secret.data)).toContain('token')
    // the answer is the same after the registration's Check and a wait: nothing took the Secret away
    await new Promise((r) => setTimeout(r, 30_000))
    expect(kubectl([...TOKEN_SECRET, '-o', 'jsonpath={.type}'])).toBe('kubernetes.io/service-account-token')
  })
})
