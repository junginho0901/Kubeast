import { test, expect, type APIRequestContext } from '@playwright/test'

import {
  CLUSTER, NS, Probe, ROTATION_NEEDS, STAMP, bearer, deploymentExists, forwardTo, items, kubectl, kubectlOk, login, onPod, podLog, readyPods,
  restartCounts, podsOf, restartsSince, rolledOut, rotationCluster, assertRotationPrepared, show, sleep, stopFor, takeDown, undoPending, type Answer, type Forward,
} from './shared'
// kubectl while a Probe sends, and the probe held to sending all through
import { expectProbeKeptSending, kubectlAsync, podLogAsync, readyPodsAsync, rolledOutAsync } from './shared'

// PR #866 (one Redis user per service): the chart's Valkey runs an ACL file — k8s-service reaches kubeast:* keys and
// channels with the commands its cache and the cluster notices send, tool-server only subscribes to the cluster change
// channel, the probes only PING, the default user is off — and tool-server drops a cluster's kubeconfig on
// k8s-service's change notice and keeps one at most 10 s. Step 3 §7 M-6b: "ACL refusal test" and "test 6 (tool-server
// 10 s)"; step 4 F-8 (Redis off 60 s, then on: screen reads error 0, server restarts 0, recovery by itself) is in this
// file too, with the case of a k8s-service that started while Redis was down (PR #857: "a cache that started without
// Redis moves there when it answers").
//
// The passwords are read from the Secret the redis pod reads them from and go to valkey-cli on stdin, never on a command
// line. Each case skips with the reason: no Redis, the users off (redis.acl.enabled false or an existingSecret without
// the keys), MCP off for the tool-server case, no cluster for the credential change (E2E_FAULT_ROTATE_*: the change is
// a cluster's admin kubeconfig replaced with the same cluster's ServiceAccount, which may not list nodes), fewer than two
// tool-server pods for the cases of the keep per replica (shape s2).

const REDIS = 'redis'
const K8S = 'k8s-service'
const rotation = rotationCluster()

type RedisContainer = { args?: string[]; env?: { name: string; valueFrom?: { secretKeyRef?: { name: string; key: string } } }[] }
const redisSpec = (): RedisContainer | null => {
  if (!deploymentExists(REDIS)) return null
  const containers = JSON.parse(kubectl(['-n', NS, 'get', 'deploy', REDIS, '-o', 'jsonpath={.spec.template.spec.containers}'])) as (RedisContainer & { name: string })[]
  return containers.find((c) => c.name === 'redis') ?? null
}
const aclOn = () => !!redisSpec()?.args?.includes('--aclfile')
const usersSecret = () => redisSpec()?.env?.find((e) => e.name === 'REDISCLI_AUTH')?.valueFrom?.secretKeyRef?.name ?? 'kubeast-redis-users'

// ready addresses of a Service's EndpointSlices: what kube-proxy sends to
function readyEndpoints(service: string): number {
  const raw = JSON.parse(kubectl(['-n', NS, 'get', 'endpointslices', '-l', `kubernetes.io/service-name=${service}`, '-o', 'json'])) as {
    items: { endpoints?: { addresses: string[]; conditions?: { ready?: boolean } }[] }[]
  }
  return raw.items.flatMap((s) => s.endpoints ?? []).filter((e) => e.conditions?.ready !== false).reduce((n, e) => n + e.addresses.length, 0)
}

function password(key: string): string {
  const b64 = kubectl(['-n', NS, 'get', 'secret', usersSecret(), '-o', `jsonpath={.data.${key}}`])
  return Buffer.from(b64, 'base64').toString('utf8')
}

// One valkey-cli command as a user (the password on stdin), or as nobody (user null); its whole answer.
function asUser(user: string | null, pw: string, cmd: string[]): string {
  const quoted = cmd.map((c) => `'${c.replace(/'/g, "'\\''")}'`).join(' ')
  const script = user === null
    ? `env -u REDISCLI_AUTH redis-cli --no-auth-warning ${quoted} 2>&1`
    : `read -r p; REDISCLI_AUTH="$p" redis-cli --no-auth-warning --user ${user} ${quoted} 2>&1`
  const r = kubectlOk(['-n', NS, 'exec', '-i', `deploy/${REDIS}`, '-c', 'redis', '--', 'sh', '-c', script], { input: `${pw}\n`, timeout: 20_000 })
  return r.out.trim()
}

// The Helm release list is a read k8s-service keeps in Redis (30 s, internal/helm/releases.go); the screen reads of F-8's
// probe come from its informers, the cluster or auth-service and write no key there.
const HELM_LIST = `/api/v1/helm/releases?cluster=${CLUSTER}`
const HELM_KEYS = 'kubeast:cache:helm|releases|'

// A read of the Helm release list, then its key in Redis within 20 s; each try reads the list again, which a miss writes.
async function helmListKeyInRedis(request: APIRequestContext, headers: Record<string, string>, pw: string, when: string) {
  const res = await request.get(HELM_LIST, { headers, failOnStatusCode: false })
  expect(res.status(), `the Helm release list ${when}`).toBe(200)
  await expect.poll(async () => {
    await request.get(HELM_LIST, { headers, failOnStatusCode: false })
    return asUser('k8s-service', pw, ['--scan', '--pattern', `${HELM_KEYS}*`]).split('\n').filter((l) => l.startsWith(HELM_KEYS)).length
  }, { message: `${HELM_KEYS} keys in Redis ${when}`, timeout: 20_000 }).toBeGreaterThan(0)
}

// An answer as one word: the refusal's code, or ok.
const kind = (whole: string) => kindOf(whole.split('\n')[0].trim().replace(/^\(error\) /, ''))
const kindOf = (answer: string) => /^NOPERM/.test(answer) ? 'NOPERM' : /^NOAUTH/.test(answer) ? 'NOAUTH' : /^WRONGPASS/.test(answer) ? 'WRONGPASS' : /^(ERR|WRONGTYPE)/.test(answer) ? `error: ${answer}` : 'ok'

async function mcpOn(request: APIRequestContext, token: string) {
  const res = await request.get('/api/v1/ai/mcp/config', { headers: bearer(token), failOnStatusCode: false })
  return res.ok() && !!(await res.json()).enabled
}

async function nodesByTool(request: APIRequestContext, token: string, cluster: string): Promise<string> {
  const res = await request.post('/api/v1/ai/mcp', {
    headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'k8s_get_resources', arguments: { cluster, resource_type: 'nodes', output: 'jsonpath={.items[*].metadata.name}' } } },
    failOnStatusCode: false, timeout: 20_000,
  })
  if (!res.ok()) return `http ${res.status()}`
  const result = (await res.json()).result
  return result?.isError ? `error ${result?.content?.[0]?.text ?? ''}` : String(result?.content?.[0]?.text ?? '')
}

// The same tool call on one tool-server pod through its port-forward, as ai-service sends it to /tools/call: the nodes,
// or the status and error it answered (a broken port-forward is an answer too, so one hiccup does not end the follow).
const TOOL_PORT = 8086
async function nodesByToolOn(api: APIRequestContext, cluster: string): Promise<string> {
  try {
    const res = await api.post('/tools/call', {
      data: { name: 'k8s_get_resources', arguments: { cluster, resource_type: 'nodes', output: 'jsonpath={.items[*].metadata.name}' } },
      failOnStatusCode: false, timeout: 20_000,
    })
    const body = (await res.json().catch(() => ({}))) as { content?: string; error?: string }
    return res.ok() ? String(body.content ?? '') : `http ${res.status()} ${body.error ?? ''}`
  } catch (e) {
    return `no answer: ${String(e).split('\n')[0]}`
  }
}

async function listedNodes(request: APIRequestContext, token: string, cluster: string): Promise<string[]> {
  const res = await request.get(`/api/v1/nodes?cluster=${encodeURIComponent(cluster)}`, { headers: bearer(token), failOnStatusCode: false, timeout: 20_000 })
  return res.ok() ? items<{ name?: string }>(await res.json()).map((n) => n.name ?? '').filter(Boolean) : []
}

// One call's answer; `at` is ms from the PATCH's answer (below zero: sent while the PATCH was on its way).
type Call = { target: string; at: number; text: string }
type Change = { sentAt: number; answeredAt: number; calls: Call[] }

// Sends the cluster's new kubeconfig and calls each target every 200 ms from the moment the PATCH is sent until 15 s
// after its answer, so an answer that changed while the PATCH was on its way is seen too.
async function changeAndCall(request: APIRequestContext, headers: Record<string, string>, id: string, kubeconfig: string,
  targets: Record<string, () => Promise<string>>): Promise<Change> {
  const asked: Call[] = []
  const sentAt = Date.now()
  let answeredAt = 0
  const answered = request.patch(`/api/v1/clusters/${id}`, { headers, data: { kubeconfig }, timeout: 60_000 })
    .finally(() => { answeredAt = Date.now() })
  const [patch] = await Promise.all([answered, ...Object.entries(targets).map(async ([target, call]) => {
    while (!answeredAt || Date.now() - answeredAt < 15_000) {
      const at = Date.now()
      asked.push({ target, at, text: await call() })
      await sleep(200)
    }
  })])
  expect(patch.status(), await patch.text()).toBe(200)
  return { sentAt, answeredAt, calls: asked.map((c) => ({ ...c, at: c.at - answeredAt })) }
}

const iso = (ms: number) => new Date(ms).toISOString()

test.afterEach(() => undoPending())

test.describe('Redis users per service (PR #866)', () => {
  test.describe.configure({ mode: 'serial' })

  test('each Redis user is refused what it does not send: the default user is off, probe only PINGs, tool-server only subscribes, k8s-service keeps to kubeast:*', () => {
    test.skip(!deploymentExists(REDIS), 'the install runs no Redis (redis.enabled false)')
    test.skip(!aclOn(), 'the chart\'s Redis runs one password (redis.acl.enabled false, or secrets.existingSecret without redis.acl.existingSecretHasKeys)')
    const k8s = password('REDIS_K8S_SERVICE_PASSWORD')
    const probe = password('REDIS_PROBE_PASSWORD')
    const key = `kubeast:cache:e2e-w6-${STAMP}`
    const got: Record<string, string> = {}
    const ask = (label: string, user: string | null, pw: string, cmd: string[]) => { got[label] = kind(asUser(user, pw, cmd)) }

    ask('default PING', null, '', ['PING'])
    ask('probe PING', 'probe', probe, ['PING'])
    ask('probe GET', 'probe', probe, ['GET', key])
    ask('k8s-service SET kubeast:cache:', 'k8s-service', k8s, ['SET', key, 'v', 'EX', '30'])
    ask('k8s-service GET kubeast:cache:', 'k8s-service', k8s, ['GET', key])
    ask('k8s-service PUBLISH kubeast:clusters:changed:', 'k8s-service', k8s, ['PUBLISH', 'kubeast:clusters:changed:e2e', 'x'])
    ask('k8s-service GET outside kubeast:', 'k8s-service', k8s, ['GET', `e2e-w6-${STAMP}`])
    ask('k8s-service PUBLISH outside kubeast:', 'k8s-service', k8s, ['PUBLISH', `e2e-w6-${STAMP}`, 'x'])
    for (const cmd of [['FLUSHALL'], ['FLUSHDB'], ['KEYS', '*'], ['CONFIG', 'GET', 'maxmemory'], ['EVAL', 'return 1', '0'], ['HSET', `kubeast:e2e-${STAMP}`, 'f', 'v'], ['ACL', 'WHOAMI']]) {
      ask(`k8s-service ${cmd[0]}`, 'k8s-service', k8s, cmd)
    }
    const expected: Record<string, string> = {
      'default PING': 'NOAUTH',
      'probe PING': 'ok',
      'probe GET': 'NOPERM',
      'k8s-service SET kubeast:cache:': 'ok',
      'k8s-service GET kubeast:cache:': 'ok',
      'k8s-service PUBLISH kubeast:clusters:changed:': 'ok',
      'k8s-service GET outside kubeast:': 'NOPERM',
      'k8s-service PUBLISH outside kubeast:': 'NOPERM',
      'k8s-service FLUSHALL': 'NOPERM', 'k8s-service FLUSHDB': 'NOPERM', 'k8s-service KEYS': 'NOPERM', 'k8s-service CONFIG': 'NOPERM',
      'k8s-service EVAL': 'NOPERM', 'k8s-service HSET': 'NOPERM', 'k8s-service ACL': 'NOPERM',
    }
    if (deploymentExists('tool-server')) {
      const tool = password('REDIS_TOOL_SERVER_PASSWORD')
      ask('tool-server PING', 'tool-server', tool, ['PING'])
      for (const cmd of [['GET', key], ['SET', key, 'v'], ['FLUSHDB'], ['PUBLISH', 'kubeast:clusters:changed:0', 'x'], ['KEYS', '*'], ['SCAN', '0']]) {
        ask(`tool-server ${cmd[0]}`, 'tool-server', tool, cmd)
        expected[`tool-server ${cmd[0]}`] = 'NOPERM'
      }
      expected['tool-server PING'] = 'ok'
    }
    expect(got).toEqual(expected)
  })

  for (const redisDown of [false, true]) {
    test(`tool-server reads a changed cluster within 10 s on every replica${redisDown ? ', Redis stopped (no notice)' : ' (the change notice)'}`, async ({ request }) => {
      test.setTimeout(300_000)
      const token = await login(request)
      test.skip(!deploymentExists('tool-server'), 'the install runs no tool-server (ai.enabled false)')
      test.skip(!(await mcpOn(request, token)), 'mcp.enabled is off: the tool is called over MCP')
      test.skip(redisDown && !deploymentExists(REDIS), 'the install runs no Redis')
      test.skip(!rotation, ROTATION_NEEDS)
      const { admin: adminKc, limited, limitedUser } = rotation!
      const asLimited = (text: string) => /forbidden/i.test(text) && text.includes(limitedUser)
      const admin = bearer(token)
      const reg = await request.post('/api/v1/clusters', { headers: admin, data: { mode: 'external', display_name: `e2e-w6-tool-${STAMP}-${redisDown ? 'r' : 'n'}`, kubeconfig: adminKc }, timeout: 60_000 })
      expect(reg.status(), await reg.text()).toBe(201)
      const id = (await reg.json()).id as string
      const replicas = readyPods('tool-server').length
      const got: { change?: Change } = {}
      let outage: { offAt: number; onAt: number } | null = null
      let redisAtPatch: { pods: number; endpoints: number } | null = null
      const forwards: Forward[] = []
      try {
        await assertRotationPrepared(request, token, id)
        let nodes: string[] = []
        await expect.poll(async () => (nodes = await listedNodes(request, token, id)).length, { message: 'the API lists the nodes with the admin credential', timeout: 30_000 }).toBeGreaterThan(0)
        const pods = readyPods('tool-server').map((p) => p.name)
        expect(pods.length, 'ready tool-server pods to call on their own').toBeGreaterThan(0)
        const apis = new Map<string, APIRequestContext>()
        for (const pod of pods) {
          const f = await forwardTo(pod, TOOL_PORT)
          forwards.push(f)
          apis.set(pod, await onPod(f, token))
        }
        // every tool-server replica keeps the admin kubeconfig: as many calls as replicas and more, through the Service
        for (let i = 0; i < replicas * 4; i++) expect(await nodesByTool(request, token, id), 'the tool reads with the admin credential').toContain(nodes[0])
        // the Service may give all of those to one replica: each one is called on its own once, all at the same moment
        const first = await Promise.all(pods.map(async (pod) => [pod, await nodesByToolOn(apis.get(pod)!, id)] as const))
        for (const [pod, answer] of first) expect(answer, `${pod} reads with the admin credential`).toContain(nodes[0])
        const follow = async () => {
          // what could answer as Redis right before the change: its pods (terminating ones too) and ready endpoints
          if (redisDown) redisAtPatch = { pods: podsOf(REDIS).length, endpoints: readyEndpoints(REDIS) }
          got.change = await changeAndCall(request, admin, id, limited, { service: () => nodesByTool(request, token, id) })
        }
        // with Redis stopped the change is made only once every Redis pod is gone (a terminating one still answers)
        if (redisDown) outage = await stopFor(REDIS, 0, async () => { await sleep(3_000); await follow() })
        else await follow()
      } finally {
        forwards.forEach((f) => f.close())
        await request.delete(`/api/v1/clusters/${id}`, { headers: admin, failOnStatusCode: false })
      }
      const change = got.change!
      const seen = change.calls
      test.info().attach('tool-answers.json', { body: JSON.stringify({ patchSent: iso(change.sentAt), patched: iso(change.answeredAt), patchMs: change.answeredAt - change.sentAt, calls: seen }), contentType: 'application/json' })
      if (outage) test.info().attach('timeline.json', { body: JSON.stringify({ redisGone: iso(outage.offAt), patchSent: iso(change.sentAt), patched: iso(change.answeredAt), redisBack: iso(outage.onAt), redisAtPatch }, null, 2), contentType: 'application/json' })
      if (redisDown) expect(redisAtPatch, 'Redis pods and ready endpoints right before the change').toEqual({ pods: 0, endpoints: 0 })
      const late = seen.filter((s) => s.at > 10_000 && !asLimited(s.text))
      expect(seen.filter((s) => s.at > 10_000).length, 'calls after the first 10 s').toBeGreaterThan(replicas * 4)
      expect(late.map((s) => `+${s.at}ms ${s.text.slice(0, 80)}`), `answers not refused as ${limitedUser} later than 10 s after the change`).toEqual([])
    })
  }

  // auth-service tells one tool-server replica of the change (the one the Service gives it) and the others hear it from
  // Redis, so with one replica, or through the Service (ai-service keeps its connection), the 10 s keep is not what the
  // case above sees. Here each replica is called through a port-forward of its own, its first call made right before the
  // change so its keep holds the admin kubeconfig. Every replica must answer as the ServiceAccount within 10 s of the
  // PATCH's answer. With Redis stopped, every replica but the one auth-service called must also answer from the admin
  // kubeconfig after the PATCH's answer; with Redis on, the notice reaches every replica and that line is not held.
  for (const redisDown of [true, false]) {
    test(`tool-server keep alone, per replica: ${redisDown ? 'with Redis stopped, each replica auth-service did not call answers from the old kubeconfig after the change and from the new one within 10 s' : 'with Redis on, each replica answers from the new kubeconfig within 10 s of the change'}`, async ({ request }) => {
      test.setTimeout(300_000)
      test.skip(!deploymentExists('tool-server'), 'the install runs no tool-server (ai.enabled false)')
      test.skip(readyPods('tool-server').length < 2, 'needs two ready tool-server pods (shape s2): with one, auth-service\'s call reaches it and no keep is left to run out')
      test.skip(!deploymentExists(REDIS), 'the install runs no Redis')
      test.skip(!rotation, ROTATION_NEEDS)
      const token = await login(request)
      const { admin: adminKc, limited, limitedUser } = rotation!
      const asLimited = (text: string) => /forbidden/i.test(text) && text.includes(limitedUser)
      const admin = bearer(token)
      const reg = await request.post('/api/v1/clusters', { headers: admin, data: { mode: 'external', display_name: `e2e-w6-keep-${STAMP}-${redisDown ? 'r' : 'n'}`, kubeconfig: adminKc }, timeout: 60_000 })
      expect(reg.status(), await reg.text()).toBe(201)
      const id = (await reg.json()).id as string
      const pods = readyPods('tool-server').map((p) => p.name)
      const forwards: Forward[] = []
      const got: { change?: Change; first?: Record<string, string>; redisAtPatch?: { pods: number; endpoints: number } } = {}
      let nodes: string[] = []
      let outage: { offAt: number; onAt: number } | null = null
      try {
        expect(pods.length, 'ready tool-server pods to call').toBeGreaterThanOrEqual(2)
        await assertRotationPrepared(request, token, id)
        await expect.poll(async () => (nodes = await listedNodes(request, token, id)).length, { message: 'the API lists the nodes with the admin credential', timeout: 30_000 }).toBeGreaterThan(0)
        const apis = new Map<string, APIRequestContext>()
        for (const pod of pods) {
          const f = await forwardTo(pod, TOOL_PORT)
          forwards.push(f)
          apis.set(pod, await onPod(f, token))
        }
        const follow = async () => {
          // the cluster is new to every replica: this call fetches its kubeconfig, which the replica then keeps 10 s
          got.first = Object.fromEntries(await Promise.all(pods.map(async (pod) => [pod, await nodesByToolOn(apis.get(pod)!, id)] as const)))
          expect(pods.filter((pod) => !got.first![pod].includes(nodes[0])), 'replicas whose first call did not list the nodes with the admin kubeconfig').toEqual([])
          got.change = await changeAndCall(request, admin, id, limited, Object.fromEntries(pods.map((pod) => [pod, () => nodesByToolOn(apis.get(pod)!, id)])))
        }
        if (redisDown) {
          outage = await stopFor(REDIS, 0, async () => {
            await sleep(3_000)
            got.redisAtPatch = { pods: podsOf(REDIS).length, endpoints: readyEndpoints(REDIS) }
            await follow()
          })
        } else {
          await follow()
        }
      } finally {
        forwards.forEach((f) => f.close())
        await request.delete(`/api/v1/clusters/${id}`, { headers: admin, failOnStatusCode: false })
      }
      const change = got.change!
      const fromOld = (text: string) => !asLimited(text) && text.includes(nodes[0])
      const callsOf = (pod: string) => change.calls.filter((c) => c.target === pod)
      const firstNew = Object.fromEntries(pods.map((pod) => [pod, callsOf(pod).find((c) => asLimited(c.text))?.at ?? null]))
      const lastOld = Object.fromEntries(pods.map((pod) => [pod, callsOf(pod).filter((c) => fromOld(c.text)).pop()?.at ?? null]))
      const keptOld = pods.filter((pod) => callsOf(pod).some((c) => c.at > 0 && fromOld(c.text)))
      const oldAfter = change.calls.filter((c) => firstNew[c.target] !== null && c.at > firstNew[c.target]! && fromOld(c.text))
      const late = change.calls.filter((c) => c.at > 10_000 && !asLimited(c.text))
      test.info().attach('tool-answers-per-replica.json', {
        body: JSON.stringify({ patchSent: iso(change.sentAt), patched: iso(change.answeredAt), patchMs: change.answeredAt - change.sentAt, firstNew, lastOld, keptOld, first: got.first, calls: change.calls }),
        contentType: 'application/json',
      })
      if (outage) test.info().attach('timeline.json', { body: JSON.stringify({ redisGone: iso(outage.offAt), patchSent: iso(change.sentAt), patched: iso(change.answeredAt), redisBack: iso(outage.onAt), redisAtPatch: got.redisAtPatch }, null, 2), contentType: 'application/json' })
      if (redisDown) expect(got.redisAtPatch, 'Redis pods and ready endpoints right before the change').toEqual({ pods: 0, endpoints: 0 })
      for (const pod of pods) {
        expect(firstNew[pod], `${pod} answered as ${limitedUser} (ms after the PATCH's answer)`).not.toBeNull()
        expect(firstNew[pod]!, `${pod}: ms from the PATCH's answer to its first answer as ${limitedUser}`).toBeLessThanOrEqual(10_000)
        expect(callsOf(pod).filter((c) => c.at > 10_000).length, `${pod}: calls after the first 10 s`).toBeGreaterThan(4)
      }
      expect(oldAfter.map((c) => `${c.target} +${c.at}ms`), 'answers from the admin kubeconfig on a replica after it had answered as the ServiceAccount').toEqual([])
      expect(late.map((c) => `${c.target} +${c.at}ms ${c.text.slice(0, 80)}`), `answers not refused as ${limitedUser} later than 10 s after the change`).toEqual([])
      // what the Redis-stopped case is for: auth-service's call drops one replica's keep, and no notice reaches the others
      if (redisDown) expect(keptOld.length, `replicas that answered from the admin kubeconfig after the PATCH's answer (${keptOld.join(', ')}): all but the one auth-service called`).toBe(pods.length - 1)
    })
  }

  test('F-8: Redis off for 60 s, then on — screen reads answer 200 throughout, no server restarts, the cache is in Redis again', async ({ request }) => {
    test.skip(!deploymentExists(REDIS), 'the install runs no Redis (redis.enabled false)')
    test.setTimeout(300_000)
    const token = await login(request)
    const headers = bearer(token)
    // the read the end checks writes its key before the outage too, so a key missing after it is the outage's
    const acl = aclOn()
    const k8s = acl ? password('REDIS_K8S_SERVICE_PASSWORD') : ''
    if (acl) await helmListKeyInRedis(request, headers, k8s, 'before Redis is stopped')
    const reads = [
      `/api/v1/cluster/pods/page?cluster=${CLUSTER}&namespace=${NS}&limit=5`,
      `/api/v1/cluster/overview?cluster=${CLUSTER}`,
      `/api/v1/cluster/nodes?cluster=${CLUSTER}`,
      `/api/v1/cluster/namespaces/${NS}/configmaps?cluster=${CLUSTER}`,
      '/api/v1/clusters',
      // through k8s-service's Redis cache: while Redis does not answer it reads the cluster
      HELM_LIST,
    ]
    const before = restartCounts()
    const probe = new Probe(request, reads, headers, 100, 10_000)
    let answers: Answer[] = []
    let outage: { offAt: number; onAt: number } | null = null
    try {
      await sleep(5_000)
      // 60 s from the moment the last Redis pod is gone
      outage = await stopFor(REDIS, 60)
      await sleep(20_000)
    } finally {
      answers = await probe.stop()
    }
    test.info().attach('reads.json', { body: JSON.stringify(answers), contentType: 'application/json' })
    test.info().attach('timeline.json', { body: JSON.stringify({ redisGone: new Date(outage.offAt).toISOString(), redisBack: new Date(outage.onAt).toISOString(), offMs: outage.onAt - outage.offAt }, null, 2), contentType: 'application/json' })
    const bad = answers.filter((a) => a.status !== 200)
    expect(answers.length, 'the probe kept sending').toBeGreaterThan(500)
    expectProbeKeptSending(answers)
    expect(bad.length, `screen reads not answered 200 while Redis was off or coming back:\n${show(bad)}`).toBe(0)
    const helmOff = answers.filter((a) => a.path === HELM_LIST && a.at >= outage.offAt && a.at < outage.onAt)
    expect(helmOff.length, 'Helm release list reads sent while Redis was off').toBeGreaterThan(50)
    const helmSlow = answers.filter((a) => a.path === HELM_LIST && a.ms >= 5_000)
    expect(helmSlow.length, `Helm release list reads that took 5 s or more:\n${show(helmSlow)}`).toBe(0)
    expect(restartsSince(before), 'restarts of the pods that stayed (Redis itself is replaced)').toEqual({})
    // the cache is written to Redis again (k8s-service's user may SCAN kubeast:*)
    if (!acl) {
      test.info().annotations.push({ type: 'not checked', description: 'Redis keys after the outage: no Redis users to read them with (redis.acl off)' })
      return
    }
    await helmListKeyInRedis(request, headers, k8s, 'after Redis is back')
  })

  test('F-8 (PR #857): a k8s-service started while Redis was down moves its cache to Redis within 15 s of Redis answering', async ({ request }) => {
    test.skip(!deploymentExists(REDIS), 'the install runs no Redis (redis.enabled false)')
    test.setTimeout(420_000)
    const token = await login(request)
    const headers = bearer(token)
    const probe = new Probe(request, [`/api/v1/cluster/overview?cluster=${CLUSTER}`, '/api/v1/clusters'], headers, 200, 10_000)
    let started: string[] = []
    let backAt = 0
    let answers: Answer[] = []
    let down: Awaited<ReturnType<typeof takeDown>> | null = null
    try {
      // k8s-service restarts only once every Redis pod is gone: a terminating one still answers through its preStop
      down = await takeDown(REDIS)
      const old = new Set((await readyPodsAsync(K8S)).map((p) => p.name))
      await kubectlAsync(['-n', NS, 'rollout', 'restart', `deploy/${K8S}`])
      await rolledOutAsync(K8S, 240)
      started = (await readyPodsAsync(K8S)).map((p) => p.name).filter((n) => !old.has(n))
      const since = new Date(Date.now() - 300_000).toISOString()
      for (const pod of started) expect(await podLogAsync(pod, since), `${pod} started on the in-memory cache`).toContain('redis not available, using in-memory cache until it answers')
    } finally {
      backAt = down ? await down.bringBack() : Date.now()
      answers = await probe.stop()
    }
    test.info().attach('reads.json', { body: JSON.stringify(answers), contentType: 'application/json' })
    test.info().attach('timeline.json', { body: JSON.stringify({ redisGone: down ? new Date(down.offAt).toISOString() : null, redisBack: new Date(backAt).toISOString(), started }, null, 2), contentType: 'application/json' })
    expect(started.length, 'new k8s-service pods').toBeGreaterThan(0)
    const since = new Date(backAt - 5_000).toISOString()
    for (const pod of started) {
      await expect.poll(() => podLog(pod, since).includes('redis answered, the cache moves there from memory'), { message: `${pod} moves its cache to Redis`, timeout: 15_000 }).toBe(true)
    }
    const bad = answers.filter((a) => a.status !== 200)
    expectProbeKeptSending(answers)
    expect(bad.length, `reads not answered 200 while k8s-service restarted without Redis:\n${show(bad)}`).toBe(0)
  })
})
