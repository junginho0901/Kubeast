import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// A debug container added to a pod whose image has no shell, in a namespace that enforces the restricted pod security
// profile. Needs the chart value podDebug.enabled (deploy/kind/values.yaml): the spec says so and fails when it is off,
// and checks that the same route is not there while it is. The pod and its namespace are made here and removed after.

const LOCAL_KUBECONFIG = path.resolve(__dirname, '../../.kubeconfig-kind')
const KUBECONFIG = process.env.KUBECONFIG || (fs.existsSync(LOCAL_KUBECONFIG) ? LOCAL_KUBECONFIG : '')
function kubectl(args: string[], input?: string): string {
  if (!KUBECONFIG) throw new Error('KUBECONFIG is unset and .kubeconfig-kind is missing: refusing to run kubectl against the default kubeconfig')
  return execFileSync('kubectl', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, KUBECONFIG } })
}

const NS = `e2e-debug-${Date.now().toString(36)}`
const POD = 'noshell'
// an image with no shell, as a distroless one: the pause image every kind node holds
const NOSHELL_IMAGE = process.env.E2E_NOSHELL_IMAGE || 'registry.k8s.io/pause:3.10'

test.describe.configure({ mode: 'serial' })
test.beforeAll(() => {
  kubectl(['create', 'namespace', NS])
  kubectl(['label', 'namespace', NS, 'pod-security.kubernetes.io/enforce=restricted'])
  kubectl(['apply', '-f', '-'], `
apiVersion: v1
kind: Pod
metadata: {name: ${POD}, namespace: ${NS}}
spec:
  terminationGracePeriodSeconds: 0
  securityContext: {runAsNonRoot: true, runAsUser: 65535, seccompProfile: {type: RuntimeDefault}}
  containers:
    - name: app
      image: ${NOSHELL_IMAGE}
      securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}}
`)
  kubectl(['-n', NS, 'wait', '--for=condition=Ready', `pod/${POD}`, '--timeout=120s'])
})
test.afterAll(() => {
  try { kubectl(['delete', 'namespace', NS, '--wait=false']) } catch { /* already gone */ }
})

function debugContainers(): Array<{ name: string; image: string; targetContainerName?: string; securityContext?: Record<string, any> }> {
  const j = JSON.parse(kubectl(['-n', NS, 'get', 'pod', POD, '-o', 'json']))
  return j.spec.ephemeralContainers ?? []
}

// Opens the debug socket, waits for the shell, runs `input` and resolves with everything the page was sent.
async function debugOnce(page: Page, query: string, input: string, until: RegExp): Promise<string> {
  return page.evaluate(
    ({ ns, pod, query, input, until }) =>
      new Promise<string>((resolve) => {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
        const ws = new WebSocket(`${proto}//${location.host}/api/v1/cluster/namespaces/${ns}/pods/${pod}/debug/ws?cluster=self&${query}`)
        ws.binaryType = 'arraybuffer'
        let text = ''
        let sent = false
        const re = new RegExp(until)
        const finish = () => { try { ws.close() } catch { /* ignore */ } resolve(text) }
        ws.onmessage = (ev) => {
          text += typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(new Uint8Array(ev.data as ArrayBuffer).slice(1))
          if (!sent && text.includes('"starting"')) {
            sent = true
            setTimeout(() => ws.send(input), 1500)
          }
          if (re.test(text)) finish()
        }
        ws.onclose = () => resolve(text)
        ws.onerror = () => resolve(text)
        setTimeout(finish, 90_000)
      }),
    { ns: NS, pod: POD, query, input, until: until.source },
  )
}

test.describe('a debug container on a pod with no shell', () => {
  test('the chart value is on', async ({ request }) => {
    const features = await (await request.get('/api/v1/cluster/features')).json()
    expect(features.podDebug?.enabled, 'chart podDebug.enabled must be true for this spec (deploy/kind/values.yaml)').toBe(true)
    expect(features.podDebug.images.length).toBeGreaterThan(0)
  })

  test('adds one restricted container, shows the target process and still works in a restricted namespace', async ({ page }) => {
    await page.goto('/')
    expect(debugContainers().length).toBe(0)
    const out = await debugOnce(page, 'target=app', 'ps\r', /PID[\s\S]*pause|pause[\s\S]*PID/)
    expect(out, out).toMatch(/PID/)
    const added = debugContainers()
    expect(added.length).toBe(1)
    const c = added[0]
    expect(c.name).toMatch(/^kubeast-debug-[a-z0-9]{5}$/)
    expect(c.targetContainerName).toBe('app')
    expect(c.securityContext?.privileged).toBeUndefined()
    expect(c.securityContext?.allowPrivilegeEscalation).toBe(false)
    expect(c.securityContext?.runAsNonRoot).toBe(true)
    expect(c.securityContext?.capabilities?.drop).toEqual(['ALL'])
  })

  test('an image off the list adds nothing', async ({ page }) => {
    await page.goto('/')
    const before = debugContainers().length
    const out = await debugOnce(page, 'target=app&image=evil.example%2Fshell%3A1', '', /image-rejected/)
    expect(out).toContain('image-rejected')
    expect(debugContainers().length).toBe(before)
  })

  test('the target container is not restarted by it', async () => {
    const st = JSON.parse(kubectl(['-n', NS, 'get', 'pod', POD, '-o', 'json'])).status.containerStatuses[0]
    expect(st.restartCount).toBe(0)
    expect(st.state.running).toBeTruthy()
  })
})
