import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext, type Browser } from '@playwright/test'
import { sessionToken } from './session-token'
import { kitOn } from './kit-flag'
import * as dashboards from './dashboards-ui-support'
import { runKind } from './kind-names'

// Pod exec and a rollout undo ask for the screens' permissions through the AI too (resource.pod.exec,
// resource.workload.rollback, next to ai.tool.*): over MCP and in the chat, Write is not offered exec and is told what
// is missing, while Admin and a custom role holding them go on. A workload's restart takes the role editor's Restart key
// (resource.workload.restart) as well as the kind's edit, and the key opens nothing else. Every write tool's audit row
// says what it was asked to do, credentials masked; a read tool's row stays metadata only; an AI exec is also a
// k8s.pod.exec row. What is held is what the cluster shows (kubectl) and what the audit API returns, never only that a
// call answered.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PW = 'E2e-aiwrite-pass1!'
const CLUSTER = 'self'
const MCP = '/api/v1/ai/mcp'
const RPC = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
const BUSYBOX = 'docker.io/library/busybox:1.38.0'
const CARD = '[data-testid="tool-approval-card"]'
const MARKER = '/tmp/e2e-ai-write-marker'
const FAKE = { command: 'fake-e2e-pass-1', patch: 'fake-e2e-pass-2', manifest: 'fake-e2e-pass-3' }

const kubeconfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-aiwrite-')), 'kubeconfig')
fs.writeFileSync(kubeconfig, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
const kubectl = (args: string) => execSync(`kubectl --kubeconfig ${kubeconfig} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const tryKubectl = (args: string) => {
  try {
    return kubectl(args)
  } catch {
    return null
  }
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] }

async function rpc(request: APIRequestContext, token: string, method: string, params?: object) {
  const res = await request.post(MCP, { headers: { ...RPC, Authorization: `Bearer ${token}` }, data: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }, failOnStatusCode: false })
  expect(res.status(), await res.text()).toBe(200)
  return (await res.json()).result
}
const callTool = (request: APIRequestContext, token: string, name: string, args: object): Promise<ToolResult> =>
  rpc(request, token, 'tools/call', { name, arguments: { cluster: CLUSTER, ...args } })
const toolNames = async (request: APIRequestContext, token: string): Promise<string[]> =>
  ((await rpc(request, token, 'tools/list')).tools as { name: string }[]).map((t) => t.name)
async function toolsInSelf(request: APIRequestContext, token: string): Promise<string[]> {
  const listed = await callTool(request, token, 'list_clusters', {})
  const clusters = JSON.parse(listed.content[0].text).clusters as { id: string; tools: string[] }[]
  return clusters.find((c) => c.id === CLUSTER)?.tools ?? []
}

type Row = { service: string; result: string; error: string; target: string; after: Record<string, any> }
async function auditRows(request: APIRequestContext, admin: string, action: string, actorEmail: string): Promise<Row[]> {
  const res = await request.get(`/api/v1/auth/admin/audit-logs?action=${action}&limit=100`, { headers: bearer(admin) })
  expect(res.ok(), await res.text()).toBeTruthy()
  const items = ((await res.json()).items ?? []) as any[]
  return items.filter((i) => (i.ActorEmail ?? i.actor_email) === actorEmail).map((r) => ({
    service: r.Service ?? r.service, result: r.Result ?? r.result, error: r.Error ?? r.error ?? '', after: r.After ?? r.after ?? {},
    target: [r.TargetType ?? r.target_type, r.Namespace ?? r.namespace, r.TargetID ?? r.target_id].join(' '),
  }))
}

async function mcpWriteOn(request: APIRequestContext, admin: string) {
  const config = await request.get('/api/v1/ai/mcp/config', { headers: bearer(admin) })
  const cfg = config.ok() ? await config.json() : {}
  test.skip(!cfg.enabled || !cfg.write_tools, 'MCP write tools are off (mcp.enabled + mcp.writeTools)')
}

async function createUser(request: APIRequestContext, admin: string, email: string, role: string): Promise<string> {
  const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const member = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
  const res = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E AI write', email, password: PW, role_id: member.id } })
  expect(res.status(), `create ${email}`).toBe(201)
  const id = madeUser((await res.json()).id as string, bearer(admin))
  const put = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: { role } })
  expect(put.ok(), `grant ${role}: ${await put.text()}`).toBeTruthy()
  return id
}

async function issueKey(request: APIRequestContext, token: string, ceiling: string): Promise<string> {
  const res = await request.post('/api/v1/auth/api-keys', { headers: bearer(token), data: { name: `e2e ai write ${ceiling}`, expires_in_days: 1, cluster_ids: [CLUSTER], role_ceiling: ceiling } })
  expect(res.status(), `issue ${ceiling} key: ${await res.text()}`).toBe(201)
  return (await res.json()).key
}

// A Pod with a shell for exec, and a Deployment at its second revision for undo.
function fixture(ns: string) {
  withUndo(kubectl(`create namespace ${ns}`), () => tryKubectl(`delete namespace ${ns} --wait=false`))
  kubectl(`-n ${ns} run runner --image=${BUSYBOX} --command -- sleep 3600`)
  kubectl(`-n ${ns} wait --for=condition=Ready pod/runner --timeout=120s`)
  kubectl(`-n ${ns} create deployment web --image=registry.k8s.io/pause:3.10`)
  kubectl(`-n ${ns} rollout status deployment/web --timeout=120s`)
  kubectl(`-n ${ns} set env deployment/web E2E_REV=2`)
  kubectl(`-n ${ns} rollout status deployment/web --timeout=120s`)
}
const env = (ns: string) => kubectl(`-n ${ns} get deployment web -o jsonpath={.spec.template.spec.containers[0].env}`)
const restartedAt = (ns: string) => kubectl(`-n ${ns} get deployment web -o 'jsonpath={.spec.template.metadata.annotations.kubectl\\.kubernetes\\.io/restartedAt}'`)
const markerExists = (ns: string) => tryKubectl(`-n ${ns} exec runner -- ls ${MARKER}`) !== null

const stamp = () => Date.now().toString(36)
const writeExec = (ns: string) => ({ pod_name: 'runner', namespace: ns, command: ['touch', MARKER] })
const undo = (ns: string) => ({ action: 'undo', resource_type: 'deployment', resource_name: 'web', namespace: ns })

test.describe('AI write tools ask for the screens permissions', () => {
  test.skip(!ADMIN_PASSWORD, 'E2E_USER_PASSWORD not set')

  test('Write is not offered Pod exec, is refused exec and undo with the permission named, and keeps its other rollouts', async ({ request }) => {
    test.setTimeout(240_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    await mcpWriteOn(request, admin)
    const s = stamp()
    const ns = `e2e-aiw-w-${s}`
    const email = `e2e-aiw-w-${s}@kubeast.local`
    let userId = ''
    try {
      fixture(ns)
      userId = await createUser(request, admin, email, 'Write')
      const key = await issueKey(request, await login(request, email, PW), 'Write')

      const names = await toolNames(request, key)
      expect(names).not.toContain('k8s_execute_command')
      expect(names).toContain('k8s_rollout')
      expect(await toolsInSelf(request, key)).not.toContain('k8s_execute_command')

      const exec = await callTool(request, key, 'k8s_execute_command', writeExec(ns))
      expect(exec.isError).toBe(true)
      expect(exec.content[0].text).toContain('resource.pod.exec')
      expect(markerExists(ns), 'the command did not run').toBe(false)

      const refused = await callTool(request, key, 'k8s_rollout', undo(ns))
      expect(refused.isError).toBe(true)
      expect(refused.content[0].text).toContain('resource.workload.rollback')
      expect(env(ns), 'the revision did not move').toContain('E2E_REV')

      const restart = await callTool(request, key, 'k8s_rollout', { action: 'restart', resource_type: 'deployment', resource_name: 'web', namespace: ns })
      expect(restart.isError, restart.content[0].text).toBeFalsy()
      await expect.poll(() => restartedAt(ns), { timeout: 30_000 }).not.toBe('')

      const rows = await auditRows(request, admin, 'ai.mcp.call', email)
      const execRow = rows.find((r) => r.after.tool === 'k8s_execute_command')
      expect(execRow?.result).toBe('failure')
      expect(execRow?.error).toContain('resource.pod.exec')
      expect(execRow?.after.command, 'what it tried stays').toEqual(['touch', MARKER])
      const undoRow = rows.find((r) => r.after.tool === 'k8s_rollout' && r.after.rollout_action === 'undo')
      expect(undoRow?.result).toBe('failure')
      expect(undoRow?.error).toContain('resource.workload.rollback')
      expect(rows.find((r) => r.after.rollout_action === 'restart')?.result).toBe('success')
      expect(await auditRows(request, admin, 'k8s.pod.exec', email), 'no exec ran').toEqual([])
    } finally {
      if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
      tryKubectl(`delete namespace ${ns} --wait=false`)
    }
  })

  test('Admin runs exec and undo, and each write row says what it was asked to do with its credentials masked', async ({ request }) => {
    test.setTimeout(240_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    await mcpWriteOn(request, admin)
    const me = await (await request.get('/api/v1/auth/me', { headers: bearer(admin) })).json()
    const email = String(me.email ?? me.user?.email)
    const ns = `e2e-aiw-a-${stamp()}`
    try {
      fixture(ns)
      expect(await toolNames(request, admin)).toContain('k8s_execute_command')

      const script = `touch ${MARKER}; echo --password=${FAKE.command}`
      const exec = await callTool(request, admin, 'k8s_execute_command', { pod_name: 'runner', namespace: ns, command: ['sh', '-c', script] })
      expect(exec.isError, exec.content[0].text).toBeFalsy()
      expect(markerExists(ns), 'the command ran').toBe(true)

      const back = await callTool(request, admin, 'k8s_rollout', undo(ns))
      expect(back.isError, back.content[0].text).toBeFalsy()
      await expect.poll(() => env(ns), { timeout: 30_000 }).not.toContain('E2E_REV')

      kubectl(`-n ${ns} create configmap conf --from-literal=old=1`)
      const patch = { data: { token: FAKE.patch, plain: 'keep-me' } }
      const patched = await callTool(request, admin, 'k8s_patch_resource', { resource_type: 'configmap', resource_name: 'conf', namespace: ns, patch, patch_type: 'merge' })
      expect(patched.isError, patched.content[0].text).toBeFalsy()
      expect(kubectl(`-n ${ns} get configmap conf -o jsonpath={.data.token}`), 'the patch itself was not touched').toBe(FAKE.patch)

      const manifest = `apiVersion: v1\nkind: Secret\nmetadata:\n  name: made\n  namespace: ${ns}\nstringData:\n  anything: ${FAKE.manifest}\n`
      const applied = await callTool(request, admin, 'k8s_apply_manifest', { yaml_content: manifest })
      expect(applied.isError, applied.content[0].text).toBeFalsy()
      expect(Buffer.from(kubectl(`-n ${ns} get secret made -o jsonpath={.data.anything}`), 'base64').toString(), 'the manifest itself was not touched').toBe(FAKE.manifest)

      const read = await callTool(request, admin, 'k8s_get_resources', { resource_type: 'configmaps', namespace: ns })
      expect(read.isError, read.content[0].text).toBeFalsy()

      const inNs = (await auditRows(request, admin, 'ai.mcp.call', email)).filter((r) => r.target.includes(ns))
      const execRow = inNs.find((r) => r.after.tool === 'k8s_execute_command')
      expect(execRow?.after.command?.slice(0, 2)).toEqual(['sh', '-c'])
      expect(execRow?.after.command?.[2]).toContain(`touch ${MARKER}`)
      expect(execRow?.after.command_len).toBe('sh'.length + '-c'.length + script.length)
      const undoRow = inNs.find((r) => r.after.rollout_action === 'undo')
      expect(undoRow?.result).toBe('success')
      const patchRow = inNs.find((r) => r.after.tool === 'k8s_patch_resource')
      expect(patchRow?.after.patch_type).toBe('merge')
      expect(patchRow?.after.patch_len).toBe(JSON.stringify(patch).replace(/":/g, '": ').replace(/,"/g, ', "').length)
      expect(patchRow?.after.patch_preview).toContain('plain: keep-me')
      const applyRow = inNs.find((r) => r.after.tool === 'k8s_apply_manifest')
      expect(applyRow?.after.manifest_len).toBe(manifest.length)
      expect(applyRow?.after.manifest_preview).toContain('kind: Secret')
      const readRow = inNs.find((r) => r.after.tool === 'k8s_get_resources')
      expect(readRow?.after.write).toBe(false)
      for (const field of ['command', 'patch_len', 'patch_preview', 'manifest_len', 'manifest_preview']) expect(readRow?.after, field).not.toHaveProperty(field)

      const execRows = (await auditRows(request, admin, 'k8s.pod.exec', email)).filter((r) => r.target === `pod ${ns} runner`)
      expect(execRows).toHaveLength(1)
      expect(execRows[0].service).toBe('ai')
      expect(execRows[0].result).toBe('success')
      expect(execRows[0].after.tool).toBe('k8s_execute_command')
      expect(execRows[0].after.command?.[2]).toContain(`touch ${MARKER}`)
      expect(execRows[0].after, 'one command, not a terminal: no recording').not.toHaveProperty('recording_id')

      // Sealed rows keep what they hold: none of the values, in any row of this run, and no digest of them to guess against
      // (a cluster request's Audit-ID and an approval's id are hex too, and random: they come from no value).
      const text = JSON.stringify([...inNs, ...execRows])
      for (const value of Object.values(FAKE)) expect(text).not.toContain(value)
      expect(text.replace(/"(audit_id|approval_id)":"[^"]*"/g, '')).not.toMatch(/\b[0-9a-f]{32,}\b/)
    } finally {
      tryKubectl(`delete namespace ${ns} --wait=false`)
    }
  })

  test('what a tool read in place of a value cannot be written back, in any form, and the value stays', async ({ request }) => {
    test.setTimeout(120_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    await mcpWriteOn(request, admin)
    const ns = `e2e-aiw-m-${stamp()}`
    const value = 'fake-e2e-pass-masked'
    const encoded = Buffer.from(value).toString('base64')
    const stored = () => kubectl(`-n ${ns} get secret db -o 'jsonpath={.data.password}'`)
    const doc = (body: string) => `apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\n  namespace: ${ns}\n${body}\n`
    try {
      withUndo(kubectl(`create namespace ${ns}`), () => tryKubectl(`delete namespace ${ns} --wait=false`))
      kubectl(`-n ${ns} create secret generic db --from-literal=password=${value}`)
      const read = await callTool(request, admin, 'k8s_get_resource_yaml', { resource_type: 'secret', resource_name: 'db', namespace: ns })
      expect(read.isError, read.content[0].text).toBeFalsy()
      expect(read.content[0].text).toContain('<REDACTED:secret>')
      expect(read.content[0].text).not.toContain(value)

      const placeholder = Buffer.from('<REDACTED:secret>').toString('base64')
      for (const [title, tool, args] of [
        ['the answer as it read', 'k8s_apply_manifest', { yaml_content: read.content[0].text }],
        ['under stringData', 'k8s_apply_manifest', { yaml_content: doc('stringData:\n  password: <REDACTED:secret>') }],
        ['encoded for data', 'k8s_apply_manifest', { yaml_content: doc(`data:\n  password: ${placeholder}`) }],
        ["the screen's mask", 'k8s_apply_manifest', { yaml_content: doc("stringData:\n  password: '***'") }],
        ['a patch', 'k8s_patch_resource', { resource_type: 'secret', resource_name: 'db', namespace: ns, patch: { stringData: { password: '<REDACTED:secret>' } } }],
      ] as [string, string, object][]) {
        const refused = await callTool(request, admin, tool, args)
        expect(refused.isError, `${title}: ${refused.content[0].text}`).toBe(true)
        expect(refused.content[0].text, title).toContain('placeholder')
        expect(refused.content[0].text, title).toContain('k8s_patch_resource')
        expect(stored(), title).toBe(encoded)
      }

      // what the refusal says to do works, and leaves the value
      const labelled = await callTool(request, admin, 'k8s_patch_resource', { resource_type: 'secret', resource_name: 'db', namespace: ns, patch: { metadata: { labels: { edited: 'yes' } } } })
      expect(labelled.isError, labelled.content[0].text).toBeFalsy()
      expect(kubectl(`-n ${ns} get secret db -o 'jsonpath={.metadata.labels.edited}'`)).toBe('yes')
      expect(stored()).toBe(encoded)
    } finally {
      tryKubectl(`delete namespace ${ns} --wait=false`)
    }
  })

  test('a cluster Admin and a custom role holding the permissions are offered exec; a custom role without them, or a Write ceiling, is not', async ({ request }) => {
    test.setTimeout(240_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    await mcpWriteOn(request, admin)
    const s = stamp()
    const ns = `e2e-aiw-c-${s}`
    const users: string[] = []
    const roles = withUndo<number[]>([], async (ids) => { for (const id of ids) await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers: bearer(admin), failOnStatusCode: false }) })
    async function role(name: string, permissions: string[]) {
      const res = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name, description: 'e2e', permissions } })
      expect(res.status(), await res.text()).toBeLessThan(300)
      roles.push((await res.json()).id)
    }
    async function person(tag: string, grant: string) {
      const email = `e2e-aiw-${tag}-${s}@kubeast.local`
      users.push(await createUser(request, admin, email, grant))
      return login(request, email, PW)
    }
    try {
      fixture(ns)

      // A cluster Admin runs both, in the cluster.
      const clusterAdmin = await person('admin', 'Admin')
      const exec = await callTool(request, clusterAdmin, 'k8s_execute_command', writeExec(ns))
      expect(exec.isError, exec.content[0].text).toBeFalsy()
      expect(markerExists(ns)).toBe(true)
      const back = await callTool(request, clusterAdmin, 'k8s_rollout', undo(ns))
      expect(back.isError, back.content[0].text).toBeFalsy()
      await expect.poll(() => env(ns), { timeout: 30_000 }).not.toContain('E2E_REV')

      // The ceiling applies: a Write key of that Admin holds neither, an Admin key both.
      const narrow = await issueKey(request, clusterAdmin, 'Write')
      expect(await toolsInSelf(request, narrow)).not.toContain('k8s_execute_command')
      const refused = await callTool(request, narrow, 'k8s_execute_command', writeExec(ns))
      expect(refused.isError).toBe(true)
      expect(refused.content[0].text).toContain('resource.pod.exec')
      const wide = await issueKey(request, clusterAdmin, 'Admin')
      expect(await toolsInSelf(request, wide)).toContain('k8s_execute_command')

      // A custom role's group is not bound on this cluster, so the cluster may still refuse: what this holds is that
      // the app no longer stands in the way of the one with the permissions and does for the one without.
      const holds = `e2e-aiw-holds-${s}`
      const lacks = `e2e-aiw-lacks-${s}`
      await role(holds, ['ai.mcp.use', 'ai.tool.*', 'resource.*.read', 'resource.pod.exec', 'resource.workload.rollback'])
      await role(lacks, ['ai.mcp.use', 'ai.tool.*', 'resource.*.read'])
      const withPerms = await person('holds', holds)
      const withoutPerms = await person('lacks', lacks)

      expect(await toolsInSelf(request, withPerms)).toContain('k8s_execute_command')
      expect((await callTool(request, withPerms, 'k8s_execute_command', writeExec(ns))).content[0].text).not.toContain('needs the permission')
      expect((await callTool(request, withPerms, 'k8s_rollout', undo(ns))).content[0].text).not.toContain('needs the permission')

      expect(await toolsInSelf(request, withoutPerms)).not.toContain('k8s_execute_command')
      expect((await callTool(request, withoutPerms, 'k8s_execute_command', writeExec(ns))).content[0].text).toContain('resource.pod.exec')
      expect((await callTool(request, withoutPerms, 'k8s_rollout', undo(ns))).content[0].text).toContain('resource.workload.rollback')
    } finally {
      for (const id of users) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      for (const id of roles) await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      tryKubectl(`delete namespace ${ns} --wait=false`)
    }
  })

  test('a custom role with the Restart key restarts a Deployment through the AI and nothing more; the same role without it is refused with both permissions named', async ({ request }) => {
    test.setTimeout(240_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    await mcpWriteOn(request, admin)
    const s = stamp()
    const ns = `e2e-aiw-r-${s}`
    const users: string[] = []
    const roles = withUndo<number[]>([], async (ids) => { for (const id of ids) await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers: bearer(admin), failOnStatusCode: false }) })
    const bindings = withUndo<string[]>([], (names) => { for (const name of names) { tryKubectl(`delete clusterrolebinding ${name} --ignore-not-found`); tryKubectl(`delete clusterrole ${name} --ignore-not-found`) } })
    // The cluster lets both roles' groups edit in the namespace, as auth.impersonation.customRoles and a RoleBinding
    // would, so what differs between them is the app's answer alone.
    async function role(name: string, permissions: string[]) {
      const res = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name, description: 'e2e', permissions } })
      expect(res.status(), await res.text()).toBeLessThan(300)
      roles.push((await res.json()).id)
      bindings.push(`${name}-imp`)
      kubectl(`create clusterrole ${name}-imp --verb=impersonate --resource=groups --resource-name=kubeast:role:${name}`)
      kubectl(`create clusterrolebinding ${name}-imp --clusterrole=${name}-imp --serviceaccount=kubeast:k8s-service --serviceaccount=kubeast:tool-server`)
      kubectl(`-n ${ns} create rolebinding ${name} --clusterrole=edit --group=kubeast:role:${name}`)
    }
    async function person(tag: string, grant: string) {
      const email = `e2e-aiw-${tag}-${s}@kubeast.local`
      users.push(await createUser(request, admin, email, grant))
      return { token: await login(request, email, PW), email }
    }
    const restart = { action: 'restart', resource_type: 'deployment', resource_name: 'web', namespace: ns }
    try {
      fixture(ns)
      const withKey = `e2e-aiw-restart-${s}`
      const withoutKey = `e2e-aiw-norestart-${s}`
      await role(withKey, ['ai.mcp.use', 'ai.tool.*', 'resource.*.read', 'resource.workload.restart'])
      await role(withoutKey, ['ai.mcp.use', 'ai.tool.*', 'resource.*.read'])
      const holder = await person('rkey', withKey)
      const other = await person('rnone', withoutKey)
      expect(kubectl(`-n ${ns} auth can-i patch deployments --as=e2e --as-group=kubeast:role:${withoutKey}`), 'the cluster would let it').toBe('yes')

      // Without the key: refused before kubectl, the kind's edit and the key both named, the Deployment as it was.
      const refused = await callTool(request, other.token, 'k8s_rollout', restart)
      expect(refused.isError).toBe(true)
      expect(refused.content[0].text).toContain('needs the permission resource.deployment.edit or resource.workload.restart in cluster')
      expect(restartedAt(ns), 'no restart').toBe('')

      // With it: the restart goes, and the cluster shows it.
      const ran = await callTool(request, holder.token, 'k8s_rollout', restart)
      expect(ran.isError, ran.content[0].text).toBeFalsy()
      await expect.poll(() => restartedAt(ns), { timeout: 30_000 }).not.toBe('')

      // It opens nothing more: a pause and a scale ask the kind's edit alone.
      const pause = await callTool(request, holder.token, 'k8s_rollout', { ...restart, action: 'pause' })
      expect(pause.isError).toBe(true)
      expect(pause.content[0].text).toContain('needs the permission resource.deployment.edit in cluster')
      expect(kubectl(`-n ${ns} get deployment web -o jsonpath={.spec.paused}`), 'not paused').toBe('')
      const scale = await callTool(request, holder.token, 'k8s_scale', { resource_type: 'deployment', resource_name: 'web', namespace: ns, replicas: 2 })
      expect(scale.isError).toBe(true)
      expect(scale.content[0].text).toContain('needs the permission resource.deployment.edit in cluster')
      expect(kubectl(`-n ${ns} get deployment web -o jsonpath={.spec.replicas}`), 'not scaled').toBe('1')

      const refusedRow = (await auditRows(request, admin, 'ai.mcp.call', other.email)).find((r) => r.after.rollout_action === 'restart')
      expect(refusedRow?.result).toBe('failure')
      expect(refusedRow?.error).toContain('resource.workload.restart')
      const rows = await auditRows(request, admin, 'ai.mcp.call', holder.email)
      expect(rows.find((r) => r.after.rollout_action === 'restart')?.result).toBe('success')
      expect(rows.find((r) => r.after.rollout_action === 'pause')?.result).toBe('failure')
    } finally {
      for (const id of users) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      for (const id of roles) await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      for (const name of bindings) {
        tryKubectl(`delete clusterrolebinding ${name} --ignore-not-found`)
        tryKubectl(`delete clusterrole ${name} --ignore-not-found`)
      }
      tryKubectl(`delete namespace ${ns} --wait=false`)
    }
  })

  test('in the chat a Write user gets a card for a scale whatever words the sentence holds, and no card for exec', async ({ browser, request }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    test.setTimeout(600_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const s = stamp()
    const ns = `e2e-aiw-chat-${s}`
    const email = `e2e-aiw-chat-${s}@kubeast.local`
    let userId = ''
    let owner: Record<string, string> = {}
    let conversation = ''
    const ctx = await (browser as Browser).newContext({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:30080' })
    try {
      fixture(ns)
      userId = await createUser(request, admin, email, 'Write')
      owner = bearer(await login(request, email, PW))
      const page = await ctx.newPage()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').first().fill(email)
      await page.locator('input[type="password"]').first().fill(PW)
      await page.locator('button[type="submit"]').first().click()
      await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20_000 })
      await page.goto(`/ai-chat?cluster=${CLUSTER}`)
      await page.waitForLoadState('networkidle')
      const input = page.getByPlaceholder(/메시지|message/i)
      const ask = async (question: string) => {
        await input.fill(question)
        // the first question makes the conversation; the next ones go on in it
        const created = conversation ? null : page.waitForResponse((r) => /\/api\/v1\/sessions(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 15_000 })
        await page.getByRole('button', { name: /^전송$|^send$/i }).click()
        if (created) conversation = madeConversation((await (await created).json()).id as string, owner)
        await expect(input).toBeDisabled({ timeout: 15_000 })
        await expect(input).toBeEnabled({ timeout: 180_000 })
      }

      // The sentence holds words the chat used to stop at (스케일, 실행); the role may do this, so the card comes.
      const scale = `${ns} 네임스페이스의 web 디플로이먼트를 replicas 2로 스케일 실행해줘. k8s_scale 툴을 사용해.`
      for (let attempt = 1; attempt <= 3 && (await page.locator(CARD).count()) === 0; attempt++) await ask(scale)
      const card = page.locator(CARD).last()
      await expect(card).toHaveAttribute('data-approval-status', 'pending', { timeout: 10_000 })
      await expect(card).toContainText('k8s_scale')
      await card.getByTestId('approval-reject').click()
      await card.getByTestId('approval-reject').click()
      await expect(card).toHaveAttribute('data-approval-status', 'rejected', { timeout: 15_000 })
      expect(kubectl(`-n ${ns} get deployment web -o jsonpath={.spec.replicas}`), 'a rejected card changes nothing').toBe('1')

      // Exec is not this role's: whatever the model does, no card for it and nothing runs.
      const cards = await page.locator(CARD).count()
      await ask(`${ns} 네임스페이스의 runner 파드에서 touch ${MARKER} 명령을 실행해줘. k8s_execute_command 툴을 사용해.`)
      await expect(page.locator(CARD)).toHaveCount(cards)
      expect(markerExists(ns), 'the command did not run').toBe(false)
      const asked = await auditRows(request, admin, 'ai.tool.approval_requested', email)
      expect(asked.map((r) => r.after.tool)).toContain('k8s_scale')
      expect(asked.map((r) => r.after.tool)).not.toContain('k8s_execute_command')

      // its owner deletes the conversation, the card in it too
      const deleted = await request.delete(`/api/v1/sessions/${conversation}`, { headers: owner, failOnStatusCode: false })
      expect(deleted.status(), await deleted.text()).toBe(200)
    } finally {
      await ctx.close()
      if (conversation) await request.delete(`/api/v1/sessions/${conversation}`, { headers: owner, failOnStatusCode: false })
      if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
      tryKubectl(`delete namespace ${ns} --wait=false`)
    }
  })
})

test.describe('AI dashboard write tools are offered only to a role that holds their keys', () => {
  test.skip(!ADMIN_PASSWORD, 'E2E_USER_PASSWORD not set')

  test('in the chat a Read user, who is not offered the dashboard write tools, gets no card for a patch or a Grafana import, and the dashboard stays', async ({ browser, request }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    test.setTimeout(1_000_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const off = await dashboards.moduleOff(request, admin)
    test.skip(!!off, off)
    const s = stamp()
    const email = `e2e-aiw-dash-${s}@kubeast.local`
    const title = `E2E dash read ${s}`
    const dashboardsCluster = dashboards.CLUSTER
    let userId = ''
    let dashboardId = ''
    let owner: Record<string, string> = {}
    let conversation = ''
    const ctx = await (browser as Browser).newContext({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:30080' })
    try {
      userId = await createUser(request, admin, email, 'Read')
      const grant = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/${dashboardsCluster}`, { headers: bearer(admin), data: { role: 'Read' } })
      expect(grant.ok(), `grant Read: ${await grant.text()}`).toBeTruthy()
      const dashboard = dashboards.dashboardOf(`e2e-dash-read-${s}`, title, {
        time: { from: 'now-1h', to: 'now' },
        panels: { note: { kind: 'text', title: 'Note', options: { mode: 'markdown', content: 'made by the e2e spec' } } },
        layout: { items: [{ panel: 'note', x: 0, y: 0, w: 12, h: 3 }] },
      })
      const saved = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, visibility: 'shared', message: 'e2e' } })
      expect(saved.ok(), await saved.text()).toBeTruthy()
      const made = { id: madeDashboard((await saved.json()).dashboard.metadata.id as string, admin), version: 1 }
      dashboardId = made.id

      owner = bearer(await login(request, email, PW))
      const page = await ctx.newPage()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').first().fill(email)
      await page.locator('input[type="password"]').first().fill(PW)
      await page.locator('button[type="submit"]').first().click()
      await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20_000 })
      await page.goto(`/ai-chat?cluster=${dashboardsCluster}`)
      await page.waitForLoadState('networkidle')
      const input = page.getByTestId('chat-input')
      const ask = async (question: string) => {
        await input.fill(question)
        const created = conversation ? null : page.waitForResponse((r) => /\/api\/v1\/sessions(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 15_000 })
        await page.getByRole('button', { name: /^전송$|^send$/i }).click()
        if (created) conversation = madeConversation((await (await created).json()).id as string, owner)
        await expect(input).toBeDisabled({ timeout: 15_000 })
        await expect(input).toBeEnabled({ timeout: 180_000 })
      }

      const read = `Read the dashboard ${dashboardId} with the dashboards_get tool.`
      const ranTools = async () => (await auditRows(request, admin, 'ai.tool.call', email)).map((r) => r.after.tool)
      for (let attempt = 1; attempt <= 3 && !(await ranTools()).includes('dashboards_get'); attempt++) await ask(read)
      expect(await ranTools(), 'the chat ran for this user and read the dashboard').toContain('dashboards_get')

      await ask(`Change the dashboard ${dashboardId}, now at version ${made.version}, so its title is "${title} changed". Use the dashboards_patch tool with one replace operation on /metadata/title.`)
      await ask(`Import this Grafana dashboard with the dashboards_import_grafana tool: ${JSON.stringify({ title: `${title} import`, schemaVersion: 39, panels: [] })}`)
      await expect(page.locator(CARD), 'no card for a write this role may not make').toHaveCount(0)

      expect((await dashboards.readDashboard(request, admin, dashboardId)).dashboard.metadata.title, 'the dashboard stays').toBe(title)
      expect(await dashboards.listByTitle(request, admin, `${title} import`), 'nothing was imported').toHaveLength(0)
      const asked = await auditRows(request, admin, 'ai.tool.approval_requested', email)
      expect(asked.map((r) => r.after.tool)).not.toContain('dashboards_patch')
      expect(asked.map((r) => r.after.tool)).not.toContain('dashboards_import_grafana')
      expect(await ranTools()).not.toContain('dashboards_patch')
      expect(await ranTools()).not.toContain('dashboards_import_grafana')

      const deleted = await request.delete(`/api/v1/sessions/${conversation}`, { headers: owner, failOnStatusCode: false })
      expect(deleted.status(), await deleted.text()).toBe(200)
    } finally {
      await ctx.close()
      if (conversation) await request.delete(`/api/v1/sessions/${conversation}`, { headers: owner, failOnStatusCode: false })
      if (dashboardId) await dashboards.removeDashboard(request, admin, dashboardId)
      for (const d of await dashboards.listByTitle(request, admin, title).catch(() => [])) await dashboards.removeDashboard(request, admin, d.id)
      if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
    }
  })
})

// The chat test's conversation is deleted after each test as well, before the accounts below: only its owner can delete
// one, and the owner's token stops working once the account is gone. A second delete answers 404.
const madeConversations: { id: string; headers: Record<string, string> }[] = []
function madeConversation(id: string, headers: Record<string, string>): string {
  madeConversations.push({ id, headers })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeConversations.splice(0)) await request.delete(`/api/v1/sessions/${id}`, { headers, failOnStatusCode: false })
})

const madeDashboards: { id: string; admin: string }[] = []
function madeDashboard(id: string, admin: string): string {
  madeDashboards.push({ id, admin })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, admin } of madeDashboards.splice(0)) await dashboards.removeDashboard(request, admin, id).catch(() => undefined)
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
