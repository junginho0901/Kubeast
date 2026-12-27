import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), check: vi.fn(), export: vi.fn(), put: vi.fn(), remove: vi.fn() }))
vi.mock('@/services/api/alerting', () => ({ alertingApi: api }))
const store = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/services/api/client', async (original) => ({ ...(await original<object>()), client: { get: store.get, post: vi.fn() } }))
const past = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('../backtest', async (original) => ({ ...(await original<object>()), runExprBacktest: past.run }))
vi.mock('@/components/ui/SnackbarNotice', () => ({ SnackbarNotice: ({ message }: { message: string }) => createElement('p', null, message) }))

import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '../../locales/en.json'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import ConfirmProvider from '@/components/ui/AlertDialog'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import { PageContextProvider } from '@/components/PageContextProvider'
import type { ClusterFeatures } from '@/services/api/types'
import RuleDraftDialog from '../RuleDraftDialog'
import AlertRulesTab from './AlertRulesTab'
import { refusedText } from './ruleText'
import { formOf, keepTyped, refusal, whyObject, withoutRule } from './ruleForm'

// The Rules tab with alerting.mode b: the store's tab in the other modes, buttons only for who may write and objects
// Kubeast may write, "unknown" never read as none, and typed values kept over a 409 and a 504.

await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })

const row = { namespace: 'mon', name: 'a-rules', source: 'kubeast', editable: true, resourceVersion: '5', group: 'a-rules', alert: 'HighLoad', expr: 'up > 1', for: '5m', severity: 'warning', loaded: 'yes', state: 'inactive', health: 'ok', lastError: '' }
const list = (over: object = {}) => ({ writeTarget: 'direct', defaults: { namespace: 'mon', labelKey: 'release', labelValue: 'kps' }, rules: [row], shared: false, truncated: false, warnings: [], ...over })
const input = (expr: string, rv = '5', summary = '') => ({ namespace: 'mon', name: 'a-rules', labels: { release: 'kps' }, resourceVersion: rv, source: 'screen', ruleKeys: [], rules: [{ alert: 'HighLoad', expr, for: '5m', severity: 'warning', summary, description: '', runbook: '' }] })
const object = (expr: string, rv?: string, summary?: string) => ({ input: input(expr, rv, summary), origin: 'kubeast', editable: true, unsupported: '' })
const refused = (status: number, reason: string) => ({ response: { status, data: { detail: reason, reason } } })

let mounted: Mounted | null = null
let qcSeen: QueryClient | null = null
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  api.list.mockResolvedValue(list())
  api.get.mockResolvedValue(object('up > 1'))
  store.get.mockReset().mockResolvedValue({ data: { rules: [] } })
  api.check.mockResolvedValue({ ok: true, yaml: 'kind: PrometheusRule', warnings: [] })
  past.run.mockReset().mockResolvedValue({ kind: 'unavailable' })
})
afterEach(async () => { await mounted?.unmount(); mounted = null })

async function tab({ mode = 'b', permissions = ['resource.pod.read', 'resource.alertrule.write'], namespaces }: { mode?: 'a' | 'b' | 'c'; permissions?: string[]; namespaces?: string[] } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'one', health_status: 'healthy' }])
  qc.setQueryData(['me'], { permissions_matrix: { '*': permissions }, ...(namespaces ? { cluster_namespaces: { c1: namespaces } } : {}) })
  const features = { prometheus: { enabled: true }, ...(mode === 'a' ? {} : { alerting: { mode } }) } satisfies ClusterFeatures
  qcSeen = qc
  qc.setQueryData(['cluster-features', 'c1'], features)
  mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ['/alerts?cluster=c1'] },
    createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(ConfirmProvider, null, createElement(AlertRulesTab)))))))
  for (let i = 0; i < 3; i++) await mounted.settle()
  await act(async () => { await vi.dynamicImportSettled() })
  await mounted.settle()
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const type = async (m: Mounted, id: string, value: string) => { await m.change(m.find(id), value); await m.settle() }

describe('Rules tab with alerting.mode b', () => {
  it('is the store’s tab in modes a and c, which never asks the rule objects', async () => {
    for (const mode of ['a', 'c'] as const) {
      const m = await tab({ mode })
      expect(m.find('alert-rules')).not.toBeNull()
      expect(m.find('alerting-rules')).toBeNull()
      await m.unmount()
      mounted = null
    }
    expect(api.list).not.toHaveBeenCalled()
  })

  it('draws no write button for who may not write, and reads nothing for a namespace grant', async () => {
    let m = await tab({ permissions: ['resource.pod.read'] })
    expect(m.find('alerting-rules-row')).not.toBeNull()
    for (const id of ['alerting-rules-new', 'alerting-rules-edit', 'alerting-rules-delete']) expect(m.find(id)).toBeNull()
    expect(m.find('alerting-rules-nowrite')).not.toBeNull()
    await m.unmount()
    api.list.mockClear()
    m = await tab({ namespaces: ['mon'] })
    expect(m.find('alerting-rules-limited')).not.toBeNull()
    expect(m.find('alerting-rules-new')).toBeNull()
    expect(api.list).not.toHaveBeenCalled()
  })

  it('says why a row cannot be edited', async () => {
    api.list.mockResolvedValue(list({ rules: [
      { ...row, editable: false, source: 'gitops' },
      { ...row, editable: false, unsupported: 'spec.groups[0].interval' },
      { ...row, editable: false, source: 'chart' },
    ] }))
    const m = await tab()
    expect(m.find('alerting-rules-edit')).toBeNull()
    expect(m.text()).toContain('Argo CD or Flux')
    expect(m.text()).toContain('spec.groups[0].interval')
    expect(m.text()).toContain('Helm chart')
  })

  it('does not read an unknown state as no rules', async () => {
    api.list.mockResolvedValue(list({ rules: [], warnings: ['state_unknown'] }))
    const m = await tab()
    expect(m.text()).toContain('could not be read')
    expect(m.text()).not.toContain('has no alerting rule')
    await m.unmount()
    api.list.mockResolvedValue(list({ rules: [{ ...row, loaded: 'unknown', state: '' }], warnings: ['state_unknown'] }))
    expect((await tab()).text()).toContain('State unknown')
  })

  it('keeps what was typed over a 409, and saves over the version read again', async () => {
    api.put.mockRejectedValueOnce(refused(409, 'conflict')).mockResolvedValue({ loaded: 'yes' })
    const m = await tab()
    await press(m, 'alerting-rules-edit')
    await type(m, 'rule-edit-expr-0', 'up > 9')
    await press(m, 'rule-edit-save')
    expect(m.props(m.find('rule-edit-save')).disabled).toBe(true)
    api.get.mockResolvedValue(object('up > 3', '6', 'theirs'))
    await press(m, 'rule-edit-keep')
    expect(m.props(m.find('rule-edit-expr-0')).value).toBe('up > 9')
    expect(m.props(m.find('rule-edit-summary-0')).value).toBe('theirs')
    expect(m.find('rule-edit-clashed')).not.toBeNull()
    await press(m, 'rule-edit-save')
    expect(api.put.mock.calls[1][0]).toMatchObject({ resourceVersion: '6', rules: [{ expr: 'up > 9', summary: 'theirs' }] })
  })

  it('says a 504 may have saved, and takes no second save before a read', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await tab()
    await press(m, 'alerting-rules-edit')
    await type(m, 'rule-edit-expr-0', 'up > 9')
    await press(m, 'rule-edit-save')
    expect(m.text()).toContain('not known whether it was saved')
    expect(m.props(m.find('rule-edit-save')).disabled).toBe(true)
    api.get.mockResolvedValue(object('up > 9', '6'))
    await press(m, 'rule-edit-keep')
    expect(m.find('rule-edit-clashed')).toBeNull()
    expect(m.props(m.find('rule-edit-save')).disabled).toBe(false)
  })

  it('does not save over an object Argo CD took, or one changed, since the window opened', async () => {
    let m = await tab()
    await press(m, 'alerting-rules-edit')
    await type(m, 'rule-edit-expr-0', 'up > 9')
    api.get.mockResolvedValue({ ...object('up > 1'), origin: 'gitops', editable: false })
    await press(m, 'rule-edit-save')
    expect(api.put).not.toHaveBeenCalled()
    expect(m.text()).toContain('Argo CD or Flux')
    expect(m.props(m.find('rule-edit-save')).disabled).toBe(true)
    await m.unmount()
    api.get.mockResolvedValue(object('up > 1'))
    m = await tab()
    await press(m, 'alerting-rules-edit')
    api.get.mockResolvedValue(object('up > 3', '6'))
    await press(m, 'rule-edit-save')
    expect(api.put).not.toHaveBeenCalled()
    expect(m.find('rule-edit-keep')).not.toBeNull()
  })

  it('does not delete an object Argo CD took, or one changed, since the list was read', async () => {
    const m = await tab()
    for (const [now, says] of [[{ ...object('up > 1'), origin: 'gitops', editable: false }, 'Argo CD or Flux'], [object('up > 3', '6'), 'changed since the list was read']] as const) {
      api.get.mockResolvedValue(now)
      await press(m, 'alerting-rules-delete')
      await press(m, 'confirm-dialog-ok')
      await m.settle()
      expect(m.text()).toContain(says)
    }
    expect(api.remove).not.toHaveBeenCalled()
    api.get.mockResolvedValue(object('up > 1'))
    await press(m, 'alerting-rules-delete')
    await press(m, 'confirm-dialog-ok')
    expect(api.remove).toHaveBeenCalledWith('mon', 'a-rules', '5', 'c1')
  })

  it('tells that a removed label stays on the object', async () => {
    api.put.mockResolvedValue({ loaded: 'yes' })
    const m = await tab()
    await press(m, 'alerting-rules-edit')
    await type(m, 'rule-edit-labels', '')
    await press(m, 'rule-edit-save')
    expect(m.find('alerting-rules-status')).not.toBeNull()
    expect(m.text()).toContain('still on the object: release')
  })

  it('offers the yaml and no Save where the cluster takes no direct write', async () => {
    api.list.mockResolvedValue(list({ writeTarget: 'export', rules: [{ ...row, editable: false }] }))
    api.check.mockResolvedValue({ ok: true, yaml: 'kind: PrometheusRule', warnings: [{ code: 'selector_mismatch', detail: 'x' }] })
    const m = await tab()
    await press(m, 'alerting-rules-new')
    expect(m.find('rule-edit-save')).toBeNull()
    expect(m.find('rule-edit-download')).not.toBeNull()
    await press(m, 'rule-edit-check')
    expect(m.find('rule-check-yaml')).not.toBeNull()
    expect(api.check.mock.calls[0][0]).toMatchObject({ namespace: 'mon', labels: { release: 'kps' } })
  })
})

describe('what the screens read, and when', () => {
  it('reads no rules while the features are still a placeholder', async () => {
    store.get.mockImplementation((url: string) => (url.includes('features') ? new Promise(() => {}) : Promise.resolve({ data: { rules: [] } })))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'one', health_status: 'healthy' }])
    qc.setQueryData(['me'], { permissions_matrix: { '*': ['resource.pod.read'] } })
    mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ['/alerts?cluster=c1'] },
      createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(ConfirmProvider, null, createElement(AlertRulesTab)))))))
    for (let i = 0; i < 3; i++) await mounted.settle()
    expect(store.get.mock.calls.map((c) => c[0]).filter((u) => String(u).includes('prometheus'))).toEqual([])
  })

  it('does not read the list again when the network returns, and one past try at a time', async () => {
    past.run.mockReturnValue(new Promise(() => {}))
    const m = await tab()
    const list = qcSeen!.getQueryCache().find({ queryKey: ['dashboards', 'alerting-rules', 'c1'] })!
    expect(list.observers[0].options.refetchOnReconnect).toBe(false)
    await press(m, 'alerting-rules-edit')
    await press(m, 'rule-edit-past-0')
    expect(m.props(m.find('rule-edit-past-0')).disabled).toBe(true)
  })

  it('words a refused field without the server’s sentence behind it', () => {
    const said = refusedText(i18next.t, refusal(refused(409, 'unsupported_fields')))
    expect(said).not.toContain('unsupported_fields')
  })
})

describe('a panel’s rule draft', () => {
  const shut = vi.fn()
  async function draft(save: boolean, defaults = { namespace: '', labelKey: '', labelValue: '' }, writeTarget = 'direct') {
    shut.mockReset()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'one', health_status: 'healthy' }])
    qc.setQueryData(['me'], { permissions_matrix: { '*': ['resource.alertrule.write'] } })
    qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: true }, alerting: { mode: 'b', clusters: { c1: { writeTarget, amTarget: 'none', prAvailable: false, ruleDefaults: defaults } } } } satisfies ClusterFeatures)
    qcSeen = qc
    mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ['/dashboards?cluster=c1'] },
      createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(ConfirmProvider, null, createElement(RuleDraftDialog, { seed: { expr: 'up', title: 'Load', threshold: { op: '>', value: 1 } } as never, cluster: 'c1', onClose: shut, save })))))))
    await mounted.settle()
    await act(async () => { await vi.dynamicImportSettled() })
    await mounted.settle()
    return mounted
  }

  it('has no save part without `save`, and with it writes a new object with why as its description', async () => {
    let m = await draft(false)
    expect(m.find('rule-save')).toBeNull()
    await m.unmount()
    api.put.mockResolvedValue({ loaded: 'pending' })
    m = await draft(true)
    const stale = vi.spyOn(qcSeen!, 'invalidateQueries')
    await type(m, 'rule-save-why', 'pages the on-call')
    await press(m, 'rule-save-save')
    expect(api.put.mock.calls[0][0]).toMatchObject({ name: 'kubeast-alert-load', resourceVersion: '', source: 'panel', rules: [{ alert: 'KubeastLoad', expr: '(up) > 1', for: '5m', description: 'pages the on-call' }] })
    expect(m.props(m.find('rule-save-save')).disabled).toBe(true)
    expect(api.put.mock.calls[0][1]).toBe('c1')
    expect(stale).toHaveBeenCalledWith({ queryKey: ['dashboards', 'alerting-rules', 'c1'] })
  })

  it('fills the saved defaults, and holds a save Prometheus would not read until asked again', async () => {
    api.put.mockResolvedValue({ loaded: 'pending' })
    api.check.mockResolvedValue({ ok: true, yaml: 'y', warnings: [{ code: 'selector_mismatch' }] })
    const m = await draft(true, { namespace: 'obs', labelKey: 'release', labelValue: 'kps' })
    await press(m, 'rule-save-save')
    expect(api.put).not.toHaveBeenCalled()
    expect(m.find('rule-save-held')).not.toBeNull()
    await press(m, 'rule-save-save')
    expect(api.put.mock.calls[0][0]).toMatchObject({ namespace: 'obs', labels: { release: 'kps' } })
  })

  it('asks the sent name after a write with no answer, and writes no second object', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    api.get.mockRejectedValue(refused(404, 'not_found'))
    const m = await draft(true)
    await type(m, 'rule-save-name', 'Alpha')
    await press(m, 'rule-save-save')
    expect(m.props(m.find('rule-save-name')).readOnly).toBe(true)
    await type(m, 'rule-save-name', 'Beta')
    await press(m, 'rule-save-read')
    expect(api.get).toHaveBeenLastCalledWith('monitoring', 'kubeast-alert-alpha', 'c1')
    expect(m.text()).toContain('may still arrive')
    await press(m, 'rule-save-save')
    expect(api.put.mock.calls[1][0].name).toBe('kubeast-alert-alpha')
  })

  it('calls a late "it exists" the write arriving, and frees Save where the object was not there', async () => {
    api.put.mockRejectedValueOnce(refused(504, 'unanswered')).mockRejectedValue(refused(409, 'exists'))
    api.get.mockRejectedValue(refused(404, 'not_found'))
    const m = await draft(true)
    await press(m, 'rule-save-save')
    await press(m, 'rule-save-read')
    expect(m.props(m.find('rule-save-save')).disabled).toBe(false)
    await press(m, 'rule-save-save')
    expect(m.find('rule-save-said')).not.toBeNull()
    expect(m.text()).toContain('is there now')
    expect(m.props(m.find('rule-save-save')).disabled).toBe(true)
  })

  it('frees Save after a second unanswered write turns out not to be there', async () => {
    api.put.mockResolvedValueOnce({ loaded: 'yes' }).mockRejectedValue(refused(504, 'unanswered'))
    api.get.mockRejectedValue(refused(404, 'not_found'))
    const m = await draft(true)
    await press(m, 'rule-save-save')
    await type(m, 'rule-save-why', 'again')
    await press(m, 'rule-save-save')
    await press(m, 'rule-save-read')
    expect(m.props(m.find('rule-save-save')).disabled).toBe(false)
  })

  it('shows what the failed check said, and asks before dropping a second unanswered write', async () => {
    api.put.mockResolvedValueOnce({ loaded: 'yes' }).mockRejectedValue(refused(504, 'unanswered'))
    const m = await draft(true)
    await press(m, 'rule-save-save')
    api.check.mockRejectedValue({ response: { status: 502, data: { detail: 'failed calling webhook x' } } })
    await type(m, 'rule-save-why', 'again')
    await press(m, 'rule-save-save')
    expect(m.find('rule-save-unchecked')?.textContent).toContain('failed calling webhook x')
    await press(m, 'rule-close')
    expect(shut).not.toHaveBeenCalled()
  })

  it('frees Close where the right to write went while a write was on its way', async () => {
    let done: (v: object) => void = () => {}
    api.put.mockImplementation(() => new Promise((resolve) => { done = resolve }))
    const m = await draft(true)
    await press(m, 'rule-save-save')
    await act(async () => { qcSeen!.setQueryData(['me'], { permissions_matrix: { '*': [] } }) })
    await m.settle()
    await act(async () => { done({ loaded: 'yes' }) })
    await m.settle()
    expect(m.props(m.find('rule-close')).disabled).toBeFalsy()
  })

  it('closes without asking where nothing here can be saved', async () => {
    const m = await draft(true, undefined, 'export')
    await type(m, 'rule-save-why', 'x')
    await press(m, 'rule-close')
    expect(shut).toHaveBeenCalledTimes(1)
  })

  it('does not close while a write is on its way, and asks before dropping typed words', async () => {
    const m = await draft(true)
    await type(m, 'rule-save-why', 'x')
    await press(m, 'rule-close')
    expect(shut).not.toHaveBeenCalled()
    await press(m, 'confirm-dialog-ok')
    expect(shut).toHaveBeenCalledTimes(1)
    api.put.mockReturnValue(new Promise(() => {}))
    await press(m, 'rule-save-save')
    expect(m.props(m.find('rule-close')).disabled).toBe(true)
  })
})

describe('the edit window', () => {
  const fresh = async () => {
    const m = await tab()
    await press(m, 'alerting-rules-new')
    await type(m, 'rule-edit-name', 'alpha')
    await type(m, 'rule-edit-alert-0', 'A')
    await type(m, 'rule-edit-expr-0', 'up > 1')
    return m
  }

  it('keeps a new object’s address after a write with no answer', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    api.get.mockRejectedValue(refused(404, 'not_found'))
    const m = await fresh()
    await press(m, 'rule-edit-save')
    await type(m, 'rule-edit-name', 'beta')
    await press(m, 'rule-edit-keep')
    expect(api.get).toHaveBeenLastCalledWith('mon', 'alpha', 'c1')
    expect(m.text()).toContain('may still arrive')
    await type(m, 'rule-edit-name', 'beta')
    await press(m, 'rule-edit-save')
    expect(api.put.mock.calls[1][0].name).toBe('alpha')
  })

  it('holds a save Prometheus would not read until Save is pressed again', async () => {
    api.put.mockResolvedValue({ loaded: 'pending' })
    api.check.mockResolvedValue({ ok: true, yaml: 'y', warnings: [{ code: 'namespace_not_watched' }] })
    const m = await fresh()
    await press(m, 'rule-edit-save')
    expect(api.put).not.toHaveBeenCalled()
    expect(m.find('rule-edit-held')).not.toBeNull()
    await press(m, 'rule-edit-save')
    expect(api.put).toHaveBeenCalledTimes(1)
  })

  it('asks before dropping typed values, and stays while a write is on its way', async () => {
    const m = await fresh()
    await press(m, 'rule-edit-close')
    expect(m.find('rule-edit-name')).not.toBeNull()
    await press(m, 'confirm-dialog-ok')
    expect(m.find('rule-edit-name')).toBeNull()
    api.put.mockReturnValue(new Promise(() => {}))
    await press(m, 'alerting-rules-new')
    await type(m, 'rule-edit-name', 'alpha')
    await press(m, 'rule-edit-save')
    expect(m.props(m.find('rule-edit-close')).disabled).toBe(true)
  })

  it('reads a late "it exists" after a write with no answer, and saves over that object', async () => {
    api.put.mockRejectedValueOnce(refused(504, 'unanswered')).mockRejectedValueOnce(refused(409, 'exists')).mockResolvedValue({ loaded: 'yes' })
    api.get.mockRejectedValue(refused(404, 'not_found'))
    const m = await fresh()
    await press(m, 'rule-edit-save')
    await press(m, 'rule-edit-keep')
    expect(m.find('rule-edit-pinned')).not.toBeNull()
    await type(m, 'rule-edit-expr-0', 'up > 2')
    await press(m, 'rule-edit-save')
    expect(m.find('rule-edit-keep')).not.toBeNull()
    api.get.mockResolvedValue(object('up > 1', '7'))
    await press(m, 'rule-edit-keep')
    await press(m, 'rule-edit-save')
    expect(api.put.mock.calls[2][0]).toMatchObject({ resourceVersion: '7', rules: [{ expr: 'up > 2' }] })
  })

  it('does not call an unanswered write unsaved when closing, and reads the list again', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await fresh()
    await press(m, 'rule-edit-close')
    expect(m.text()).toContain('will be lost')
    expect(m.text()).not.toContain('is not saved')
    await press(m, 'confirm-dialog-ok')
    const again = await (async () => { await press(m, 'alerting-rules-new'); await type(m, 'rule-edit-name', 'alpha'); await press(m, 'rule-edit-save'); return api.list.mock.calls.length })()
    await press(m, 'rule-edit-close')
    expect(m.text()).toContain('see whether it was saved')
    await press(m, 'confirm-dialog-ok')
    expect(api.list.mock.calls.length).toBe(again + 1)
  })

  it('keeps the held words in the footer, beside Save', async () => {
    api.check.mockResolvedValue({ ok: true, yaml: 'y', warnings: [{ code: 'selector_mismatch' }] })
    const m = await fresh()
    await press(m, 'rule-edit-save')
    expect(m.props(m.find('rule-edit-held')).role).toBe('alert')
  })

  it('says a save was not sent where the read before it failed', async () => {
    const m = await tab()
    await press(m, 'alerting-rules-edit')
    api.get.mockRejectedValue({ message: 'timeout' })
    await press(m, 'rule-edit-save')
    expect(m.text()).toContain('it was not saved: timeout')
    expect(api.put).not.toHaveBeenCalled()
  })

  it('says beside Save that a write is in doubt, and after a read that the values are there', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    api.get.mockRejectedValue(refused(404, 'not_found'))
    const m = await fresh()
    await press(m, 'rule-edit-save')
    expect(m.find('rule-edit-refused')?.textContent).toContain('not known whether it was saved')
    api.get.mockResolvedValue(object('up > 1', '6'))
    await press(m, 'rule-edit-keep')
    expect(m.find('rule-edit-note')?.textContent).not.toContain('are saved')
  })

  it('says the values are saved only where the object read again holds them', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await tab()
    await press(m, 'alerting-rules-edit')
    await type(m, 'rule-edit-expr-0', 'up > 9')
    await press(m, 'rule-edit-save')
    api.get.mockResolvedValue(object('up > 9', '6'))
    await press(m, 'rule-edit-keep')
    expect(m.find('rule-edit-note')?.textContent).toContain('are saved')
    await type(m, 'rule-edit-expr-0', 'up > 10')
    await press(m, 'rule-edit-save')
    api.get.mockResolvedValue(object('up > 9', '6'))
    await press(m, 'rule-edit-keep')
    expect(m.find('rule-edit-note')?.textContent).toContain('Look at the values')
  })

  it('shows what the failed check said with a save that got no answer', async () => {
    api.check.mockRejectedValue({ response: { status: 502, data: { detail: 'failed calling webhook x' } } })
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await fresh()
    await press(m, 'rule-edit-save')
    expect(m.find('rule-edit-refused')?.textContent).toContain('failed calling webhook x')
    expect(m.find('rule-edit-stale')?.textContent).toContain('failed calling webhook x')
  })

  it('leaves no held words once the object is found changed', async () => {
    api.check.mockResolvedValue({ ok: true, yaml: 'y', warnings: [{ code: 'selector_mismatch' }] })
    const m = await tab()
    await press(m, 'alerting-rules-edit')
    await type(m, 'rule-edit-expr-0', 'up > 9')
    await press(m, 'rule-edit-save')
    expect(m.find('rule-edit-held')).not.toBeNull()
    api.get.mockResolvedValue(object('up > 3', '6'))
    await press(m, 'rule-edit-save')
    expect(m.find('rule-edit-held')).toBeNull()
    expect(m.find('rule-edit-refused')).not.toBeNull()
  })

  it('reads "it exists" of an object that was deleted and made again as a change to read', async () => {
    api.put.mockRejectedValueOnce(refused(409, 'exists'))
    const m = await tab()
    await press(m, 'alerting-rules-edit')
    await type(m, 'rule-edit-expr-0', 'up > 9')
    api.get.mockRejectedValue(refused(404, 'not_found'))
    await press(m, 'rule-edit-save')
    await press(m, 'rule-edit-keep')
    await press(m, 'rule-edit-save')
    expect(m.find('rule-edit-keep')).not.toBeNull()
  })

  it('marks a past try old when "for" changes', async () => {
    const m = await fresh()
    await press(m, 'rule-edit-past-0')
    expect(m.find('rule-edit-past-result')).not.toBeNull()
    await type(m, 'rule-edit-for-0', '10m')
    expect(m.find('rule-edit-past-result')).toBeNull()
  })

  it('says the list was cut when it asks about a delete', async () => {
    api.list.mockResolvedValue(list({ truncated: true }))
    const m = await tab()
    expect(m.props(m.find('alerting-rules-delete'))['aria-label']).toBe('Delete mon/a-rules')
    await press(m, 'alerting-rules-delete')
    expect(m.text()).toContain('at least 1')
  })
})

describe('the form over a newer object', () => {
  const at = (expr: string, summary = '') => formOf(input(expr, '1', summary) as never)
  it('takes theirs where nothing was typed, and names what both changed', () => {
    const merged = keepTyped(at('a'), at('b'), at('c', 's'))
    expect(merged.form.rules[0]).toMatchObject({ expr: 'b', summary: 's' })
    expect(merged.clashed).toEqual(['rules.0.expr'])
  })
  it('reads a bare 502 as unknown, and the server’s own as refused', () => {
    expect(refusal({ response: { status: 502, data: '<html>' } }).kind).toBe('unknown')
    expect(refusal({ response: { status: 503, data: {} } }).kind).toBe('unknown')
    expect(refusal({ response: { status: 502, data: { detail: 'x', reason: 'cluster_error' } } }).kind).toBe('other')
  })
  it('does not call the server’s way of writing a value someone else’s change', () => {
    const mine = at('a')
    mine.rules[0].for = '60s'
    mine.labels = 'b=1\na=2'
    const theirs = at('a')
    theirs.rules[0].for = '1m'
    theirs.labels = 'a=2\nb=1'
    expect(keepTyped({ ...at(''), rules: [], labels: '' }, mine, theirs).clashed).toEqual([])
  })
  it('keeps the other marks on their rules when one is taken out, and words a label count', () => {
    expect(withoutRule(['labels', 'rules.0.expr', 'rules.1.expr', 'rules.2.for'], 1)).toEqual(['labels', 'rules.0.expr', 'rules.1.for'])
    expect(whyObject({ origin: 'kubeast', unsupported: 'metadata.labels' })).toBe('labels')
  })
  it('reads a 409 with no reason as blocked, and no answer as unknown', () => {
    expect(refusal({ response: { status: 409, data: { detail: 'managed by Argo CD' } } }).kind).toBe('blocked')
    expect(refusal({ message: 'timeout' }).kind).toBe('unknown')
  })
})
