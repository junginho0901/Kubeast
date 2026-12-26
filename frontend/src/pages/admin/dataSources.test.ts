import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const alerting = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/services/api/clusterAlerting', () => ({ clusterAlertingApi: alerting }))
const stores = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('@/services/api/clusterStores', () => ({ clusterStoresApi: stores }))
vi.mock('@/hooks/useAdaptiveTable', () => ({
  useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 2 }),
}))

import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '@/i18n/locales/en.json'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { ClusterFeatures } from '@/services/api'
import { PageContextProvider } from '@/components/PageContextProvider'
import DataSources from './DataSources'
import { alertingBody, fieldProblem } from './clusterAlertingForm'

// Admin → Data sources: there with alerting.mode b alone; reads only the rows on screen and only the table shown; who
// may not edit clusters gets no Save; a refused save names its field, a 409 asks for a new read.

const row = { write_target: 'export', rule_namespace: '', rule_label_key: '', rule_label_value: '', am_target: 'none', am_namespace: '', ruler_store: '', version: 0 }
const refused = (status: number, detail: string) => ({ response: { status, data: { detail } } })

// the sentences that take a value are read as the catalog words them
await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })

let mounted: Mounted | null = null
let client: QueryClient | null = null
beforeEach(() => {
  alerting.get.mockReset().mockResolvedValue(row)
  alerting.put.mockReset()
  stores.list.mockReset().mockResolvedValue({ items: [{ signal: 'logs', name: 'loki-a', is_default: true, auth: false }], maxPerSignal: 3 })
})
afterEach(async () => { await mounted?.unmount(); mounted = null })

async function page({ mode = 'b', modules = ['console', 'dashboards'], permissions = ['admin.clusters.list', 'admin.clusters.update'] }: { mode?: 'b' | 'c' | 'a'; modules?: string[]; permissions?: string[] } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client = qc
  const clusters = ['c1', 'c2', 'c3'].map((id) => ({ id, display_name: `name-${id}`, health_status: 'healthy' }))
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['me'], { permissions_matrix: { '*': permissions } })
  const features = { prometheus: { enabled: true }, modules: { enabled: modules }, ...(mode === 'a' ? {} : { alerting: { mode } }) } satisfies ClusterFeatures
  qc.setQueryData(['cluster-features', 'c1'], features)
  mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ['/admin/data-sources?cluster=c1'] },
    createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(DataSources))))))
  await mounted.settle()
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const type = async (m: Mounted, id: string, value: string) => { await m.change(m.find(id), value); await m.settle() }
// opens a choice of the window and presses the option of that text
const pick = async (m: Mounted, field: string, label: string) => {
  await press(m, `alerting-${field}`)
  await m.click(m.findAll((n) => n.attributes?.role === 'option' && n.textContent === label)[0] ?? null)
  await m.settle()
}
const open = async (m: Mounted) => { await press(m, 'data-sources-tab-alerting'); await press(m, 'data-sources-alerting-c1') }

describe('Admin → Data sources', () => {
  it('is not there outside alerting.mode b, and reads nothing', async () => {
    for (const mode of ['a', 'c'] as const) {
      const m = await page({ mode })
      expect(m.find('not-found')).not.toBeNull()
      await m.unmount()
      mounted = null
    }
    expect(alerting.get).not.toHaveBeenCalled()
    expect(stores.list).not.toHaveBeenCalled()
  })

  it('reads the stores of the rows on screen alone, and the targets once their tab is chosen', async () => {
    const m = await page()
    expect(stores.list.mock.calls.map((c) => c[0])).toEqual(['c1', 'c2'])
    expect(m.text()).toContain('loki-a')
    expect(alerting.get).not.toHaveBeenCalled()
    await press(m, 'data-sources-tab-alerting')
    expect(alerting.get.mock.calls.map((c) => c[0])).toEqual(['c1', 'c2'])
  })

  it('has the alerting targets alone with the dashboards module off', async () => {
    const m = await page({ modules: ['console'] })
    expect(m.find('data-sources-tab-stores')).toBeNull()
    expect(m.find('data-sources-table-alerting')).not.toBeNull()
    expect(stores.list).not.toHaveBeenCalled()
  })

  it('says a row could not be read, and does not draw it as none', async () => {
    alerting.get.mockRejectedValue(refused(500, 'boom'))
    const m = await page({ modules: ['console'] })
    expect(m.text()).toContain('boom')
    expect(m.text()).not.toContain('Download as YAML')
  })

  it('gives who may not edit clusters a window without Save', async () => {
    const m = await page({ permissions: ['admin.clusters.list'] })
    await open(m)
    expect(m.props(m.find('alerting-rule_namespace')).readOnly).toBe(true)
    expect(m.find('alerting-save')).toBeNull()
    for (const k of ['write_target', 'am_target']) expect(m.props(m.find(`alerting-${k}`)).disabled).toBe(true)
  })

  it('saves the whole document over the version read', async () => {
    alerting.get.mockResolvedValue({ ...row, version: 7 })
    alerting.put.mockResolvedValue({ ...row, rule_namespace: 'mon', version: 8 })
    const m = await page()
    await open(m)
    expect(m.props(m.find('alerting-save')).disabled).toBe(true)
    await type(m, 'alerting-rule_namespace', ' mon ')
    await press(m, 'alerting-save')
    expect(alerting.put).toHaveBeenCalledWith('c1', { ...row, rule_namespace: 'mon', version: 7 })
    expect(m.find('cluster-alerting')).toBeNull()
    expect(m.text()).toContain('mon')
  })

  it('says a refused value beside its field, until the field is changed', async () => {
    alerting.put.mockRejectedValue(refused(400, 'rule_namespace: not a namespace name'))
    const m = await page()
    await open(m)
    await type(m, 'alerting-rule_namespace', 'Bad_')
    await press(m, 'alerting-save')
    expect(m.props(m.find('alerting-rule_namespace'))['aria-invalid']).toBe(true)
    expect(m.props(m.find('alerting-rule_label_key'))['aria-invalid']).toBeUndefined()
    expect(m.text()).toContain('This is not a namespace name')
    await type(m, 'alerting-rule_namespace', 'good')
    expect(m.text()).not.toContain('This is not a namespace name')
  })

  const conflict = () => refused(409, 'the settings were changed by someone else; read them again')
  // a save that lost to another: theirs changed the namespace and the label, mine the namespace and the receivers' one
  const lost = async () => {
    alerting.get.mockResolvedValue({ ...row, version: 1 })
    alerting.put.mockRejectedValueOnce(conflict())
    const m = await page()
    await open(m)
    await type(m, 'alerting-rule_namespace', 'mine')
    await type(m, 'alerting-am_namespace', 'am-mine')
    await press(m, 'alerting-save')
    expect(m.props(m.find('alerting-save')).disabled).toBe(true)
    alerting.get.mockResolvedValue({ ...row, rule_namespace: 'theirs', rule_label_key: 'k', rule_label_value: 'v', version: 2 })
    return m
  }

  it('keeps what was typed when read again after a 409, says the saved value, and saves over the new version', async () => {
    const m = await lost()
    const window = m.find('cluster-alerting')
    await press(m, 'alerting-read-keep')
    expect(m.find('alerting-stale')).toBeNull()
    expect(m.find('cluster-alerting')).toBe(window)
    expect(m.props(m.find('alerting-rule_namespace')).value).toBe('mine')
    expect(m.props(m.find('alerting-am_namespace')).value).toBe('am-mine')
    expect(m.props(m.find('alerting-rule_label_key')).value).toBe('k')
    expect(m.text()).toContain('Saved by someone else: theirs.')
    alerting.put.mockResolvedValue({ ...row, version: 3 })
    await press(m, 'alerting-save')
    expect(alerting.put).toHaveBeenLastCalledWith('c1', { ...row, rule_namespace: 'mine', am_namespace: 'am-mine', rule_label_key: 'k', rule_label_value: 'v', version: 2 })
  })

  it('keeps the label pair together, so no pair nobody chose is saved', async () => {
    const stored = { ...row, rule_label_key: 'release', rule_label_value: 'a', version: 1 }
    alerting.get.mockResolvedValue(stored)
    alerting.put.mockRejectedValueOnce(conflict()).mockResolvedValue({ ...stored, version: 3 })
    const m = await page()
    await open(m)
    await type(m, 'alerting-rule_label_key', 'team')
    await press(m, 'alerting-save')
    alerting.get.mockResolvedValue({ ...stored, rule_label_value: 'b', version: 2 })
    await press(m, 'alerting-read-keep')
    expect(m.props(m.find('alerting-rule_label_value')).value).toBe('a')
    expect(m.find('alerting-clashed')!.textContent).toContain('Rule label name, Rule label value')
    await press(m, 'alerting-save')
    expect(alerting.put).toHaveBeenLastCalledWith('c1', { ...stored, rule_label_key: 'team', version: 2 })
  })

  it('still says a clashed field after a second 409, and takes no typing while it reads', async () => {
    const m = await lost()
    let answer: (v: unknown) => void = () => {}
    alerting.get.mockReturnValue(new Promise((r) => { answer = r }))
    await press(m, 'alerting-read-keep')
    expect(m.props(m.find('alerting-rule_namespace')).readOnly).toBe(true)
    expect(m.props(m.find('alerting-write_target')).disabled).toBe(true)
    await act(async () => { answer({ ...row, rule_namespace: 'theirs', version: 2 }) })
    await m.settle()
    alerting.put.mockRejectedValueOnce(conflict())
    await press(m, 'alerting-save')
    alerting.get.mockResolvedValue({ ...row, rule_namespace: 'theirs', version: 3 })
    await press(m, 'alerting-read-keep')
    expect(m.find('alerting-clashed')!.textContent).toContain('Rule namespace')
  })

  it('drops what was typed when asked to', async () => {
    const m = await lost()
    await press(m, 'alerting-read-drop')
    expect(m.props(m.find('alerting-rule_namespace')).value).toBe('theirs')
    expect(m.props(m.find('alerting-am_namespace')).value).toBe('')
  })

  it('keeps what was typed when the new read fails', async () => {
    const m = await lost()
    alerting.get.mockRejectedValue(refused(500, 'no answer'))
    await press(m, 'alerting-read-keep')
    expect(m.text()).toContain('no answer')
    expect(m.props(m.find('alerting-rule_namespace')).value).toBe('mine')
    expect(m.find('alerting-stale')).not.toBeNull()
  })

  it('keeps what was typed when the table behind reads the same settings again', async () => {
    const m = await page()
    await open(m)
    const window = m.find('cluster-alerting')
    await type(m, 'alerting-rule_namespace', 'mine')
    alerting.get.mockResolvedValue({ ...row, rule_namespace: 'theirs', version: 9 })
    await act(async () => { await client!.refetchQueries({ queryKey: ['cluster-alerting', 'c1'] }) })
    await m.settle()
    expect(m.props(m.find('alerting-rule_namespace')).value).toBe('mine')
    expect(m.find('cluster-alerting')).toBe(window)
  })

  it('is one window from the first read on, so closing gives the focus back to what opened it', async () => {
    let answer: (v: typeof row) => void = () => {}
    alerting.get.mockResolvedValueOnce(row).mockResolvedValueOnce(row)
    const m = await page()
    await press(m, 'data-sources-tab-alerting')
    alerting.get.mockReturnValue(new Promise((r) => { answer = r }))
    await press(m, 'data-sources-alerting-c1')
    const window = m.find('cluster-alerting')
    expect(m.find('alerting-rule_namespace')).toBeNull()
    await act(async () => { answer(row) })
    await m.settle()
    expect(m.find('alerting-rule_namespace')).not.toBeNull()
    expect(m.find('cluster-alerting')).toBe(window)
  })

  it('offers the metrics stores for Mimir, and does not send a store it no longer shows', async () => {
    stores.list.mockResolvedValue({ items: [{ signal: 'metrics', name: 'mimir-a', is_default: true, auth: false }], maxPerSignal: 3 })
    alerting.put.mockResolvedValue(row)
    const m = await page()
    await open(m)
    expect(m.find('alerting-ruler_store')).toBeNull()
    await pick(m, 'am_target', 'Mimir Alertmanager')
    await pick(m, 'ruler_store', 'mimir-a')
    await pick(m, 'am_target', 'Not written')
    expect(m.find('alerting-ruler_store')).toBeNull()
    await type(m, 'alerting-rule_namespace', 'mon')
    await press(m, 'alerting-save')
    expect(alerting.put).toHaveBeenCalledWith('c1', { ...row, rule_namespace: 'mon' })
  })

  it('leads the Stores button to the cluster it names', async () => {
    const m = await page()
    const link = m.find('data-sources-stores-c2')
    expect(link?.attributes.href).toBe('/admin/clusters?stores=c2')
  })

  it('says beside a row drawn from an earlier read that the last one failed', async () => {
    const m = await page({ modules: ['console'] })
    alerting.get.mockRejectedValue(refused(500, 'gone away'))
    await act(async () => { await client!.refetchQueries({ queryKey: ['cluster-alerting', 'c1'] }) })
    await m.settle()
    expect(m.text()).toContain('gone away')
    expect(m.text()).toContain('Download as YAML')
  })
})

describe('the field a refused save names', () => {
  const sent = { ...row }
  it('is the empty one of the label pair', () => {
    const said = 'rule_label_key and rule_label_value: set both or neither'
    expect(fieldProblem(refused(400, said), { ...sent, rule_label_value: 'v' })?.field).toBe('rule_label_key')
    expect(fieldProblem(refused(400, said), { ...sent, rule_label_key: 'k' })?.field).toBe('rule_label_value')
  })

  it('is none for another answer', () => {
    expect(fieldProblem(refused(400, 'Invalid request body: x'), sent)).toBeNull()
    expect(fieldProblem(refused(500, 'ruler_store: x'), sent)).toBeNull()
  })

  it('is read from the body the form sends', () => {
    expect(alertingBody({ ...sent, rule_label_key: ' k ' }).rule_label_key).toBe('k')
  })
})
