import { test, expect, type Page } from '@playwright/test'
import { execSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// Attach to the program a container already runs. What must hold: a window that closes, a browser that goes away, a
// connection that is cut or a server that is replaced leaves the program as it was (same process, same shell
// variables, no restart), and nothing the person types by mistake stops it or puts it to sleep. The test pods are
// stdin-reading programs on a terminal (an interactive sh), which is what makes a stray Ctrl-D, an `exit` or a stdin
// close show: E0 holds that they do. Needs image docker.io/library/busybox:1.38.0 on the kind node.
//
// E0 the pod is sensitive · E1 the real window closed four ways · E2 server replaced · E3 no terminal is refused ·
// E4 Ctrl-S, Ctrl-Z and a paste · E5 a reader that stops reading · E6 a key held down · E7 the audit rows ·
// E8 a program that exits is said to have ended.
// Each test has a control that must go the other way (what breaks the pod, what the filter would have let through),
// so a green run cannot come from a test that checks nothing.

const CLUSTER = 'self'
const KUBEAST_NS = 'kubeast'
const STAMP = Date.now().toString(36)
const NS = `e2e-attach-${STAMP}`
const IMAGE = 'docker.io/library/busybox:1.38.0'
const BASE = process.env.E2E_BASE_URL || 'http://localhost:30080'
const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const DRAWER = 'div[class*="fixed"][class*="inset-y-0"][class*="right-0"]'

const kubeconfig = execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' })
const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-attach-')), 'kubeconfig')
fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
const kubectl = (args: string, input?: string) =>
  execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }).trim()

const EN: unknown = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend/src/i18n/locales/en.json'), 'utf8'))
function tr(key: string): string {
  const value = key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), EN)
  if (typeof value !== 'string') throw new Error(`the en catalog has no ${key}`)
  return value
}

// name -> the container's command, stdin and tty
const PODS: Record<string, { command: string[]; stdin: boolean; tty: boolean }> = {
  keep: { command: ['sh'], stdin: true, tty: true },
  ticker2: { command: ['sh', '-c', 'i=0; while true; do echo tick-$i; i=$((i+1)); sleep 1; done'], stdin: true, tty: true },
  ticker: { command: ['sh', '-c', 'i=0; while true; do echo tick-$i; i=$((i+1)); sleep 1; done'], stdin: true, tty: true },
  // the program's own progress is the beat file (a time a write), read through exec: the log of so fast a writer is
  // replaced by the kubelet every 10 MiB, so it cannot show a long stall. 8 MiB at a time, so that E5 fills the buffers
  // between the server and a reader that stops (more than 100 MiB on some kernels) well inside its 45 s
  flood: { command: ['sh', '-c', "(: > /tmp/beat; while true; do date +%s >> /tmp/beat; head -c 8388608 /dev/zero | tr '\\0' x; echo; sleep 1; done)"], stdin: true, tty: true },
  ints: { command: ['sh', '-c', 'trap "echo got >> /tmp/ints" INT; : > /tmp/ints; while true; do sleep 1; done'], stdin: true, tty: true },
  catpod: { command: ['cat'], stdin: true, tty: false },
  once: { command: ['sh'], stdin: true, tty: true },
  bye: { command: ['sh'], stdin: true, tty: true },
}

const manifest = (name: string, p: (typeof PODS)[string]) => `
apiVersion: v1
kind: Pod
metadata: {name: ${name}, namespace: ${NS}}
spec:
  terminationGracePeriodSeconds: 0
  containers:
    - name: app
      image: ${IMAGE}
      command: ${JSON.stringify(p.command)}
      stdin: ${p.stdin}
      stdinOnce: ${name === 'once'}
      tty: ${p.tty}
`

// in order and one at a time, and a failed one does not skip the rest: no test needs what another left behind
test.describe.configure({ mode: 'default' })
test.beforeAll(() => {
  kubectl(`create namespace ${NS}`)
  for (const [name, p] of Object.entries(PODS)) kubectl('apply -f -', manifest(name, p))
  for (const name of Object.keys(PODS)) kubectl(`-n ${NS} wait --for=condition=Ready pod/${name} --timeout=120s`)
})
test.afterAll(() => {
  try { kubectl(`delete namespace ${NS} --wait=false`) } catch { /* already gone */ }
})

function state(pod: string) {
  const st = JSON.parse(kubectl(`-n ${NS} get pod ${pod} -o json`)).status.containerStatuses[0]
  return { restarts: st.restartCount as number, startedAt: st.state.running?.startedAt as string | undefined }
}

const drawerUrl = (pod: string) => `/workloads/pods?cluster=${CLUSTER}&namespace=${NS}&detail=${encodeURIComponent(`Pod/${NS}/${pod}`)}`
const rowsOf = (page: Page) => page.locator('.xterm-rows').last()

// The real window: the Pod drawer's Attach button, which opens it in the Dock, then the terminal ready for keys.
async function openWindow(page: Page, pod: string) {
  await page.goto(drawerUrl(pod))
  await page.locator(DRAWER).last().getByTestId('pod-attach-button').click({ timeout: 30_000 })
  await expect(page.getByTestId('attach-notes')).toBeVisible()
  await page.locator('.xterm').last().click()
  await page.waitForTimeout(1500)
}

async function typeLine(page: Page, line: string) {
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

// The same program: the container did not restart and still holds what an earlier window put in its shell.
async function expectSame(page: Page, pod: string, before: { restarts: number; startedAt?: string }, keep: string) {
  const after = state(pod)
  expect(after.restarts).toBe(before.restarts)
  expect(after.startedAt).toBe(before.startedAt)
  await openWindow(page, pod)
  await typeLine(page, 'echo "k=$KEEP"')
  await expect(rowsOf(page)).toContainText(`k=${keep}`, { timeout: 15_000 })
}

async function login(request: import('@playwright/test').APIRequestContext) {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), 'admin login').toBeTruthy()
  return { Authorization: `Bearer ${sessionToken(res)}` }
}

// Opens the attach socket from the page, sends `bytes` once it has been open for a second (a quiet program says
// nothing first), keeps it open for holdMs and closes it. This is a keyboard with no filter: what the window would
// have held back goes through, which is what the controls need.
async function rawKeys(page: Page, pod: string, bytes: string, holdMs: number) {
  await page.evaluate(
    ({ ns, pod, bytes, holdMs }) =>
      new Promise<void>((resolve) => {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
        const ws = new WebSocket(`${proto}//${location.host}/api/v1/cluster/namespaces/${ns}/pods/${pod}/attach/ws?cluster=self&container=app`)
        ws.onopen = () => setTimeout(() => ws.send(bytes), 1000)
        ws.onclose = () => resolve()
        ws.onerror = () => resolve()
        setTimeout(() => { ws.close(); resolve() }, holdMs + 1000)
      }),
    { ns: NS, pod, bytes, holdMs },
  )
}

const lastTick = (pod: string) => Number(kubectl(`-n ${NS} logs ${pod} --tail=3`).split('\n').filter((l) => /^tick-\d+/.test(l.trim())).pop()!.trim().replace('tick-', ''))
const podNames = (deploy: string) =>
  (JSON.parse(kubectl(`-n ${KUBEAST_NS} get pods -o json`)).items as Array<{ metadata: { name: string; deletionTimestamp?: string }; status: { phase: string } }>)
    .filter((p) => p.metadata.name.startsWith((deploy.split('/').pop() ?? deploy) + '-'))
const standing = (deploy: string) => podNames(deploy).filter((p) => !p.metadata.deletionTimestamp && p.status.phase === 'Running').map((p) => p.metadata.name)

test.describe('attach leaves the program as it was', () => {
  test('E0 the test pod is sensitive: a Ctrl-D sent straight to the API ends its shell', async ({ page }) => {
    // Without this the green of E1-E6 could come from a pod nothing can hurt.
    await page.goto('/')
    const before = state('keep')
    await rawKeys(page, 'keep', '\x04', 1500)
    await expect.poll(() => state('keep').restarts, { timeout: 30_000 }).toBe(before.restarts + 1)
    kubectl(`-n ${NS} wait --for=condition=Ready pod/keep --timeout=60s`)
  })

  test('E1 the real window, closed four ways, leaves the same shell with its variable', async ({ page }) => {
    test.setTimeout(240_000)
    const keep = `v${STAMP}`
    await openWindow(page, 'keep')
    await typeLine(page, `KEEP=${keep}; export KEEP`)
    // the one key that ends this shell: held back once, so the shell is still there
    await page.keyboard.press('Control+d')
    await expect(page.getByTestId('attach-held-key')).toBeVisible()
    const before = state('keep')

    // 1 the window's close button
    await page.getByTestId('dock-panel').getByRole('button', { name: tr('common.close'), exact: true }).click()
    await expectSame(page, 'keep', before, keep)
    // 2 the close button beside the window's Taskbar button
    await page.getByRole('button', { name: tr('dock.close').replace('{{title}}', 'Attach keep / app'), exact: true }).click()
    await expect(page.locator('.xterm')).toHaveCount(0)
    await expectSame(page, 'keep', before, keep)
    // 3 the tab closed
    const tab = await page.context().newPage()
    await openWindow(tab, 'keep')
    await tab.close()
    await expectSame(page, 'keep', before, keep)
    // 4 the page reloaded
    await page.reload()
    await expectSame(page, 'keep', before, keep)
  })

  test('E2 a server that is replaced, and one that is killed, close the window and leave the same shell', async ({ page }) => {
    test.setTimeout(480_000)
    const keep = `w${STAMP}`
    await openWindow(page, 'keep')
    await typeLine(page, `KEEP=${keep}; export KEEP`)
    const before = state('keep')
    const deploy = kubectl(`-n ${KUBEAST_NS} get deploy -o name`).split('\n').find((d) => d.endsWith('/k8s-service-stream')) ?? 'deployment.apps/k8s-service'
    const reconnect = page.getByRole('button', { name: tr('serverShutdown.reconnect'), exact: true })

    // replaced: the window must be closed BY THE SERVER (it offers Reconnect) before anything else is looked at
    kubectl(`-n ${KUBEAST_NS} rollout restart ${deploy}`)
    await expect(reconnect, 'the server did not close the window').toBeVisible({ timeout: 150_000 })
    kubectl(`-n ${KUBEAST_NS} rollout status ${deploy} --timeout=180s`)
    await expect.poll(() => podNames(deploy).filter((p) => p.metadata.deletionTimestamp).length, { timeout: 120_000, message: 'old servers gone' }).toBe(0)
    await expectSame(page, 'keep', before, keep)

    // killed with no goodbye: every server that is standing now
    await expect(page.getByRole('button', { name: tr('serverShutdown.reconnect'), exact: true })).toHaveCount(0)
    for (const pod of standing(deploy)) kubectl(`-n ${KUBEAST_NS} delete pod ${pod} --force --grace-period=0`)
    await expect(reconnect, 'the dead server did not end the window').toBeVisible({ timeout: 120_000 })
    kubectl(`-n ${KUBEAST_NS} rollout status ${deploy} --timeout=180s`)
    await expectSame(page, 'keep', before, keep)
  })

  test('E3 a container with no terminal is refused, with nothing sent to it', async ({ page }) => {
    await page.goto('/')
    const res = await page.request.get(`/api/v1/cluster/namespaces/${NS}/pods/catpod/attach/ws?cluster=${CLUSTER}&container=app`)
    expect(res.status()).toBe(409)
    expect(await res.text()).toContain('Logs')
    const once = await page.request.get(`/api/v1/cluster/namespaces/${NS}/pods/once/attach/ws?cluster=${CLUSTER}&container=app`)
    expect(once.status()).toBe(409)
    expect(state('catpod').restarts).toBe(0)
    expect(state('once').restarts).toBe(0)
    // and the drawer does not offer it
    await page.goto(drawerUrl('catpod'))
    await expect(page.locator(DRAWER).last().getByTitle(tr('pods.exec.openExec')).first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('pod-attach-button')).toHaveCount(0)
  })

  test('E4 Ctrl-S, Ctrl-Z and a paste carrying them never reach the program, and the rest of the paste does', async ({ page }) => {
    test.setTimeout(180_000)
    // control: the same bytes sent unfiltered DO freeze the output of a twin pod, and Ctrl-Q lets it run again
    await page.goto('/')
    const twin = lastTick('ticker2')
    await rawKeys(page, 'ticker2', '\x13', 12_000)
    const frozenAt = lastTick('ticker2')
    await page.waitForTimeout(4000)
    expect(lastTick('ticker2') - frozenAt, 'the control pod must stop at Ctrl-S, or this test shows nothing').toBeLessThanOrEqual(1)
    expect(frozenAt, 'the control pod ran before it was frozen').toBeGreaterThanOrEqual(twin)
    await rawKeys(page, 'ticker2', '\x11', 3000)
    await expect.poll(() => lastTick('ticker2'), { timeout: 20_000 }).toBeGreaterThan(frozenAt + 2)

    // the window: nothing of those keys is sent, the paste's plain letters are
    await openWindow(page, 'ticker')
    await page.keyboard.press('Control+s')
    await expect(page.getByTestId('attach-dropped-key')).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('attach-held-key')).toBeVisible()
    await page.evaluate(() => {
      const area = document.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement
      const data = new DataTransfer()
      data.setData('text/plain', 'a\x03b\x13c\x1ad\x04e\x1cf')
      area.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    // the terminal of the container echoes what reached it into the program's output: the letters did, the controls did not
    await expect.poll(() => kubectl(`-n ${NS} logs ticker --tail=40`), { timeout: 20_000, message: 'the pasted letters never reached the program' }).toContain('abcdef')
    const echoed = kubectl(`-n ${NS} logs ticker --tail=60`)
    expect(echoed).not.toMatch(/\^[CDSZ\\]/)
    await page.getByTestId('dock-panel').getByRole('button', { name: tr('common.close'), exact: true }).click()
    const first = lastTick('ticker')
    await page.waitForTimeout(6000)
    expect(lastTick('ticker')).toBeGreaterThanOrEqual(first + 4)
    expect(state('ticker').restarts).toBe(0)
  })

  test('E5 a reader that stops reading never holds the program', async ({ page }) => {
    test.setTimeout(360_000)
    await page.goto('/')
    const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
    // time as the program sees it, not the laptop's
    const podNow = () => Number(kubectl(`-n ${NS} exec flood -- date +%s`).trim())
    const beats = () => kubectl(`-n ${NS} exec flood -- cat /tmp/beat`).split('\n').map(Number).filter((n) => n > 0)
    // the longest time without a beat from `from` to `to`, the stretch before the first beat and after the last included:
    // a program that stopped and stayed stopped has its whole silence counted
    const longestSilence = (list: number[], from: number, to: number) => {
      const own = [from, ...list.filter((n) => n >= from && n <= to), to]
      let gap = 0
      for (let i = 1; i < own.length; i++) gap = Math.max(gap, own[i] - own[i - 1])
      return { gap, count: own.length - 2 }
    }
    const deploy = kubectl(`-n ${KUBEAST_NS} get deploy -o name`).split('\n').find((d) => d.endsWith('/k8s-service-stream')) ?? 'deployment.apps/k8s-service'
    const serverLog = (sinceSeconds: number) =>
      standing(deploy).map((pod) => kubectl(`-n ${KUBEAST_NS} logs ${pod} --since=${sinceSeconds}s`)).join('\n')

    // a socket that opens, is attached, and then takes nothing
    const url = new URL(`/api/v1/cluster/namespaces/${NS}/pods/flood/attach/ws?cluster=${CLUSTER}&container=app`, BASE)
    const req = http.request(url, {
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), Origin: BASE, Cookie: cookie,
      },
    })
    const upgraded = new Promise<import('node:net').Socket>((resolve, reject) => {
      req.on('upgrade', (_res, socket) => resolve(socket))
      req.on('error', reject)
      req.on('response', (res) => reject(new Error(`no upgrade: ${res.statusCode}`)))
    })
    req.end()
    const socket = await upgraded
    socket.pause() // takes nothing from here on, and is not read again before the server has said it let go
    const started = Date.now()
    const attachedAt = podNow()

    // With the fix the server lets a window that takes nothing go once one write has waited 5 s or its queue is full, and
    // says so. Without it only the socket's 60 s pong wait ends the window, and that path writes no such line. Nothing is
    // read here meanwhile: how long it takes hangs on how much the buffers on the way take, not on when this asks.
    const CUT = 'terminal closed: the browser could not keep up'
    const cutLine = () => serverLog(Math.ceil((Date.now() - started) / 1000) + 5).split('\n').find((l) => l.includes(CUT)) ?? ''
    await expect
      .poll(cutLine, { timeout: 45_000 - (Date.now() - started), intervals: [1000], message: 'the server still held a window that reads nothing 45 s on: no "could not keep up" line in the k8s-service log' })
      .toContain(CUT)
    const line = cutLine()
    const said = JSON.parse(line.slice(line.indexOf('{'))) as { time: string; after_bytes: number; stalled: boolean }
    const cutAfter = (Date.parse(said.time) - started) / 1000
    // and the socket does end once what was on its way has been read
    const closed = new Promise<boolean>((resolve) => { socket.once('close', () => resolve(true)); setTimeout(() => resolve(false), 30_000) })
    socket.resume()
    expect(await closed, `the server said it let go, and the socket is still open 30 s after reading again; ${socket.bytesRead} bytes read`).toBe(true)
    socket.destroy()

    // the program kept its pace for the whole minute
    await page.waitForTimeout(Math.max(0, 60_000 - (Date.now() - started)))
    const mine = longestSilence(beats(), attachedAt, podNow())
    const measured = `let go after ${cutAfter.toFixed(1)} s (stalled=${said.stalled}, ${said.after_bytes} bytes sent), ${socket.bytesRead} bytes read, ${mine.count} beats, longest silence ${mine.gap} s`
    console.log(`E5: ${measured}`)
    test.info().annotations.push({ type: 'E5', description: measured })
    expect(mine.count, 'beats while the window was open and after').toBeGreaterThan(40)
    expect(mine.gap, "the longest time the program went without a beat, in seconds").toBeLessThan(10)

    // control: the same measure of a client that is frozen, kubectl attach under SIGSTOP. A frozen client holds the program
    // where this cluster passes a stall on; if the silence stays short here, this kind does not, and the beats above are
    // not evidence of the fix (the log line and the closed socket are). Recorded, not failed.
    const from = podNow()
    const child = spawn('kubectl', ['--kubeconfig', kcPath, '-n', NS, 'attach', 'flood', '-c', 'app'], { stdio: ['ignore', 'pipe', 'ignore'] })
    await page.waitForTimeout(3000)
    child.kill('SIGSTOP')
    await page.waitForTimeout(40_000)
    const control = longestSilence(beats(), from, podNow())
    child.kill('SIGCONT'); child.kill('SIGKILL')
    test.info().annotations.push({ type: 'E5 control', description: `a frozen kubectl attach: longest silence ${control.gap}s over ${control.count} beats` + (control.gap >= 10 ? ' (this cluster passes a stall on: the beats are evidence)' : ' (this cluster does not pass a stall on: the beats are not evidence of the fix)') })
  })

  test('E6 a key held down is not the second press, and two presses after letting go are', async ({ page }) => {
    test.setTimeout(120_000)
    await openWindow(page, 'ints')
    const ints = () => Number(kubectl(`-n ${NS} exec ints -- sh -c 'wc -l < /tmp/ints'`).trim() || '0')
    await page.keyboard.down('Control')
    await page.keyboard.down('c')
    await page.waitForTimeout(1000)
    for (let i = 0; i < 8; i++) { await page.keyboard.down('c'); await page.waitForTimeout(60) } // auto repeat
    await page.keyboard.up('c')
    await page.keyboard.up('Control')
    await page.waitForTimeout(1500)
    expect(ints(), 'Ctrl-C held down reached the program').toBe(0)
    await page.waitForTimeout(3200) // the first press's three seconds are over
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+c')
    await expect.poll(ints, { timeout: 10_000 }).toBeGreaterThan(0)
  })

  test('E8 a program that ends under the window is said to have ended', async ({ page }) => {
    test.setTimeout(120_000)
    const before = state('bye')
    await openWindow(page, 'bye')
    await typeLine(page, 'exit')
    // the pod shows the exit a moment later: the window waits for it before it says anything of the program
    // (a short part of the line: a long one is cut across the terminal's rows)
    await expect(rowsOf(page)).toContainText('The program ended.', { timeout: 30_000 })
    await expect(rowsOf(page)).not.toContainText('still running')
    await expect.poll(() => state('bye').restarts, { timeout: 30_000 }).toBe(before.restarts + 1)
  })

  test('E7 an ordinary close leaves one success row of the attach and no failed one; a refused attach leaves a failed one', async ({ page, request }) => {
    const headers = await login(request)
    const rowsOf = async (pod: string) => {
      const body = await (await request.get('/api/v1/auth/admin/audit-logs?action=k8s.pod.attach&limit=200', { headers })).json()
      const items = (Array.isArray(body) ? body : body.items || []) as Array<Record<string, any>>
      // the list serializes audit.Record as it is (Go field names)
      return items.filter((r) => (r.TargetID ?? r.target_id) === pod)
    }
    const had = (await rowsOf('ticker')).length

    // control: the refusal of a container with no terminal is a failed row, so the failed-row filter below can see one
    await page.request.get(`/api/v1/cluster/namespaces/${NS}/pods/catpod/attach/ws?cluster=${CLUSTER}&container=app`)
    await expect.poll(async () => (await rowsOf('catpod')).filter((r) => (r.Result ?? r.result) === 'failure').length, { timeout: 15_000, message: 'the control: a refused attach must be a failed row' }).toBeGreaterThan(0)

    await openWindow(page, 'ticker')
    await page.getByTestId('dock-panel').getByRole('button', { name: tr('common.close'), exact: true }).click()
    await page.waitForTimeout(3000)
    const rows = await rowsOf('ticker')
    expect(rows.length - had, JSON.stringify(rows.slice(0, 3))).toBe(1)
    expect(rows.filter((r) => (r.Result ?? r.result) === 'failure').length).toBe(0)
  })
})
