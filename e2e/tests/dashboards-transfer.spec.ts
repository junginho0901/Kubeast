import { test, expect } from '@playwright/test'
import {
  ACT, ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, ID_SHAPE, Made, bearer, classicJson, docOf, dropPerson, login, makePerson, moduleOff, stamp,
  type Person,
} from './dashboards-crud-support'

// The dashboards module's Grafana exchange: import a dashboard JSON on the import screen (pasted and from a file) and
// over the API, the bodies it refuses, and the four export formats on the export window and over the API, with a classic
// export imported again, and a Grafana traces panel through import and export. The JSON is one stat panel or one traces
// panel; nothing reads a store, so no seed is needed.
//
// It runs when the dashboards module is on for the cluster and skips with the reason otherwise. Every dashboard and
// account it makes is deleted at the end.

test.describe('dashboards: import from and export to Grafana', () => {
  let admin = ''
  let skip = ''
  let reader: Person | undefined
  const made = new Made()
  const run = `e2edash${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    reader = await makePerson(request, admin, 'xfer-reader', 'Read')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    await dropPerson(request, admin, reader)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const fresh = (kind: string) => {
    const tok = `${kind}${run}${stamp()}x`
    return { tok, uid: `e2e-${tok}`, title: `E2E ${tok}` }
  }
  const listed = async (request: import('@playwright/test').APIRequestContext, tok: string) =>
    ((await (await request.get(`/api/v1/dashboards/?q=${tok}`, { headers: bearer(admin) })).json()).items as Array<{ id: string; name: string; title: string }>)

  test('the import screen checks a pasted dashboard without storing it, then imports it as a private version 1', async ({ request, page }) => {
    const { tok, uid, title } = fresh('paste')
    await page.goto('/dashboards/import', ACT)
    await expect(page.getByTestId('dashboard-import')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('import-cluster').click(ACT)
    await page.getByTestId(`import-cluster-${CLUSTER}`).click(ACT)
    await page.getByTestId('import-text').fill(JSON.stringify(classicJson(title, uid)), ACT)

    await page.getByTestId('import-check').click(ACT)
    await expect(page.getByTestId('import-preview-valid')).toContainText(title, { timeout: 20_000 })
    expect(await listed(request, tok), 'a check stores nothing').toHaveLength(0)

    await page.getByTestId('import-run').click(ACT)
    await expect(page.getByTestId('import-done')).toContainText(title, { timeout: 20_000 })
    await expect(page.getByTestId('import-done').getByTestId('import-report-summary')).toContainText('1')
    const href = await page.getByTestId('import-open').getAttribute('href')
    const id = (href ?? '').split('/').pop() ?? ''
    expect(id).toMatch(ID_SHAPE)
    made.track(id, admin)

    const env = await (await request.get(`/api/v1/dashboards/${id}`, { headers: bearer(admin) })).json()
    expect(env.visibility).toBe('private')
    expect(env.dashboard.metadata).toMatchObject({ title, version: 1, scope: { cluster: CLUSTER }, tags: ['e2e-transfer'] })
    expect(env.dashboard.source).toMatchObject({ kind: 'grafana-v1', schemaVersion: 39, uid })
    expect(env.dashboard.source.raw, 'the owner has the Grafana JSON it came from').toBeTruthy()
    expect(Object.keys(env.dashboard.spec.panels)).toHaveLength(1)
    const versions = await (await request.get(`/api/v1/dashboards/${id}/versions`, { headers: bearer(admin) })).json()
    expect(versions.items[0].message).toBe('Imported from Grafana')
  })

  test('a file chosen on the import screen fills the box, and the same title imported again takes a numbered name', async ({ request, page }) => {
    const { tok, uid, title } = fresh('file')
    const text = JSON.stringify(classicJson(title, uid))
    const first = await made.imported(request, admin, { grafana: JSON.parse(text), cluster: CLUSTER })
    const firstName = first.dashboard.metadata.name

    await page.goto('/dashboards/import', ACT)
    await expect(page.getByTestId('dashboard-import')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('import-cluster').click(ACT)
    await page.getByTestId(`import-cluster-${CLUSTER}`).click(ACT)
    // the picker is a button: it makes the file input itself and opens the browser's chooser
    const chooser = page.waitForEvent('filechooser')
    await page.getByTestId('import-file').click(ACT)
    await (await chooser).setFiles({ name: 'grafana.json', mimeType: 'application/json', buffer: Buffer.from(text) })
    await expect(page.getByTestId('import-text')).toHaveValue(text)
    await page.getByTestId('import-run').click(ACT)
    await expect(page.getByTestId('import-done')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('import-renamed')).toContainText(`${firstName}-2`)
    const id = ((await page.getByTestId('import-open').getAttribute('href')) ?? '').split('/').pop() ?? ''
    made.track(id, admin)

    const rows = await listed(request, tok)
    expect(rows.map((r) => r.name).sort()).toEqual([firstName, `${firstName}-2`].sort())
  })

  test('bodies that are not Grafana\'s dashboard are 400 and store nothing; a name that is taken is a 409', async ({ request }) => {
    const { tok, uid, title } = fresh('refuse')
    const post = (data: Record<string, unknown>) => request.post('/api/v1/dashboards/import', { headers: bearer(admin), data })

    const v2alpha1 = await post({ grafana: { apiVersion: 'dashboard.grafana.app/v2alpha1', kind: 'Dashboard', metadata: { name: uid }, spec: { title } }, cluster: CLUSTER })
    expect(v2alpha1.status(), 'Grafana 12 schema v2alpha1').toBe(400)
    const old = await post({ grafana: classicJson(title, uid, 10), cluster: CLUSTER })
    expect(old.status(), 'a classic dashboard below schemaVersion 16').toBe(400)
    const noGrafana = await post({ cluster: CLUSTER })
    expect(noGrafana.status(), 'no grafana field').toBe(400)
    const extra = await post({ grafana: classicJson(title, uid), cluster: CLUSTER, colour: 'blue' })
    expect(extra.status(), 'a field outside the table').toBe(400)
    expect(await listed(request, tok), 'refused imports store nothing').toHaveLength(0)

    const named = await made.imported(request, admin, { grafana: classicJson(title, uid), cluster: CLUSTER, name: `e2e-named-${tok}` })
    expect(named.dashboard.metadata.name).toBe(`e2e-named-${tok}`)
    const taken = await post({ grafana: classicJson(title, uid), cluster: CLUSTER, name: `e2e-named-${tok}` })
    expect(taken.status(), 'a name sent that is taken').toBe(409)
  })

  test('the preview answers what an import would store and stores nothing', async ({ request }) => {
    const { tok, uid, title } = fresh('preview')
    const res = await request.post('/api/v1/dashboards/import/preview', { headers: bearer(admin), data: { grafana: classicJson(title, uid), cluster: CLUSTER } })
    expect(res.status(), await res.text()).toBe(200)
    const body = await res.json()
    expect(body.valid).toBe(true)
    expect(body.dashboard.metadata.title).toBe(title)
    expect(body.report.panels).toBe(1)
    expect(await listed(request, tok)).toHaveLength(0)
  })

  test('each export format answers its own shape: classic keeps the source\'s uid, title and tags; v2 is the resource', async ({ request }) => {
    const { uid, title } = fresh('export')
    const env = await made.imported(request, admin, { grafana: classicJson(title, uid), cluster: CLUSTER })
    const id = env.dashboard.metadata.id
    const get = (format?: string) => request.get(`/api/v1/dashboards/${id}/export${format ? `?format=${format}` : ''}`, { headers: bearer(admin) })

    const classic = await (await get()).json()
    expect(classic.format).toBe('classic')
    expect(classic.grafana).toMatchObject({ uid, title, tags: ['e2e-transfer'], schemaVersion: 39 })
    expect(classic.grafana.panels).toHaveLength(1)
    expect(classic.grafana.panels[0].title).toBe('Up')
    expect(classic.report).toBeTruthy()

    const shared = await (await get('classic-shared')).json()
    expect(shared.format).toBe('classic-shared')
    expect(shared.grafana.title).toBe(title)

    const v2 = await (await get('v2')).json()
    expect(v2.format).toBe('v2')
    expect(String(v2.grafana.apiVersion)).toContain('dashboard.grafana.app/v2')
    const v2shared = await (await get('v2-shared')).json()
    expect(v2shared.format).toBe('v2-shared')

    const bad = await get('yaml')
    expect(bad.status()).toBe(400)
    expect((await bad.json()).detail).toContain('classic-shared')
  })

  test('a dashboard made in Kubeast exports under its name, and a classic one older than schemaVersion 36 is not written as v2', async ({ request }) => {
    const { uid, title } = fresh('made')
    const own = await made.dashboard(request, admin, docOf(uid, title))
    const classic = await (await request.get(`/api/v1/dashboards/${own.dashboard.metadata.id}/export`, { headers: bearer(admin) })).json()
    expect(classic.grafana.uid, 'no source uid: the name stands in').toBe(uid)
    expect(classic.grafana.title).toBe(title)

    const oldOne = fresh('old')
    const imported = await made.imported(request, admin, { grafana: classicJson(oldOne.title, oldOne.uid, 27), cluster: CLUSTER })
    const id = imported.dashboard.metadata.id
    const v2 = await request.get(`/api/v1/dashboards/${id}/export?format=v2`, { headers: bearer(admin) })
    expect(v2.status()).toBe(409)
    expect((await v2.json()).detail).toContain('schemaVersion 36 to 42')
    const asClassic = await request.get(`/api/v1/dashboards/${id}/export?format=classic`, { headers: bearer(admin) })
    expect(asClassic.status()).toBe(200)
  })

  test('a classic export imported again gives a dashboard of the same title and panels', async ({ request }) => {
    const { tok, uid, title } = fresh('round')
    const env = await made.imported(request, admin, { grafana: classicJson(title, uid), cluster: CLUSTER })
    const exported = await (await request.get(`/api/v1/dashboards/${env.dashboard.metadata.id}/export`, { headers: bearer(admin) })).json()

    const again = await made.imported(request, admin, { grafana: exported.grafana, cluster: CLUSTER })
    expect(again.dashboard.metadata.title).toBe(title)
    expect(Object.keys(again.dashboard.spec.panels)).toHaveLength(Object.keys(env.dashboard.spec.panels).length)
    expect(again.dashboard.metadata.id).not.toBe(env.dashboard.metadata.id)
    expect(await listed(request, tok)).toHaveLength(2)
  })

  test("a Grafana traces panel imports as kind traces over Tempo and exports as Grafana's traces type with its trace ID", async ({ request }) => {
    const { uid, title } = fresh('traces')
    const traceId = '0af7651916cd43dd8448eb211c80319c'
    const tempo = { type: 'tempo', uid: 'tempo' }
    const grafana = {
      ...classicJson(title, uid),
      panels: [{
        id: 1, type: 'traces', title: 'The trace', datasource: tempo, gridPos: { x: 0, y: 0, w: 24, h: 10 },
        targets: [{ refId: 'A', datasource: tempo, query: traceId, queryType: 'traceql', limit: 20, tableType: 'traces' }],
      }],
    }
    const env = await made.imported(request, admin, { grafana, cluster: CLUSTER })
    const panels = Object.values(env.dashboard.spec.panels) as Array<{ kind: string; queries: Array<{ store: string; expr: string }> }>
    expect(panels).toHaveLength(1)
    expect(panels[0].kind).toBe('traces')
    expect(panels[0].queries[0]).toMatchObject({ store: 'tempo', expr: traceId })

    const out = await (await request.get(`/api/v1/dashboards/${env.dashboard.metadata.id}/export`, { headers: bearer(admin) })).json()
    expect(out.grafana.panels[0].type).toBe('traces')
    expect(out.grafana.panels[0].targets[0].query).toBe(traceId)
  })

  test('the export window shows the classic JSON, switches to v2, copies it and downloads a .json file', async ({ request, page }) => {
    const { uid, title } = fresh('window')
    const env = await made.imported(request, admin, { grafana: classicJson(title, uid), cluster: CLUSTER })
    const id = env.dashboard.metadata.id

    await page.goto(`/dashboards/${id}`, ACT)
    await expect(page.getByTestId('dashboard-view')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('dashboard-more').click(ACT)
    await page.getByTestId('dashboard-export').click(ACT)
    await expect(page.getByTestId('export-dialog')).toBeVisible()
    await expect(page.getByTestId('export-text')).toContainText(`"uid": "${uid}"`, { timeout: 20_000 })

    await page.getByTestId('export-format-v2').click(ACT)
    await expect(page.getByTestId('export-text')).toContainText('dashboard.grafana.app/v2', { timeout: 20_000 })
    await expect(page.getByTestId('export-failed')).toHaveCount(0)

    await page.getByTestId('export-copy').click(ACT)
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('dashboard.grafana.app/v2')

    const download = page.waitForEvent('download')
    await page.getByTestId('export-download').click(ACT)
    expect((await download).suggestedFilename()).toMatch(/\.json$/)
  })

  test('a reader exports a shared dashboard but cannot import; another person\'s private one cannot be exported', async ({ request }) => {
    const { uid, title } = fresh('who')
    const shared = await made.imported(request, admin, { grafana: classicJson(title, uid), cluster: CLUSTER, visibility: 'shared' })
    const privateOne = await made.imported(request, admin, { grafana: classicJson(`${title} private`, `${uid}-p`), cluster: CLUSTER })
    const r = reader as Person

    const exported = await request.get(`/api/v1/dashboards/${shared.dashboard.metadata.id}/export`, { headers: bearer(r.token) })
    expect(exported.status()).toBe(200)
    expect((await exported.json()).grafana.title).toBe(title)

    const noImport = await request.post('/api/v1/dashboards/import', { headers: bearer(r.token), data: { grafana: classicJson(`${title} r`, `${uid}-r`), cluster: CLUSTER } })
    if (noImport.status() === 201) made.track((await noImport.json()).dashboard.metadata.id, r.token)
    expect(noImport.status()).toBe(403)
    const hidden = await request.get(`/api/v1/dashboards/${privateOne.dashboard.metadata.id}/export`, { headers: bearer(r.token) })
    expect(hidden.status()).toBe(404)
  })
})
