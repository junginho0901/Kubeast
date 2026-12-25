import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// Shared list reads (features.sharedWatch.listReads): people of different grants read the same lists of `self` at one
// moment, each five times at once. What each gets is what their own read gives — the same read with a parameter more,
// which k8s-service never shares — and what the cluster lets that identity do, asked with kubectl auth can-i as the
// identity Kubeast names in X-Kubeast-Access: a list they may read with its rows of that namespace only, one they may
// not refused. With E2E_SHARED_LISTS=1 (an install with listReads on) k8s-service also counts reads answered by one
// read as kubeast:cache (kubeast_shared_list_reads_total, result ran or joined); with it off, it counts none.
// E2E_SHARED_REPLICAS=2 holds the same with two k8s-service pods, the counts summed over both.
//   A: Read on the cluster
//   B: Read limited to the first namespace
//   C: a custom role whose group may list ConfigMaps in the first namespace only (a RoleBinding there)
//   D: a custom role whose group may get ConfigMaps by name only, never list them
//   E: the admin

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const ON = process.env.E2E_SHARED_LISTS === '1'
const REPLICAS = Number(process.env.E2E_SHARED_REPLICAS || '1')
const CLUSTER = 'self'
const PW = 'E2e-sharedlists-pass1!'
const STAMP = Date.now().toString(36)
const AT_ONCE = 5

const kubeconfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-sharedlists-')), 'kubeconfig')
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

// k8s-service's /metrics, every pod: the sum of the series of name whose labels hold every one of want
function metricSum(name: string, ...want: string[]): number {
  const pods = kubectl('-n kubeast get pods -l app=k8s-service --field-selector=status.phase=Running -o jsonpath={.items[*].metadata.name}').split(' ').filter(Boolean)
  let sum = 0
  for (const pod of pods) {
    const text = metricsOf(pod)
    for (const line of text.split('\n')) {
      if (!(line.startsWith(`${name} `) || line.startsWith(`${name}{`))) continue
      if (want.every((w) => line.includes(w))) sum += Number(line.split(' ').pop())
    }
  }
  return sum
}

type Answer = { status: number; rows: string[]; namespaces: string[] }

// the rows of a list answer, each as its JSON with its keys in order, sorted: one read's order is the API server's
function answerOf(status: number, body: string): Answer {
  if (status !== 200) return { status, rows: [], namespaces: [] }
  const items = JSON.parse(body) as Array<Record<string, unknown>>
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v
  return {
    status,
    rows: items.map((i) => JSON.stringify(canon(i))).sort(),
    namespaces: [...new Set(items.map((i) => String(i.namespace ?? '')))].sort(),
  }
}

type Person = { key: string; token: string; user: string; groups: string[] }

async function read(request: APIRequestContext, p: Person, list: string, own: boolean): Promise<Answer> {
  const res = await request.get(`/api/v1/cluster${list}${list.includes('?') ? '&' : '?'}cluster=${CLUSTER}&force_refresh=false${own ? '&e2e_own_read=1' : ''}`, {
    headers: bearer(p.token),
    failOnStatusCode: false,
  })
  return answerOf(res.status(), await res.text())
}

test.describe('shared list reads', () => {
  test('each person gets what their own read gives, and only what the cluster lets them list', async ({ request }) => {
    test.setTimeout(240_000)
    test.skip(!ADMIN_PASSWORD, 'E2E_USER_PASSWORD is not set')
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const pods = kubectl('-n kubeast get pods -l app=k8s-service --field-selector=status.phase=Running -o name').split('\n').filter(Boolean)
    expect(pods.length, 'k8s-service pods (E2E_SHARED_REPLICAS)').toBe(REPLICAS)

    const users: string[] = []
    const roles: number[] = []
    const clusterObjects: string[] = []
    const first = `e2e-sharedlists-${STAMP}-a`
    const second = `e2e-sharedlists-${STAMP}-b`
    const result: Record<string, unknown> = { on: ON, replicas: REPLICAS }
    try {
      for (const ns of [first, second]) {
        kubectl(`create namespace ${ns}`)
        for (const n of [1, 2, 3]) kubectl(`-n ${ns} create configmap e2e-sl-${n} --from-literal=k${n}=v`)
      }
      const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
      const member = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
      expect(member, 'the Member role').toBeTruthy()
      const person = async (key: string, grant: { role: string; namespaces?: string[] }) => {
        const email = `e2e-sharedlists-${key}-${STAMP}@kubeast.local`
        const made = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: `E2E shared lists ${key}`, email, password: PW, role_id: member.id } })
        expect(made.status(), `create ${email}`).toBe(201)
        const id = (await made.json()).id as string
        users.push(id)
        const put = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: grant })
        expect(put.ok(), `grant ${key}: ${await put.text()}`).toBeTruthy()
        return email
      }
      // a custom role whose group the cluster binds by hand, as the chart's customRoles value renders it; bind is the
      // binding's command after the role's name
      const custom = async (key: string, rule: string, bind: (name: string) => string) => {
        const name = `e2e-sl-${key}-${STAMP}`
        const res = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name, description: 'e2e shared lists', permissions: ['menu.cluster', 'resource.objects.read'] } })
        expect(res.status(), await res.text()).toBeLessThan(300)
        roles.push((await res.json()).id)
        clusterObjects.push(`${name}-imp`, name)
        kubectl(`create clusterrole ${name}-imp --verb=impersonate --resource=groups --resource-name=kubeast:role:${name}`)
        kubectl(`create clusterrolebinding ${name}-imp --clusterrole=${name}-imp --serviceaccount=kubeast:k8s-service --serviceaccount=kubeast:tool-server`)
        kubectl(`create clusterrole ${name} ${rule}`)
        kubectl(bind(name))
        return name
      }
      const emails: Array<[string, string, string]> = [
        ['A', await person('a', { role: 'Read' }), PW],
        ['B', await person('b', { role: 'Read', namespaces: [first] }), PW],
        ['C', await person('c', { role: await custom('c', '--verb=list --resource=configmaps', (n) => `-n ${first} create rolebinding ${n} --clusterrole=${n} --group=kubeast:role:${n}`) }), PW],
        ['D', await person('d', { role: await custom('d', '--verb=get --resource=configmaps', (n) => `create clusterrolebinding ${n} --clusterrole=${n} --group=kubeast:role:${n}`) }), PW],
        ['E', ADMIN_EMAIL, ADMIN_PASSWORD],
      ]
      const people: Person[] = []
      for (const [key, email, pw] of emails) {
        const token = await login(request, email, pw)
        const answer = await request.get(`/api/v1/cluster/namespaces?cluster=${CLUSTER}`, { headers: bearer(token), failOnStatusCode: false })
        const header = answer.headers()['x-kubeast-access']
        expect(header, `X-Kubeast-Access for ${key}`).toBeTruthy()
        const access = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { user?: string; groups?: string[] }
        people.push({ key, token, user: access.user ?? '', groups: access.groups ?? [] })
      }
      const canI = (p: Person, ns: string | null) =>
        tryKubectl(`auth can-i list configmaps ${ns ? `-n ${ns}` : '--all-namespaces'} --as=${p.user} ${p.groups.map((g) => `--as-group=${g}`).join(' ')}`) === 'yes'

      const lists: Array<{ list: string; ns: string | null }> = [
        { list: `/namespaces/${first}/configmaps`, ns: first },
        { list: `/namespaces/${second}/configmaps`, ns: second },
        { list: '/configmaps/all', ns: null },
      ]
      const sharedBefore = metricSum('kubeast_shared_list_reads_total', 'result="ran"') + metricSum('kubeast_shared_list_reads_total', 'result="joined"')
      const seen: Record<string, unknown> = {}
      for (const { list, ns } of lists) {
        const own = Object.fromEntries(await Promise.all(people.map(async (p) => [p.key, await read(request, p, list, true)] as const)))
        // every person AT_ONCE times at the same moment
        const crowd = await Promise.all(people.flatMap((p) => Array.from({ length: AT_ONCE }, async () => [p.key, await read(request, p, list, false)] as const)))
        seen[list] = Object.fromEntries(people.map((p) => [p.key, { own: own[p.key].status, rows: own[p.key].rows.length, namespaces: own[p.key].namespaces }]))
        for (const [key, got] of crowd) {
          expect.soft(got, `${key} ${list}: the answer of their own read`).toEqual(own[key])
        }
        for (const p of people) {
          const mine = own[p.key]
          const limited = p.key === 'B'
          // a grant limited to namespaces reads every namespace as its namespaces (k8s-service's fan-out)
          const may = ns === null && limited ? canI(p, first) : canI(p, ns)
          expect.soft(mine.status === 200, `${p.key} ${list}: ${mine.status}, kubectl auth can-i list ${may}`).toBe(may)
          if (ns !== null && mine.status === 200) expect.soft(mine.namespaces, `${p.key} ${list}: rows of ${ns} only`).toEqual([ns])
          if (ns === null && limited && mine.status === 200) expect.soft(mine.namespaces.every((n) => n === first), `${p.key}: every namespace read as ${first}`).toBe(true)
        }
      }
      result.seen = seen
      const shared = metricSum('kubeast_shared_list_reads_total', 'result="ran"') + metricSum('kubeast_shared_list_reads_total', 'result="joined"') - sharedBefore
      result.sharedReads = shared
      if (ON) expect.soft(shared, 'reads answered by one read as kubeast:cache').toBeGreaterThan(0)
      else expect.soft(shared, 'listReads off: no read is shared').toBe(0)
    } finally {
      await test.info().attach('shared-list-reads.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' })
      for (const id of users) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      for (const id of roles) await request.delete(`/api/v1/auth/admin/roles/${id}`, { headers: bearer(admin), failOnStatusCode: false })
      for (const name of clusterObjects) {
        tryKubectl(`delete clusterrolebinding ${name} --ignore-not-found`)
        tryKubectl(`delete clusterrole ${name} --ignore-not-found`)
      }
      for (const ns of [first, second]) tryKubectl(`delete namespace ${ns} --wait=false --ignore-not-found`)
    }
  })
})
