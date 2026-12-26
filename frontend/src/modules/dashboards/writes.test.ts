import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InternalAxiosRequestConfig } from 'axios'

import { client } from '@/services/api/client'
import { dashboardsApi } from './api'
import type { Dashboard, DashboardEnvelope, ImportAnswer, ImportPreview, ValidateAnswer } from './model'
import {
  bodyBytes, exportFileName, exportText, importBody, importCluster, MAX_IMPORT_BYTES, previewImport, readGrafana, restoreVersion, reasonOf, runImport, saveDashboard,
} from './writes'

// The module's writes as the screens run them: a save (the check first, then the write at the version read), a
// restore, the preview and the import of a Grafana dashboard with the report, and an export's file. Each ends in one
// outcome the screen words; the routes are the service's.

const doc: Dashboard = { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { id: 'd1', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 }, spec: { time: { from: 'now-6h', to: 'now' }, panels: { a: { kind: 'text' } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 24, h: 4 }] } } }
const envelope = (version: number): DashboardEnvelope => ({ dashboard: { ...doc, metadata: { ...doc.metadata, version } }, visibility: 'private', owner_user_id: 'u1', created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-03T00:00:00Z' })
const failure = (status: number, detail = 'why', problems?: unknown) => Object.assign(new Error(`status ${status}`), { response: { status, data: { detail, ...(problems ? { problems } : {}) } } })

function fakeApi() {
  return {
    validate: vi.fn(async (): Promise<ValidateAnswer> => ({ valid: true, problems: [] })),
    create: vi.fn(async () => envelope(1)),
    update: vi.fn(async () => envelope(4)),
    restore: vi.fn(async () => envelope(5)),
    importPreview: vi.fn(async (): Promise<ImportPreview> => ({ valid: true, problems: [], dashboard: doc, visibility: 'private', report: { panels: 1, preserved: [], dropped: ['id'], adjusted: [], unsupported: [] } })),
    import: vi.fn(async (): Promise<ImportAnswer> => ({ ...envelope(1), report: { panels: 1, preserved: [], dropped: ['id'], adjusted: [], unsupported: [] } })),
  }
}

describe('a save', () => {
  it('checks the document first and does not write one the service would refuse', async () => {
    const api = fakeApi()
    api.validate.mockResolvedValueOnce({ valid: false, problems: [{ path: 'spec.panels', message: 'a dashboard needs at least one panel' }] })
    expect(await saveDashboard(api, { id: 'd1', dashboard: doc })).toEqual({ kind: 'invalid', problems: [{ path: 'spec.panels', message: 'a dashboard needs at least one panel' }] })
    expect(api.update).not.toHaveBeenCalled()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('updates at the version read, with the visibility and the trimmed note, or creates when there is no id', async () => {
    const api = fakeApi()
    expect(await saveDashboard(api, { id: 'd1', dashboard: doc, visibility: 'shared', message: '  more panels ' })).toEqual({ kind: 'saved', envelope: envelope(4) })
    expect(api.update).toHaveBeenCalledWith('d1', { dashboard: doc, visibility: 'shared', message: 'more panels' })
    expect((api.update.mock.calls[0] as unknown[])[1]).toMatchObject({ dashboard: { metadata: { version: 3 } } })
    await saveDashboard(api, { dashboard: doc, message: ' ' })
    expect(api.create).toHaveBeenCalledWith({ dashboard: doc })
  })

  it('names the hours of a temporary dashboard on a create alone, never on an update, and none by default', async () => {
    const api = fakeApi()
    await saveDashboard(api, { dashboard: doc, expiresInHours: 24 })
    expect(api.create).toHaveBeenCalledWith({ dashboard: doc, expires_in_hours: 24 })
    await saveDashboard(api, { id: 'd1', dashboard: doc, expiresInHours: 24 })
    expect(api.update).toHaveBeenCalledWith('d1', { dashboard: doc })
    await saveDashboard(api, { dashboard: doc, expiresInHours: 0 })
    expect(api.create).toHaveBeenLastCalledWith({ dashboard: doc })
  })

  it('sends a linked panel as its link alone to the check, the update and the create, never what a read filled in', async () => {
    const filled = { kind: 'text', title: 'notes', options: { content: 'x'.repeat(400_000) }, libraryPanel: { id: 'l1', name: 'Notes', version: 4, uses: 3 }, repeat: { variable: 'ns' } } as unknown as Dashboard['spec']['panels'][string]
    const linked: Dashboard = { ...doc, spec: { ...doc.spec, panels: { a: filled, own: { kind: 'text', title: 'mine' } } } }
    const links = { a: { kind: 'text', libraryPanel: { id: 'l1', version: 4 }, repeat: { variable: 'ns' } }, own: { kind: 'text', title: 'mine' } }
    const api = fakeApi()
    await saveDashboard(api, { id: 'd1', dashboard: linked })
    await saveDashboard(api, { dashboard: linked })
    const sent = [api.validate.mock.calls[0], api.update.mock.calls[0], api.create.mock.calls[0]].map((c) => JSON.stringify(c))
    for (const s of sent) expect(s.length).toBeLessThan(2_000)
    expect((api.validate.mock.calls[0] as unknown as [Dashboard])[0].spec.panels).toEqual(links)
    expect((api.update.mock.calls[0] as unknown as [string, { dashboard: Dashboard }])[1].dashboard.spec.panels).toEqual(links)
    expect((api.create.mock.calls[0] as unknown as [{ dashboard: Dashboard }])[0].dashboard.spec.panels).toEqual(links)
  })

  it('writes when the check cannot be asked, and the write answers', async () => {
    const api = fakeApi()
    api.validate.mockRejectedValueOnce(failure(403))
    expect((await saveDashboard(api, { id: 'd1', dashboard: doc })).kind).toBe('saved')
  })

  it("says the write's answer: another save in between, a taken name, a refusal, a document refused, too large", async () => {
    const cases: [unknown, unknown][] = [
      [failure(409, 'The dashboard is at version 5, not 3: read it again'), { kind: 'conflict', reason: 'The dashboard is at version 5, not 3: read it again', current: 5 }],
      [failure(409, 'Another dashboard of folder "" is named "nodes"'), { kind: 'nameTaken', reason: 'Another dashboard of folder "" is named "nodes"' }],
      [failure(403, 'You do not hold resource.dashboard.write on cluster c1'), { kind: 'refused', reason: 'You do not hold resource.dashboard.write on cluster c1' }],
      [failure(404, 'No dashboard has this id'), { kind: 'refused', reason: 'No dashboard has this id' }],
      [failure(400, 'The dashboard is not valid', [{ path: 'metadata.version', message: 'is required' }]), { kind: 'invalid', problems: [{ path: 'metadata.version', message: 'is required' }] }],
      [failure(413, 'past 1 MiB'), { kind: 'tooLarge', reason: 'past 1 MiB' }],
      [failure(503, 'audit unavailable'), { kind: 'failed', reason: 'audit unavailable' }],
    ]
    for (const [err, outcome] of cases) {
      const api = fakeApi()
      api.update.mockRejectedValueOnce(err)
      expect(await saveDashboard(api, { id: 'd1', dashboard: doc })).toEqual(outcome)
    }
  })
})

describe('a restore', () => {
  it('saves the kept version again as the newest, with the note given or the service\'s own', async () => {
    const api = fakeApi()
    expect(await restoreVersion(api, 'd1', 2, '  ')).toEqual({ kind: 'restored', envelope: envelope(5), from: 2 })
    expect(api.restore).toHaveBeenLastCalledWith('d1', 2, undefined)
    await restoreVersion(api, 'd1', 2, ' back to the good one ')
    expect(api.restore).toHaveBeenLastCalledWith('d1', 2, 'back to the good one')
  })

  it('says a version no longer kept, a refusal, another save in between and a failure', async () => {
    for (const [status, kind] of [[404, 'missing'], [403, 'refused'], [409, 'conflict'], [503, 'failed']] as const) {
      const api = fakeApi()
      api.restore.mockRejectedValueOnce(failure(status, `answer ${status}`))
      expect(await restoreVersion(api, 'd1', 2)).toEqual({ kind, reason: `answer ${status}` })
    }
  })

  it('says which field a refused version was refused for, and why', async () => {
    const api = fakeApi()
    const refused = failure(400, 'The dashboard is not valid', [{ path: 'spec.variables[0].current', message: 'you cannot read this cluster' }, { path: '', message: 'too large' }])
    api.restore.mockRejectedValueOnce(refused)
    const reason = 'spec.variables[0].current: you cannot read this cluster; too large'
    expect(await restoreVersion(api, 'd1', 2)).toEqual({ kind: 'failed', reason })
    // the library section words a refused save with the same function
    expect(reasonOf(refused)).toBe(reason)
    expect(reasonOf(failure(409, 'another save'))).toBe('another save')
  })
})

describe('an import', () => {
  it('reads the pasted or chosen text as one JSON object', () => {
    expect(readGrafana('  ')).toEqual({ ok: false, problem: 'empty' })
    expect(readGrafana('{"title":')).toMatchObject({ ok: false, problem: 'notJson' })
    expect(readGrafana('[1]')).toEqual({ ok: false, problem: 'notObject' })
    expect(readGrafana('{"title":"Nodes","schemaVersion":41}')).toEqual({ ok: true, value: { title: 'Nodes', schemaVersion: 41 } })
  })

  it('sends only the fields given: an empty name, folder, note and the picked-on-the-dashboard cluster are the service\'s defaults', () => {
    expect(importBody({ title: 'x' }, { name: ' ', folder: '', cluster: '*', visibility: 'private', message: '' })).toEqual({ grafana: { title: 'x' }, visibility: 'private' })
    expect(importBody({ title: 'x' }, { name: 'nodes ', folder: ' ops', cluster: 'c1', visibility: 'shared', message: ' first ' })).toEqual({ grafana: { title: 'x' }, name: 'nodes', folder: 'ops', cluster: 'c1', visibility: 'shared', message: 'first' })
  })

  it("goes to the console's cluster until another is picked, and to every cluster without one", () => {
    const listed = [{ id: 'c1' }, { id: 'c2' }]
    expect(importCluster('', 'c1', listed)).toBe('c1')
    expect(importCluster('', 'c1', undefined)).toBe('c1') // before the list answers
    expect(importCluster('', 'c1', [])).toBe('c1')
    expect(importCluster('*', 'c1', listed)).toBe('*')
    expect(importCluster('c2', 'c1', listed)).toBe('c2')
    expect(importCluster('', '', listed)).toBe('*')
    expect(importCluster('', 'gone', listed)).toBe('*')
    expect(importBody({ title: 'x' }, { name: '', folder: '', cluster: importCluster('', 'c1', listed), visibility: 'private', message: '' })).toMatchObject({ cluster: 'c1' })
  })

  it('counts the body as it goes out, against the 1 MiB the service takes', () => {
    const body = (n: number) => ({ grafana: { title: 'x'.repeat(n) } })
    const base = bodyBytes(body(0))
    expect(bodyBytes(body(MAX_IMPORT_BYTES - base))).toBe(MAX_IMPORT_BYTES)
    expect(bodyBytes(body(MAX_IMPORT_BYTES - base + 1))).toBe(MAX_IMPORT_BYTES + 1)
    expect(bodyBytes({ grafana: { title: 'ü' } })).toBe(bodyBytes({ grafana: { title: 'u' } }) + 1)
  })

  it('previews with the service, and goes on without a preview where the service has no such route', async () => {
    const api = fakeApi()
    const b = importBody({ title: 'x' }, { name: '', folder: '', cluster: '*', visibility: 'private', message: '' })
    const p = await previewImport(api, b)
    expect(p.kind === 'preview' && p.preview.report?.dropped).toEqual(['id'])
    expect(api.importPreview).toHaveBeenCalledWith(b)
    for (const status of [404, 405]) {
      api.importPreview.mockRejectedValueOnce(failure(status))
      expect(await previewImport(api, b)).toEqual({ kind: 'noPreview' })
    }
    api.importPreview.mockRejectedValueOnce(failure(403, 'no read'))
    expect(await previewImport(api, b)).toEqual({ kind: 'refused', reason: 'no read' })
    api.importPreview.mockRejectedValueOnce(failure(413, 'past 1 MiB'))
    expect(await previewImport(api, b)).toEqual({ kind: 'tooLarge', reason: 'past 1 MiB' })
  })

  it('imports and says the answer: stored with its report, a document refused, a taken name, a refusal', async () => {
    const api = fakeApi()
    const b = { grafana: { title: 'x' }, visibility: 'private' as const }
    const ok = await runImport(api, b)
    expect(ok.kind === 'imported' && ok.answer.report.panels).toBe(1)
    const cases: [unknown, unknown][] = [
      [failure(400, 'The dashboard is not valid', [{ path: 'grafana', message: 'schemaVersion 12 is older than 16' }]), { kind: 'invalid', problems: [{ path: 'grafana', message: 'schemaVersion 12 is older than 16' }] }],
      [failure(409, 'The names "x" to "x-10" of folder "" are taken: send the name to give it'), { kind: 'nameTaken', reason: 'The names "x" to "x-10" of folder "" are taken: send the name to give it' }],
      [failure(403, 'You do not hold resource.dashboard.write on every cluster'), { kind: 'refused', reason: 'You do not hold resource.dashboard.write on every cluster' }],
      [failure(413, 'past 1 MiB'), { kind: 'tooLarge', reason: 'past 1 MiB' }],
    ]
    for (const [err, outcome] of cases) {
      api.import.mockRejectedValueOnce(err)
      expect(await runImport(api, b)).toEqual(outcome)
    }
  })
})

describe('an export', () => {
  it("names the file after the dashboard and the form, and writes Grafana's JSON indented", () => {
    expect(['classic', 'classic-shared', 'v2', 'v2-shared'].map((f) => exportFileName('nodes', f as 'classic'))).toEqual(['nodes.json', 'nodes-classic-shared.json', 'nodes-v2.json', 'nodes-v2-shared.json'])
    expect(exportFileName('', 'classic')).toBe('dashboard.json')
    expect(exportText({ a: [1] })).toBe('{\n  "a": [\n    1\n  ]\n}')
  })
})

describe('the routes', () => {
  const sent: { method?: string; url?: string; params?: unknown; data?: unknown }[] = []
  let adapter: typeof client.defaults.adapter
  beforeEach(() => {
    sent.length = 0
    adapter = client.defaults.adapter
    client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      sent.push({ method: config.method, url: config.url, params: config.params, data: config.data === undefined ? undefined : JSON.parse(String(config.data)) })
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }
  })
  afterEach(() => {
    client.defaults.adapter = adapter
  })

  it('are those of dashboards-service under /dashboards', async () => {
    await dashboardsApi.validate(doc)
    await dashboardsApi.create({ dashboard: doc })
    await dashboardsApi.update('d 1', { dashboard: doc, message: 'm' })
    await dashboardsApi.remove('d1')
    await dashboardsApi.versions('d1')
    await dashboardsApi.restore('d1', 2)
    await dashboardsApi.restore('d1', 2, 'note')
    await dashboardsApi.importPreview({ grafana: { title: 'x' } })
    await dashboardsApi.import({ grafana: { title: 'x' }, cluster: 'c1' })
    await dashboardsApi.export('d1', 'v2-shared')
    await dashboardsApi.version('d 1', 3)
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      'post /dashboards/validate', 'post /dashboards/', 'put /dashboards/d%201', 'delete /dashboards/d1', 'get /dashboards/d1/versions',
      'post /dashboards/d1/versions/2/restore', 'post /dashboards/d1/versions/2/restore', 'post /dashboards/import/preview', 'post /dashboards/import', 'get /dashboards/d1/export',
      'get /dashboards/d%201/versions/3',
    ])
    expect(sent[0].data).toEqual(doc)
    expect(sent[2].data).toEqual({ dashboard: doc, message: 'm' })
    expect([sent[5].data, sent[6].data]).toEqual([undefined, { message: 'note' }])
    expect(sent[8].data).toEqual({ grafana: { title: 'x' }, cluster: 'c1' })
    expect(sent[9].params).toMatchObject({ format: 'v2-shared' })
    expect(sent[10].data).toBeUndefined()
  })
})
