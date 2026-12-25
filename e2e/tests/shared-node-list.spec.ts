import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// Shared live node lists (features.sharedWatch with nodes on): five people keep the Nodes page of `self` open while a
// node is made, labelled, cordoned and deleted. Only those the cluster lets list and watch nodes across the cluster see
// it; the frames each socket gets are counted, and what each may do is asked of the cluster with kubectl auth can-i as
// the identity Kubeast names in X-Kubeast-Access. With E2E_SHARED_WATCH=1 (an install with the sharing on) the lists of
// those two join the hub (a RESYNC first, k8s-service's kubeast_ws_shared_subscribers), and turned off through
// PUT /api/v1/sharedwatch/off they go on from their own watch with the same rows. E2E_SHARED_REPLICAS=2 holds the
// same with two k8s-service pods, the counts summed over both.
//   A: Read on the cluster                       may list and watch nodes
//   B: Read limited to one namespace             no node list across the cluster
//   C: a custom role whose group may list nodes, not watch them
//   D: a custom role whose group may get, list and watch one node by name only
//   E: the admin

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const BASE = process.env.E2E_BASE_URL || 'http://localhost:30080'
const ON = process.env.E2E_SHARED_WATCH === '1'
const REPLICAS = Number(process.env.E2E_SHARED_REPLICAS || '1')
const CLUSTER = 'self'
const PW = 'E2e-sharednodes-pass1!'
const STAMP = Date.now().toString(36)
const NODES = '/api/v1/nodes'

const kubeconfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-sharednodes-')), 'kubeconfig')
fs.writeFileSync(kubeconfig, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
const kubectl = (args: string, input?: string) =>
  execSync(`kubectl --kubeconfig ${kubeconfig} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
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

type Frame = { at: number; type: string; path: string; query: string; event?: string; name?: string; object?: Record<string, unknown> }
type Person = { key: string; email: string; ctx: BrowserContext; page: Page; frames: Frame[]; sent: string[]; user: string; groups: string[] }

// One k8s-service pod's /metrics, read through the API server as the admin kubeconfig. Late in a whole run the text is
// past execSync's 1 MiB default (a histogram per route and status), so it has room for 64 MiB, and a read that fails is
// an error, never a count of 0.
function metricsOf(pod: string): string {
  try {
    return execSync(`kubectl --kubeconfig ${kubeconfig} get --raw /api/v1/namespaces/kubeast/pods/${pod}:8002/proxy/metrics`, {
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 << 20,
    })
  } catch (e) {
    throw new Error(`k8s-service ${pod}: /metrics could not be read: ${String((e as Error).message).split('\n')[0]}`)
  }
}

// k8s-service's /metrics, every pod
function metricSum(name: string): number {
  const pods = kubectl('-n kubeast get pods -l app=k8s-service --field-selector=status.phase=Running -o jsonpath={.items[*].metadata.name}').split(' ').filter(Boolean)
  let sum = 0
  for (const pod of pods) {
    const text = metricsOf(pod)
    for (const line of text.split('\n')) if (line.startsWith(`${name} `) || line.startsWith(`${name}{`)) sum += Number(line.split(' ').pop())
  }
  return sum
}

async function waitFor(what: string, ok: () => boolean | Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

async function openNodes(browser: Browser, key: string, email: string, password: string): Promise<Person> {
  const ctx = await browser.newContext({ baseURL: BASE, storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 }, locale: 'en-US' })
  const res = await ctx.request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${key}: ${res.status()}`).toBeTruthy()
  const answer = await ctx.request.get(`/api/v1/cluster/namespaces?cluster=${CLUSTER}`, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, failOnStatusCode: false })
  const header = answer.headers()['x-kubeast-access']
  expect(header, `X-Kubeast-Access for ${key}`).toBeTruthy()
  const access = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { user?: string; groups?: string[] }
  const page = await ctx.newPage()
  const p: Person = { key, email, ctx, page, frames: [], sent: [], user: access.user ?? '', groups: access.groups ?? [] }
  page.on('websocket', (ws) => {
    ws.on('framesent', ({ payload }) => p.sent.push(typeof payload === 'string' ? payload : payload.toString('utf8')))
    ws.on('framereceived', ({ payload }) => {
      try {
        const f = JSON.parse(typeof payload === 'string' ? payload : payload.toString('utf8'))
        if (f.path !== NODES) return
        p.frames.push({ at: Date.now(), type: f.type, path: f.path, query: f.query, event: f.data?.type, name: f.data?.object?.name, object: f.data?.object })
      } catch {
        // not a JSON frame
      }
    })
  })
  await page.goto(`/cluster/nodes?cluster=${CLUSTER}`)
  return p
}

const asked = (p: Person) => p.sent.some((s) => s.includes('"REQUEST"') && s.includes(`"${NODES}"`))
const dataOf = (p: Person, since: number, name?: string) => p.frames.filter((f) => f.at >= since && f.type === 'DATA' && (!name || f.name === name))
const canI = (verb: string, p: Person) =>
  tryKubectl(`auth can-i ${verb} nodes --as=${p.user} ${p.groups.map((g) => `--as-group=${g}`).join(' ')}`) === 'yes'

// a Node with no kubelet: the API server keeps it until it is deleted
function nodeChanges(name: string) {
  kubectl('create -f -', JSON.stringify({ apiVersion: 'v1', kind: 'Node', metadata: { name, labels: { 'kubeast.io/e2e': 'shared-node-list' } } }))
  kubectl(`label node ${name} kubeast.io/e2e-step=labelled`)
  kubectl(`cordon ${name}`)
  kubectl(`delete node ${name} --wait=true`)
}

test.describe('shared live node lists', () => {
  test('each person sees a node change only when the cluster lets them list and watch nodes', async ({ browser, request }) => {
    test.setTimeout(360_000)
    test.skip(!ADMIN_PASSWORD, 'E2E_USER_PASSWORD is not set')
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const pods = kubectl('-n kubeast get pods -l app=k8s-service --field-selector=status.phase=Running -o name').split('\n').filter(Boolean)
    expect(pods.length, 'k8s-service pods (E2E_SHARED_REPLICAS)').toBe(REPLICAS)

    const users: string[] = []
    const roles: number[] = []
    const cluster: string[] = []
    const people: Person[] = []
    const ns = `e2e-sharednodes-${STAMP}`
    const fake = (n: number) => `e2e-sharednodes-${STAMP}-${n}`
    const result: Record<string, unknown> = { on: ON, replicas: REPLICAS }
    try {
      kubectl(`create namespace ${ns}`)
      const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
      const member = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
      expect(member, 'the Member role').toBeTruthy()
      const person = async (key: string, grant: { role: string; namespaces?: string[] }) => {
        const email = `e2e-sharednodes-${key}-${STAMP}@kubeast.local`
        const made = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: `E2E shared nodes ${key}`, email, password: PW, role_id: member.id } })
        expect(made.status(), `create ${email}`).toBe(201)
        const id = (await made.json()).id as string
        users.push(id)
        const put = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: grant })
        expect(put.ok(), `grant ${key}: ${await put.text()}`).toBeTruthy()
        return email
      }
      // a custom role whose group the cluster binds by hand, as the chart's customRoles value renders it
      const custom = async (key: string, rule: string) => {
        const name = `e2e-sn-${key}-${STAMP}`
        const res = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name, description: 'e2e shared nodes', permissions: ['menu.cluster', 'resource.objects.read'] } })
        expect(res.status(), await res.text()).toBeLessThan(300)
        roles.push((await res.json()).id)
        cluster.push(`${name}-imp`, name)
        kubectl(`create clusterrole ${name}-imp --verb=impersonate --resource=groups --resource-name=kubeast:role:${name}`)
        kubectl(`create clusterrolebinding ${name}-imp --clusterrole=${name}-imp --serviceaccount=kubeast:k8s-service --serviceaccount=kubeast:tool-server`)
        kubectl(`create clusterrole ${name} ${rule}`)
        kubectl(`create clusterrolebinding ${name} --clusterrole=${name} --group=kubeast:role:${name}`)
        return name
      }
      const emailA = await person('a', { role: 'Read' })
      const emailB = await person('b', { role: 'Read', namespaces: [ns] })
      const emailC = await person('c', { role: await custom('c', '--verb=list --resource=nodes') })
      const emailD = await person('d', { role: await custom('d', `--verb=get,list,watch --resource=nodes --resource-name=${fake(1)}`) })

      for (const [key, email, pw] of [['A', emailA, PW], ['B', emailB, PW], ['C', emailC, PW], ['D', emailD, PW], ['E', ADMIN_EMAIL, ADMIN_PASSWORD]] as const) {
        people.push(await openNodes(browser, key, email, pw))
      }
      const [A, B, C, D, E] = people
      const may = people.filter((p) => p.key === 'A' || p.key === 'E')
      await waitFor('A and E ask for the node list', () => may.every(asked))
      // a list that joined a hub is sent a RESYNC first; one on its own watch may be sent nothing until a change
      if (ON) await waitFor('A and E have their first node frame', () => may.every((p) => p.frames.length > 0))
      await new Promise((r) => setTimeout(r, 3_000))
      result.first = Object.fromEntries(people.map((p) => [p.key, p.frames[0]?.type ?? null]))
      if (ON) {
        for (const p of may) expect.soft(p.frames[0].type, `${p.key}: the join's RESYNC first`).toBe('RESYNC')
        expect.soft(metricSum('kubeast_ws_shared_subscribers'), 'lists on the hubs (A and E)').toBe(2)
      }

      // E1: the changes
      const since = Date.now()
      nodeChanges(fake(1))
      await waitFor('A and E see the node deleted', () => may.every((p) => dataOf(p, since, fake(1)).some((f) => f.event === 'DELETED')))
      await new Promise((r) => setTimeout(r, 3_000))
      const seen = Object.fromEntries(people.map((p) => [p.key, dataOf(p, since).map((f) => `${f.event}:${f.name}`)]))
      result.e1 = seen
      for (const p of may) {
        const events = dataOf(p, since, fake(1)).map((f) => f.event)
        expect.soft(events, `${p.key}: the node made, changed and deleted`).toEqual(expect.arrayContaining(['ADDED', 'MODIFIED', 'DELETED']))
      }
      for (const p of [B, C, D]) expect.soft(dataOf(p, 0), `${p.key}: no node rows at all`).toEqual([])

      // E3: what each was sent is what the cluster lets that identity do
      const e3: Record<string, unknown> = {}
      for (const p of people) {
        const list = canI('list', p)
        const watch = canI('watch', p)
        const got = dataOf(p, since).length > 0
        e3[p.key] = { user: p.user, groups: p.groups, list, watch, rows: got }
        expect.soft(got, `${p.key}: rows sent ${got}, kubectl auth can-i list ${list} watch ${watch}`).toBe(list && watch)
      }
      result.e3 = e3

      // E2: turned off, the lists go on from their own watch and the rows read the same
      if (ON) {
        const off = await request.put('/api/v1/sharedwatch/off', { headers: bearer(admin), data: { off: { all: true }, reason: 'e2e shared-node-list: off and back' } })
        expect(off.status(), await off.text()).toBe(200)
        try {
          await waitFor('every list handed over', () => metricSum('kubeast_ws_shared_subscribers') === 0, 30_000)
          const since2 = Date.now()
          nodeChanges(fake(2))
          await waitFor('A and E see the second node deleted', () => may.every((p) => dataOf(p, since2, fake(2)).some((f) => f.event === 'DELETED')))
          const keys = (o?: Record<string, unknown>) => Object.keys(o ?? {}).sort()
          for (const p of may) {
            const shared = dataOf(p, since, fake(1)).find((f) => f.event === 'MODIFIED')
            const own = dataOf(p, since2, fake(2)).find((f) => f.event === 'MODIFIED')
            expect.soft(keys(own?.object), `${p.key}: a row of its own watch has the fields of the shared row`).toEqual(keys(shared?.object))
            expect.soft(dataOf(p, since2, fake(2)).map((f) => f.event), `${p.key}: the second node from its own watch`).toEqual(expect.arrayContaining(['ADDED', 'MODIFIED', 'DELETED']))
          }
          for (const p of [B, C, D]) expect.soft(dataOf(p, 0), `${p.key}: still no node rows`).toEqual([])
          result.e2 = Object.fromEntries(people.map((p) => [p.key, dataOf(p, since2).map((f) => `${f.event}:${f.name}`)]))
        } finally {
          const back = await request.put('/api/v1/sharedwatch/off', { headers: bearer(admin), data: { off: {}, reason: 'e2e shared-node-list: back on' } })
          expect(back.status(), await back.text()).toBe(200)
        }
      }
    } finally {
      await test.info().attach('shared-node-list.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
      for (const p of people) await p.ctx.close()
      for (const n of [1, 2]) tryKubectl(`delete node ${fake(n)} --ignore-not-found`)
      for (const id of users) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      for (const id of roles) await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      for (const name of cluster) {
        tryKubectl(`delete clusterrolebinding ${name} --ignore-not-found`)
        tryKubectl(`delete clusterrole ${name} --ignore-not-found`)
      }
      tryKubectl(`delete namespace ${ns} --wait=false --ignore-not-found`)
    }
  })
})
