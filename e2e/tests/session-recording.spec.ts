import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// Terminal session recording: with sessionRecording on (the dev kind install
// records into the S3 stand-in), a pod exec prints a "recorded" notice with
// the recording id, the output lands in an asciicast that admins replay or
// read as text — each read audited — and the exec audit row carries the id.
// Non-admins cannot list or read recordings.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const stamp = () => Date.now().toString(36)
const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-session-recording-')), 'kubeconfig')
fs.writeFileSync(kcPath, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
const psql = (sql: string) =>
  execFileSync('kubectl', ['--kubeconfig', kcPath, '--context', `kind-${runKind('kubeast')}`, '-n', 'kubeast', 'exec', 'deploy/postgres', '--', 'psql', '-U', 'kubeast', '-d', 'kubeast', '-tAc', sql], { encoding: 'utf8' }).trim()

type Frame = { channel: number; text: string }

// Opens the exec socket from the app origin (login cookie), sends each input
// after the previous `until` text shows up, and resolves when the last one
// shows up or the socket closes.
async function execSession(page: Page, path: string, steps: { send: string; until: string }[]): Promise<Frame[]> {
  return page.evaluate(
    ({ path, steps }) =>
      new Promise<Frame[]>((resolve) => {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
        const ws = new WebSocket(`${proto}//${location.host}${path}`)
        ws.binaryType = 'arraybuffer'
        const frames: Frame[] = []
        let step = -1
        const finish = () => {
          try { ws.close() } catch { /* ignore */ }
          resolve(frames)
        }
        ws.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            frames.push({ channel: 0, text: ev.data })
          } else {
            const buf = new Uint8Array(ev.data as ArrayBuffer)
            frames.push({ channel: buf[0], text: new TextDecoder().decode(buf.slice(1)) })
          }
          const all = frames.map((f) => f.text).join('')
          if (step === -1 && frames.some((f) => f.channel === 1)) {
            step = 0
            ws.send(steps[0].send)
            return
          }
          if (step >= 0 && all.split(steps[step].until).length > 2) {
            // the text appears twice: the echoed command and its output
            step++
            if (step >= steps.length) return finish()
            ws.send(steps[step].send)
          }
        }
        ws.onclose = () => resolve(frames)
        ws.onerror = () => resolve(frames)
        setTimeout(finish, 30_000)
      }),
    { path, steps },
  )
}

async function firstPod(request: APIRequestContext, namespace: string, prefix: string): Promise<string> {
  const res = await request.get(`/api/v1/cluster/namespaces/${namespace}/pods?cluster=self`)
  expect(res.ok()).toBeTruthy()
  const body = await res.json()
  const items: any[] = Array.isArray(body) ? body : body.items || body.pods || []
  const name = items.map((p) => (typeof p === 'string' ? p : p.name || p.metadata?.name || '')).find((n: string) => n.startsWith(prefix))
  expect(name, `a ${prefix}* pod`).toBeTruthy()
  return name as string
}

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}`).toBeTruthy()
  return sessionToken(res)
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}`, 'X-Requested-With': 'XMLHttpRequest' })

async function recordingOn(request: APIRequestContext): Promise<boolean> {
  const res = await request.get('/api/v1/cluster/recordings/config')
  return res.ok() && !!(await res.json()).enabled
}

// One recorded exec shared by the tests below (serial suite).
let recordingId = ''
let marker = ''

test.describe.serial('session recording', () => {
  test.beforeEach(async ({ request }) => {
    test.skip(!(await recordingOn(request)), 'session recording is off on this installation')
  })

  test('an exec is recorded: notice, uploaded asciicast, transcript, audit rows', async ({ page, request }) => {
    test.setTimeout(120_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const pod = await firstPod(request, 'kubeast', 'frontend-')
    marker = `kubeast-rec-${stamp()}`
    await page.goto('/')
    const frames = await execSession(page, `/api/v1/cluster/namespaces/kubeast/pods/${pod}/exec/ws?cluster=self&command=/bin/sh&cols=100&rows=30`, [
      { send: `echo ${marker}\r`, until: marker },
    ])
    const out = frames.map((f) => f.text).join('')
    const m = out.match(/This session is recorded \(([0-9a-f-]{36})\)/)
    expect(m, `notice in: ${out.slice(0, 300)}`).toBeTruthy()
    recordingId = m![1]

    // the session ended with the socket: the rest is uploaded right away
    await expect
      .poll(async () => (await (await request.get(`/api/v1/cluster/recordings/${recordingId}`, { headers: bearer(admin) })).json()).status, { timeout: 30_000 })
      .toBe('uploaded')
    const meta = await (await request.get(`/api/v1/cluster/recordings/${recordingId}`, { headers: bearer(admin) })).json()
    expect(meta).toMatchObject({ kind: 'exec', cluster: 'self', namespace: 'kubeast', target: pod, user_email: ADMIN_EMAIL, storage: 's3' })
    expect(meta.parts).toBeGreaterThan(0)

    const cast = await request.get(`/api/v1/cluster/recordings/${recordingId}/cast`, { headers: bearer(admin) })
    expect(cast.status()).toBe(200)
    expect(cast.headers()['content-type']).toContain('application/x-asciicast')
    const lines = (await cast.text()).trim().split('\n')
    expect(JSON.parse(lines[0])).toMatchObject({ version: 2, width: 100, height: 30 })
    expect(lines.slice(1).every((l) => Array.isArray(JSON.parse(l)))).toBe(true)
    expect(lines.join('\n')).toContain(marker)

    const text = await (await request.get(`/api/v1/cluster/recordings/${recordingId}/cast?format=text`, { headers: bearer(admin) })).text()
    expect(text).toContain(`echo ${marker}`)
    expect(text).not.toContain('\u001b[')

    const audit = async (action: string) =>
      ((await (await request.get(`/api/v1/auth/admin/audit-logs?action=${action}&limit=20`, { headers: bearer(admin) })).json()).items ?? []) as any[]
    const exec = (await audit('k8s.pod.exec')).find((i) => (i.After ?? i.after)?.recording_id === recordingId)
    expect(exec, 'k8s.pod.exec row carries the recording id').toBeTruthy()
    const reads = (await audit('admin.session.read')).filter((i) => (i.TargetID ?? i.target_id) === recordingId)
    expect(reads.length, 'cast + text reads are audited').toBeGreaterThanOrEqual(2)
    expect(reads.some((i) => (i.After ?? i.after)?.format === 'text')).toBe(true)
  })

  test('the notice is in the screen language, and the recording keeps the same line', async ({ page, request }) => {
    test.setTimeout(120_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const pod = await firstPod(request, 'kubeast', 'frontend-')
    const mark = `kubeast-rec-ko-${stamp()}`
    await page.goto('/')
    const frames = await execSession(page, `/api/v1/cluster/namespaces/kubeast/pods/${pod}/exec/ws?cluster=self&command=/bin/sh&cols=100&rows=30&lang=ko`, [
      { send: `echo ${mark}\r`, until: mark },
    ])
    const out = frames.map((f) => f.text).join('')
    const m = out.match(/\[Kubeast\] 이 세션은 녹화됩니다 \(([0-9a-f-]{36})\)/)
    expect(m, `Korean notice in: ${out.slice(0, 300)}`).toBeTruthy()
    expect(out).not.toContain('This session is recorded')
    const id = m![1]
    await expect
      .poll(async () => (await (await request.get(`/api/v1/cluster/recordings/${id}`, { headers: bearer(admin) })).json()).status, { timeout: 30_000 })
      .toBe('uploaded')
    const text = await (await request.get(`/api/v1/cluster/recordings/${id}/cast?format=text`, { headers: bearer(admin) })).text()
    expect(text).toContain(`[Kubeast] 이 세션은 녹화됩니다 (${id})`)
  })

  test('Admin → Session recordings lists it and replays it; the audit row links to it', async ({ page }) => {
    test.skip(!recordingId, 'needs the recording from the previous test')
    await page.goto('/admin/session-recordings')
    const row = page.getByTestId(`recording-row-${recordingId}`)
    await expect(row).toBeVisible({ timeout: 15_000 })
    await page.getByTestId(`recording-play-${recordingId}`).click()
    const modal = page.getByTestId('recording-player-modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.ap-player, .ap-wrapper').first()).toBeVisible({ timeout: 15_000 })
    // Playback, not just the player: the terminal is WebAssembly and only runs when the gateway's CSP lets it compile.
    await expect(modal.locator('.ap-overlay-start')).toHaveCount(0, { timeout: 15_000 })
    await expect(modal.locator('.ap-timer')).toHaveText(/\d\d:\d\d/, { timeout: 15_000 })
    // the text is a file the window takes (hooks/useDownload): saved under the server's name, and a refusal says why
    // in the window instead of opening the error in the tab
    const [text] = await Promise.all([page.waitForEvent('download'), page.getByTestId('recording-download-text').click()])
    expect(text.suggestedFilename()).toBe(`${recordingId}.txt`)
    expect(fs.readFileSync((await text.path()) as string, 'utf8').length).toBeGreaterThan(0)
    const textUrl = (u: URL) => u.pathname.endsWith(`/recordings/${encodeURIComponent(recordingId)}/cast`) && u.searchParams.get('format') === 'text'
    await page.route(textUrl, (r) => r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ detail: 'e2e: the text is refused' }) }))
    const before = page.url()
    await page.getByTestId('recording-download-text').click()
    await expect(page.getByTestId('recording-download-failed')).toHaveText('Not downloaded: e2e: the text is refused')
    expect(page.url()).toBe(before)
    await expect(modal).toBeVisible()
    await page.unroute(textUrl)
    await page.keyboard.press('Escape')

    // the exec rows only: a page of the rows that fit the screen holds the newest few of every action
    await page.goto('/admin/audit')
    await page.getByPlaceholder('k8s.pod.delete').fill('k8s.pod.exec')
    await page.getByRole('button', { name: /^(Search|조회)$/ }).first().click()
    const play = page.getByTestId(`audit-play-${recordingId}`)
    await expect(play).toBeVisible({ timeout: 15_000 })
    await play.click()
    await expect(page.getByTestId('recording-player-modal')).toBeVisible()
  })

  test('a non-admin cannot list or read recordings', async ({ request }) => {
    test.skip(!recordingId, 'needs the recording from the previous test')
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const email = `e2e-rec-reader-${stamp()}@example.com`
    const pw = 'E2e-rec-pass1!'
    const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
    const roles = Array.isArray(raw) ? raw : raw.roles || raw.items || []
    const member = roles.find((r: any) => r.name === 'Member')
    const made = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E rec reader', email, password: pw, role_id: member.id } })
    expect(made.status()).toBe(201)
    const userId = madeUser((await made.json()).id, bearer(admin))
    try {
      await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/self`, { headers: bearer(admin), data: { role: 'Write' } })
      const user = await login(request, email, pw)
      expect((await request.get('/api/v1/cluster/recordings', { headers: bearer(user) })).status()).toBe(403)
      expect((await request.get(`/api/v1/cluster/recordings/${recordingId}/cast`, { headers: bearer(user) })).status()).toBe(403)
    } finally {
      await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
    }
  })

  // Re-QA #3 and #4: the list pages as many rows as fit the screen (it was every row on one page, and nothing past
  // 200), counted by the server, and an interrupted recording shows the size that was kept — not the bytes that never
  // left the lost spool file.
  // The interrupted one is a row the run writes as the recorder leaves one whose spool file was lost: bytes written
  // locally, no part uploaded (e2e-rec-lost-*, removed after).
  test('the list pages, and an interrupted recording shows what was kept', async ({ page, request }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const lostId = withUndo(`e2e-rec-lost-${stamp()}`, (i) => psql(`DELETE FROM session_recordings WHERE id = '${i}'`))
    psql(`DELETE FROM session_recordings WHERE id LIKE 'e2e-rec-lost-%'`)
    psql(`INSERT INTO session_recordings (id, kind, user_email, cluster, target, storage, status, bytes, uploaded_bytes, parts, started_at, ended_at)
      VALUES ('${lostId}', 'exec', 'e2e-rec-lost@kubeast.local', 'self', 'e2e-rec-lost', 's3', 'interrupted', 4096, 0, 0, now(), now())`)
    try {
      const answer = async (params: Record<string, string>) => request.get('/api/v1/cluster/recordings', { headers: bearer(admin), params: { cluster: '', ...params } })
      const list = async (params: Record<string, string>) => (await (await answer(params)).json()) as any[]
      const all = await list({ limit: '500' })
      expect((await list({ limit: '2', offset: '1' })).map((r) => r.id), 'the API skips offset rows').toEqual(all.slice(1, 3).map((r) => r.id))
      const counted = Number((await answer({ limit: '1' })).headers()['x-kubeast-total'])

      await page.goto('/admin/session-recordings')
      const rows = page.getByTestId('recordings-table').locator('tbody:not([aria-hidden="true"]) tr')
      const pager = page.getByTestId('recordings-pager')
      await expect(pager).toContainText(new RegExp(`Showing 1-\\d+ of ${counted}(?!\\d)`), { timeout: 15_000 })
      const size = Number(/Showing 1-(\d+) of/.exec(await pager.innerText())?.[1])
      test.skip(all.length <= size, `only ${all.length} recordings: a single page of ${size}`)
      await expect(rows).toHaveCount(size)
      const go = async (n: number) => {
        for (let cur = 1; cur < n; cur++) {
          await pager.getByRole('button', { name: /^(Next|다음)$/ }).click()
          await expect(rows.first()).toHaveAttribute('data-testid', `recording-row-${all[cur * size].id}`)
        }
      }
      await go(2)
      await expect(pager).toContainText(`Showing ${size + 1}-${Math.min(2 * size, counted)} of ${counted}`)

      const lost = all.find((r) => r.id === lostId)
      expect(lost, 'the interrupted recording the run wrote').toMatchObject({ status: 'interrupted', parts: 0, bytes: 4096 })
      await page.goto('/admin/session-recordings')
      await expect(rows.first()).toHaveAttribute('data-testid', `recording-row-${all[0].id}`, { timeout: 15_000 })
      await go(Math.floor(all.indexOf(lost) / size) + 1)
      const row = page.getByTestId(`recording-row-${lost.id}`)
      await expect(row.locator('td').nth(5)).toHaveText('0 B')
      await expect(row.locator('td').nth(6).locator('span')).toHaveAttribute('title', /nothing to play|재생할 내용이 없습니다/)
      await expect(page.getByTestId(`recording-play-${lost.id}`)).toBeDisabled()
    } finally {
      psql(`DELETE FROM session_recordings WHERE id = '${lostId}'`)
    }
  })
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
