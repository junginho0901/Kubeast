import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), put: vi.fn(), remove: vi.fn() }))
vi.mock('@/services/api/alerting', () => ({ alertingReceiverApi: api }))
const told = vi.hoisted(() => ({ layers: [] as { source?: string }[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: { source?: string } | null) => { if (input) told.layers.push(input) } }))
vi.mock('@/components/ui/SnackbarNotice', () => ({ SnackbarNotice: ({ message }: { message: string }) => createElement('p', null, message) }))

import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import ConfirmProvider from '@/components/ui/AlertDialog'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import { forgetPerson, holdPerson } from '@/services/personStorage'
import ReceiversTab from './ReceiversTab'
import { emptyReceiver, formOfRow, inputOfForm, keepTyped, storedOf, storedValue } from './receiverForm'

// The Receivers & routes tab: buttons only for who may write and objects Kubeast may write, a stored value said to be
// stored and never shown, the value asked again where the destination changes, and the list read again before a write.

await i18next.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })

const row = {
  namespace: 'mon', name: 'team', source: 'kubeast', editable: true, scope: 'namespace', resourceVersion: '5', labels: { release: 'kps' },
  receivers: [
    { name: 'chat', kinds: ['slack'], secrets: ['kubeast-am-team'], type: 'slack', channel: '#ops', sendResolved: false },
    { name: 'mail', kinds: ['email'], secrets: ['kubeast-am-team'], type: 'email', to: 'a@x.io', from: 'am@x.io', smarthost: 'smtp.x.io:587', username: 'am', sendResolved: false },
  ],
  route: { receiver: 'chat', groupBy: ['alertname'] },
} as const
const list = (over: object = {}) => ({ amTarget: 'alertmanagerconfig', strategy: 'OnNamespace', receivers: [row], defaults: { namespace: 'mon', labels: { release: 'kps' } }, truncated: false, warnings: [], ...over })
const refused = (status: number, reason: string) => ({ response: { status, data: { detail: reason, reason } } })

let mounted: Mounted | null = null
// the tab's sessionStorage, new for each test
const kept = new Map<string, string>()
beforeEach(() => {
  kept.clear()
  Object.assign(window, { sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } })
  holdPerson('a')
  for (const f of Object.values(api)) f.mockReset()
  api.list.mockResolvedValue(list())
  told.layers.length = 0
})
afterEach(async () => { await mounted?.unmount(); mounted = null })

async function tab(permissions = ['resource.alertengine.read', 'resource.alertreceiver.write'], cluster = 'c1', qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'one', health_status: 'healthy' }, { id: 'c2', display_name: 'two', health_status: 'healthy' }])
  qc.setQueryData(['me'], { permissions_matrix: { '*': permissions } })
  mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [`/alerts?cluster=${cluster}`] },
    createElement(ClusterProvider, null, createElement(ConfirmProvider, null, createElement(ReceiversTab))))))
  for (let i = 0; i < 3; i++) await mounted.settle()
  await act(async () => { await vi.dynamicImportSettled() })
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const type = async (m: Mounted, id: string, value: string) => { await m.change(m.find(id), value); await m.settle() }

describe('the Receivers & routes tab', () => {
  it('draws no write button for who may not write, or where the target is another', async () => {
    let m = await tab(['resource.alertengine.read'])
    expect(m.find('alert-receivers-row')).not.toBeNull()
    for (const id of ['alert-receivers-new', 'alert-receivers-edit', 'alert-receivers-delete']) expect(m.find(id)).toBeNull()
    expect(m.find('alert-receivers-nowrite')).not.toBeNull()
    await m.unmount()
    api.list.mockResolvedValue(list({ amTarget: 'mimir', receivers: [{ ...row, editable: false }] }))
    m = await tab()
    expect(m.find('alert-receivers-new')).toBeNull()
    expect(m.find('alert-receivers-target')).not.toBeNull()
  })

  it('has no New button where the cluster has no AlertmanagerConfig kind, and says so', async () => {
    api.list.mockResolvedValue(list({ receivers: [], warnings: ['no_alertmanagerconfig_crd'] }))
    const m = await tab()
    expect(m.find('alert-receivers-warning-no_alertmanagerconfig_crd')).not.toBeNull()
    expect(m.find('alert-receivers-new')).toBeNull()
  })

  it('keeps the New button where the list could not be read, and the save says why', async () => {
    api.list.mockRejectedValue(refused(502, 'the cluster did not answer'))
    api.put.mockRejectedValue(refused(403, 'forbidden'))
    const m = await tab()
    await press(m, 'alert-receivers-new')
    await type(m, 'receiver-edit-namespace', 'mon')
    await type(m, 'receiver-edit-object', 'new')
    await press(m, 'receiver-edit-save')
    expect(api.put).toHaveBeenCalledTimes(1)
    expect(m.find('receiver-edit-refused')).not.toBeNull()
  })

  it('says a value is stored and never draws one, and why a row cannot be edited', async () => {
    api.list.mockResolvedValue(list({ receivers: [row, { ...row, name: 'byhand', editable: false, source: 'other', resourceVersion: undefined }], warnings: ['strategy_unknown'] }))
    const m = await tab()
    expect(m.text()).toContain('value stored')
    expect(m.text()).toContain('Not made by Kubeast')
    expect(m.find('alert-receivers-warning-strategy_unknown')).not.toBeNull()
    await press(m, 'alert-receivers-edit')
    expect(m.props(m.find('receiver-edit-secret-0')).value).toBe('')
    expect(m.props(m.find('receiver-edit-secret-0')).type).toBe('password')
    expect(m.find('receiver-edit-stored-0')).not.toBeNull()
  })

  it('keeps a stored value by leaving it empty, and asks for it again where the destination changes', async () => {
    api.put.mockResolvedValue({ warnings: ['selector_mismatch', 'namespace_not_watched'] })
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await type(m, 'receiver-edit-channel-0', '#new')
    await type(m, 'receiver-edit-smarthost-1', 'smtp.other.io:25')
    expect(m.find('receiver-edit-stored-0')).not.toBeNull()
    expect(m.find('receiver-edit-stored-1')).toBeNull()
    expect(m.find('receiver-edit-moved-1')).not.toBeNull()
    await type(m, 'receiver-edit-secret-1', 'pw2')
    await press(m, 'receiver-edit-save')
    expect(api.put.mock.calls[0].slice(0, 2)).toEqual(['mon', 'team'])
    const body = api.put.mock.calls[0][2]
    expect(body).not.toHaveProperty('name')
    expect(body).toMatchObject({ resourceVersion: '5', labels: { release: 'kps' }, route: { receiver: 'chat', groupBy: ['alertname'] } })
    expect(body.receivers[0]).toEqual({ name: 'chat', type: 'slack', sendResolved: false, channel: '#new', keepSecret: true })
    expect(body.receivers[1]).toMatchObject({ smarthost: 'smtp.other.io:25', secretValue: 'pw2' })
    expect(body.receivers[1]).not.toHaveProperty('keepSecret')
    const status = m.find('alert-receivers-status')
    expect(status?.textContent).toContain('may not be read')
    expect(status?.textContent).toContain('watches this namespace')
  })

  it('has a sentence for every warning the server gives and for the cluster refusing', async () => {
    api.put.mockRejectedValueOnce(refused(403, 'forbidden')).mockResolvedValue({ warnings: ['namespace_matcher_replaced'] })
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await press(m, 'receiver-edit-save')
    expect(m.find('receiver-edit-refused')?.textContent).toContain('alertReceiverEditor')
    await press(m, 'receiver-edit-save')
    expect(m.find('alert-receivers-status')?.textContent).toContain('replaces the namespace matcher')
  })

  it('names no ClusterRole where Kubeast itself refuses the list', async () => {
    api.list.mockRejectedValue(Object.assign(new Error('403'), { response: { status: 403, data: { detail: 'forbidden: requires resource.pod.read' } } }))
    const m = await tab()
    expect(m.find('alert-receivers-failed')).not.toBeNull()
    expect(m.find('alert-receivers-role')).toBeNull()
  })

  it('does not call a new object gone after a conflict', async () => {
    api.put.mockRejectedValueOnce(refused(409, 'conflict'))
    const m = await tab()
    await press(m, 'alert-receivers-new')
    await type(m, 'receiver-edit-object', 'fresh')
    await type(m, 'receiver-edit-name-0', 'chat')
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/a')
    await press(m, 'receiver-edit-save')
    await press(m, 'receiver-edit-keep')
    expect(m.find('receiver-edit-note')?.textContent).toContain('There is no object of this name. Check')
  })

  it('locks Delete again while it is being sent', async () => {
    let done: (v: object) => void = () => {}
    api.remove.mockResolvedValueOnce({ warnings: ['secret_left'] }).mockImplementationOnce(() => new Promise((resolve) => { done = resolve }))
    const m = await tab()
    await press(m, 'alert-receivers-delete')
    await press(m, 'confirm-dialog-ok')
    await press(m, 'alert-receivers-again')
    await press(m, 'confirm-dialog-ok')
    expect(m.props(m.find('alert-receivers-again')).disabled).toBe(true)
    await act(async () => { done({}) })
    await m.settle()
    expect(m.find('alert-receivers-again')).toBeNull()
  })

  it('keeps nothing of a delete whose answer comes after another person signed in', async () => {
    let done: (v: object) => void = () => {}
    api.remove.mockImplementationOnce(() => new Promise((resolve) => { done = resolve }))
    const m = await tab()
    await press(m, 'alert-receivers-delete')
    await press(m, 'confirm-dialog-ok')
    forgetPerson(true)
    holdPerson('b')
    await act(async () => { done({ warnings: ['secret_left'] }) })
    await m.settle()
    expect(kept.get('kubeast.alerts.receivers.left') ?? '[]').not.toContain('team')
  })

  // the sign-in of another person while the read before a write is on its way: the write would go with their session
  describe('sends nothing when another person signed in while it read the list', () => {
    const marks = new Map<string, string>()
    let before: Storage
    beforeEach(() => {
      marks.clear()
      before = window.localStorage
      Object.assign(window, { localStorage: { getItem: (k: string) => marks.get(k) ?? null, setItem: (k: string, v: string) => void marks.set(k, v), removeItem: (k: string) => void marks.delete(k), key: () => null, length: 0 } })
      holdPerson('a')
    })
    afterEach(() => { Object.assign(window, { localStorage: before }) })
    const arrivals: [string, () => void][] = [
      ['in this tab', () => { forgetPerson(true); holdPerson('b') }],
      // another tab signed in; this one has not read the person again
      ['in another tab', () => { marks.set('kubeast:person', 'b') }],
    ]
    // the next list read is answered only once the other person is there
    const held = () => {
      let answer: (v: object) => void = () => {}
      api.list.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      return async (arrive: () => void) => {
        arrive()
        await act(async () => { answer(list()) })
        await mounted!.settle()
      }
    }

    it.each(arrivals)('a save, %s', async (_, arrive) => {
      const m = await tab()
      await press(m, 'alert-receivers-edit')
      const then = held()
      await press(m, 'receiver-edit-save')
      await then(arrive)
      expect(api.put).not.toHaveBeenCalled()
      expect(m.find('receiver-edit-failed')?.textContent).toContain('nothing was sent')
    })

    it('a save pressed again after it, in another tab', async () => {
      const m = await tab()
      await press(m, 'alert-receivers-edit')
      const then = held()
      await press(m, 'receiver-edit-save')
      await then(arrivals[1][1])
      await press(m, 'receiver-edit-save')
      expect(api.put).not.toHaveBeenCalled()
    })

    it('but sends when the same person signed in again in another tab meanwhile', async () => {
      const m = await tab()
      // that tab signed out (no mark), then in
      marks.delete('kubeast:person')
      await press(m, 'alert-receivers-delete')
      marks.set('kubeast:person', 'a')
      await press(m, 'confirm-dialog-ok')
      expect(api.remove).toHaveBeenCalledTimes(1)
    })

    it.each(arrivals)('a delete, %s', async (_, arrive) => {
      const m = await tab()
      await press(m, 'alert-receivers-delete')
      const then = held()
      await press(m, 'confirm-dialog-ok')
      await then(arrive)
      expect(api.remove).not.toHaveBeenCalled()
    })

    it.each(arrivals)('a delete confirmed afterwards, %s', async (_, arrive) => {
      const m = await tab()
      await press(m, 'alert-receivers-delete')
      arrive()
      await press(m, 'confirm-dialog-ok')
      expect(api.remove).not.toHaveBeenCalled()
    })

    it.each(arrivals)('a Delete again confirmed afterwards, %s', async (_, arrive) => {
      api.remove.mockResolvedValueOnce({ warnings: ['secret_left'] })
      const m = await tab()
      await press(m, 'alert-receivers-delete')
      await press(m, 'confirm-dialog-ok')
      await press(m, 'alert-receivers-again')
      arrive()
      await press(m, 'confirm-dialog-ok')
      expect(api.remove).toHaveBeenCalledTimes(1)
    })
  })

  it('names the role where the list itself is refused', async () => {
    api.list.mockRejectedValue(Object.assign(new Error('403'), { response: { status: 403, data: { detail: 'forbidden: you may not list AlertmanagerConfigs in this cluster' } } }))
    const m = await tab()
    expect(m.find('alert-receivers-role')?.textContent).toContain('kubeast:alert-receiver-editor')
  })

  it('sends a delete again where the Secret was left, though the object is gone from the list', async () => {
    api.remove.mockResolvedValueOnce({ warnings: ['secret_left'] }).mockResolvedValueOnce({ warnings: [] }).mockRejectedValueOnce(refused(504, 'unanswered')).mockRejectedValueOnce(refused(404, 'not_found'))
    const m = await tab()
    const remove = async () => { await press(m, 'alert-receivers-delete'); await press(m, 'confirm-dialog-ok') }
    api.list.mockResolvedValueOnce(list()).mockResolvedValue(list({ receivers: [] }))
    await remove()
    await press(m, 'alert-receivers-again')
    expect(api.remove.mock.calls[1]).toEqual(['mon', 'team', '5', 'c1'])
    expect(m.find('alert-receivers-again')).toBeNull()
    api.list.mockResolvedValueOnce(list()).mockResolvedValueOnce(list()).mockResolvedValue(list({ receivers: [] }))
    await press(m, 'alert-receivers-refresh')
    await remove()
    await press(m, 'alert-receivers-again')
    expect(m.find('alert-receivers-status')?.textContent).toContain('already gone')
    expect(m.find('alert-receivers-again')).toBeNull()
    // gone before the press: the delete goes on, for its Secret
    api.remove.mockResolvedValue({})
    api.list.mockResolvedValueOnce(list())
    await press(m, 'alert-receivers-refresh')
    api.list.mockResolvedValueOnce(list({ receivers: [] }))
    await remove()
    expect(api.remove).toHaveBeenCalledTimes(5)
  })

  it('keeps Delete again over another object’s delete and over a resend the server could not do', async () => {
    api.list.mockResolvedValue(list({ receivers: [row, { ...row, name: 'other' }] }))
    api.remove.mockRejectedValueOnce(refused(504, 'unanswered')).mockResolvedValueOnce({ warnings: [] }).mockRejectedValueOnce(refused(502, 'cluster_error'))
    const m = await tab()
    await press(m, 'alert-receivers-delete')
    await press(m, 'confirm-dialog-ok')
    expect(m.find('alert-receivers-status')?.textContent).toContain('delete it again')
    await m.click(m.findAll((n) => n.attributes?.['data-testid'] === 'alert-receivers-delete')[1]); await m.settle()
    await press(m, 'confirm-dialog-ok')
    expect(m.find('alert-receivers-again')?.textContent).toContain('mon/team')
    await press(m, 'alert-receivers-again')
    await press(m, 'confirm-dialog-ok')
    expect(api.remove.mock.calls[2]).toEqual(['mon', 'team', '5', 'c1'])
    expect(m.find('alert-receivers-again')).not.toBeNull()
  })

  it('says a write in doubt beside Save, and after a read that the values are saved', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await type(m, 'receiver-edit-channel-0', '#new')
    await press(m, 'receiver-edit-save')
    expect(m.find('receiver-edit-refused')).not.toBeNull()
    api.list.mockResolvedValue(list({ receivers: [{ ...row, resourceVersion: '6', receivers: [{ ...row.receivers[0], channel: '#new' }, row.receivers[1]] }] }))
    await press(m, 'receiver-edit-keep')
    expect(m.find('receiver-edit-note')?.textContent).toContain('are saved')
    // a typed value is not read back, so it is not said to be saved
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/b')
    await press(m, 'receiver-edit-save')
    await press(m, 'receiver-edit-keep')
    expect(m.find('receiver-edit-note')?.textContent).toContain('Check the values')
  })

  it('reads "it exists" of an object that was deleted and made again as a change to read', async () => {
    api.put.mockRejectedValue(refused(409, 'exists'))
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await type(m, 'receiver-edit-channel-0', '#new')
    api.list.mockResolvedValue(list({ receivers: [] }))
    await press(m, 'receiver-edit-save')
    await press(m, 'receiver-edit-keep')
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/a')
    await type(m, 'receiver-edit-secret-1', 'pw')
    await press(m, 'receiver-edit-save')
    expect(m.find('receiver-edit-keep')).not.toBeNull()
  })

  it('offers Delete again after a new object’s save got no answer, while the list lacks it', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    api.remove.mockRejectedValue(refused(404, 'not_found'))
    const m = await tab()
    const make = async (name: string) => {
      await press(m, 'alert-receivers-new')
      await type(m, 'receiver-edit-object', name)
      await type(m, 'receiver-edit-name-0', 'chat')
      await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/a')
      await press(m, 'receiver-edit-save')
      await press(m, 'receiver-edit-close')
      await press(m, 'confirm-dialog-ok')
    }
    await make('team')
    // it arrived: the list has it
    expect(m.find('alert-receivers-again')).toBeNull()
    await make('fresh')
    expect(m.find('alert-receivers-made')?.textContent).toContain('mon/fresh')
    await press(m, 'alert-receivers-again')
    expect(api.remove).toHaveBeenCalledWith('mon', 'fresh', '0', 'c1')
    expect(m.find('alert-receivers-again')).toBeNull()
  })

  it('reads the list again before a save, and sends nothing over an object that changed or may not be written', async () => {
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    api.list.mockResolvedValueOnce(list({ receivers: [{ ...row, resourceVersion: '6' }] }))
    await press(m, 'receiver-edit-save')
    expect(api.put).not.toHaveBeenCalled()
    expect(m.find('receiver-edit-stale')).not.toBeNull()
    api.list.mockResolvedValue(list({ receivers: [{ ...row, editable: false, source: 'gitops' }] }))
    await press(m, 'receiver-edit-drop')
    expect(m.find('receiver-edit-blocked')?.textContent).toContain('GitOps')
    expect(m.props(m.find('receiver-edit-save')).disabled).toBe(true)
  })

  it('says nothing was saved where the read before a save failed', async () => {
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    api.list.mockRejectedValueOnce(new Error('down'))
    await press(m, 'receiver-edit-save')
    expect(api.put).not.toHaveBeenCalled()
    expect(m.find('receiver-edit-failed')?.textContent).toContain('nothing was saved')
  })

  it('after a save with no answer, offers to read again and keeps what was typed', async () => {
    api.put.mockRejectedValueOnce(refused(504, 'unanswered')).mockResolvedValue({})
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await type(m, 'receiver-edit-channel-0', '#new')
    await press(m, 'receiver-edit-save')
    expect(m.find('receiver-edit-stale')?.textContent).toContain('did not answer')
    expect(m.props(m.find('receiver-edit-save')).disabled).toBe(true)
    api.list.mockResolvedValue(list({ receivers: [{ ...row, resourceVersion: '6' }] }))
    await press(m, 'receiver-edit-keep')
    expect(m.props(m.find('receiver-edit-channel-0')).value).toBe('#new')
    await press(m, 'receiver-edit-close')
    expect(document.body.textContent).toContain('Check the list to see whether it was saved')
  })

  it('after a create with no answer, keeps the name it was sent to', async () => {
    api.put.mockRejectedValueOnce(refused(504, 'unanswered'))
    const m = await tab()
    await press(m, 'alert-receivers-new')
    await type(m, 'receiver-edit-object', 'fresh')
    await type(m, 'receiver-edit-name-0', 'chat')
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/a')
    await press(m, 'receiver-edit-save')
    expect(api.put.mock.calls[0][2]).toMatchObject({ route: { receiver: 'chat' }, receivers: [{ secretValue: 'https://hooks.x.io/a' }], resourceVersion: '' })
    expect(m.find('receiver-edit-pinned')?.textContent).toContain('mon/fresh')
    expect(m.props(m.find('receiver-edit-object')).readOnly).toBe(true)
  })

  it('reads again before a delete, deletes over the version read, and says a Secret was left', async () => {
    api.remove.mockResolvedValue({ warnings: ['secret_left'] })
    const m = await tab()
    api.list.mockResolvedValueOnce(list({ receivers: [{ ...row, resourceVersion: '6' }] }))
    await press(m, 'alert-receivers-delete')
    await press(m, 'confirm-dialog-ok')
    expect(api.remove).not.toHaveBeenCalled()
    expect(m.find('alert-receivers-status')?.textContent).toContain('nothing was deleted')
    api.list.mockResolvedValue(list())
    await press(m, 'alert-receivers-refresh')
    await press(m, 'alert-receivers-delete')
    await press(m, 'confirm-dialog-ok')
    expect(api.remove).toHaveBeenCalledWith('mon', 'team', '5', 'c1')
    expect(m.find('alert-receivers-status')?.textContent).toContain('may still hold a value')
  })
})

describe('the Secrets that may be left', () => {
  const agains = (m: Mounted) => m.findAll((n) => n.attributes?.['data-testid'] === 'alert-receivers-again')
  const reopen = async (cluster = 'c1') => { await mounted?.unmount(); mounted = null; return tab(undefined, cluster) }
  const create = async (m: Mounted, name: string) => {
    await press(m, 'alert-receivers-new')
    await type(m, 'receiver-edit-object', name)
    await type(m, 'receiver-edit-name-0', 'chat')
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/very-hidden')
    await press(m, 'receiver-edit-save')
  }
  const close = async (m: Mounted) => { await press(m, 'receiver-edit-close'); await press(m, 'confirm-dialog-ok') }
  // two objects whose delete left the Secret, and one create without an answer
  const three = async () => {
    api.list.mockResolvedValue(list({ receivers: [row, { ...row, name: 'other' }] }))
    api.remove.mockResolvedValue({ warnings: ['secret_left'] })
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await tab()
    for (const i of [0, 1]) {
      await m.click(m.findAll((n) => n.attributes?.['data-testid'] === 'alert-receivers-delete')[i]); await m.settle()
      await press(m, 'confirm-dialog-ok')
    }
    await create(m, 'fresh')
    await close(m)
    return m
  }

  it('remembers each of them over opening the tab again, and holds no typed value', async () => {
    await three()
    const m = await reopen()
    expect(agains(m).map((n) => n.textContent).sort()).toEqual(['Delete mon/fresh again', 'Delete mon/other again', 'Delete mon/team again'])
    expect([...kept.values()].join()).not.toContain('hooks.x.io')
    api.remove.mockResolvedValue({ warnings: [] })
    await m.click(agains(m).find((n) => n.textContent?.includes('mon/other'))!); await m.settle()
    await press(m, 'confirm-dialog-ok')
    expect(api.remove).toHaveBeenLastCalledWith('mon', 'other', '5', 'c1')
    expect(agains(await reopen())).toHaveLength(2)
  })

  it('shows none in another cluster, and none to another person', async () => {
    await three()
    expect(agains(await reopen('c2'))).toHaveLength(0)
    expect(agains(await reopen())).toHaveLength(3)
    holdPerson('b')
    expect(agains(await reopen())).toHaveLength(0)
  })

  it('remembers a create without an answer though the window was never closed, and says it may be saved late', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const first = await tab()
    await create(first, 'fresh')
    const m = await reopen()
    await press(m, 'alert-receivers-refresh')
    expect(m.find('alert-receivers-made')?.textContent).toContain('may still be saved late')
  })

  it('does not say a new object is not in a list that was read before its save', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await tab()
    await new Promise((done) => setTimeout(done, 5))
    await create(m, 'fresh')
    api.list.mockRejectedValue(new Error('down'))
    await close(m)
    expect(m.find('alert-receivers-failed')).not.toBeNull()
    expect(m.find('alert-receivers-made')).toBeNull()
    api.list.mockResolvedValue(list())
    await press(m, 'alert-receivers-refresh')
    expect(m.find('alert-receivers-made')).not.toBeNull()
  })

  it('forgets a new object once a later list holds it', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const m = await tab()
    await new Promise((done) => setTimeout(done, 5))
    await create(m, 'fresh')
    api.list.mockResolvedValue(list({ receivers: [row, { ...row, name: 'fresh' }] }))
    await close(m)
    expect(kept.get('kubeast.alerts.receivers.left') ?? '[]').toBe('[]')
    api.list.mockResolvedValue(list())
    await press(m, 'alert-receivers-refresh')
    expect(m.find('alert-receivers-again')).toBeNull()
  })
})

describe('Delete again where the object may still be there', () => {
  // a delete of mon/team without an answer: the object stays
  const unanswered = async (qc?: QueryClient) => {
    api.remove.mockRejectedValueOnce(refused(504, 'unanswered')).mockResolvedValue({ warnings: [] })
    const m = await tab(undefined, 'c1', qc)
    await press(m, 'alert-receivers-delete')
    await press(m, 'confirm-dialog-ok')
    return m
  }
  const asked = async (m: Mounted) => {
    await press(m, 'alert-receivers-again')
    expect(api.remove).toHaveBeenCalledTimes(1)
    await press(m, 'confirm-dialog-ok')
    expect(api.remove).toHaveBeenCalledTimes(2)
  }
  const reopen = async () => { await mounted?.unmount(); mounted = null; return tab() }

  it('asks first where the list holds the object, and says why the button is there', async () => {
    await unanswered()
    const m = await reopen()
    expect(m.find('alert-receivers-left')?.textContent).toContain('mon/team')
    await asked(m)
  })

  for (const [what, answer] of [
    ['before the list has answered', () => api.list.mockReturnValue(new Promise(() => {}))],
    ['where the list could not be read', () => api.list.mockRejectedValue(new Error('down'))],
    ['where the list is cut', () => api.list.mockResolvedValue(list({ receivers: [], truncated: true }))],
  ] as const) {
    it(`asks first ${what}`, async () => {
      await unanswered()
      answer()
      await asked(await reopen())
    })
  }

  it('sends without asking where a whole list lacks the object', async () => {
    await unanswered()
    api.list.mockResolvedValue(list({ receivers: [] }))
    await press(await reopen(), 'alert-receivers-again')
    expect(api.remove).toHaveBeenCalledTimes(2)
  })

  it('takes the button away where the object of the name is another version', async () => {
    await unanswered()
    api.list.mockResolvedValue(list({ receivers: [{ ...row, resourceVersion: '9' }] }))
    const m = await reopen()
    expect(m.find('alert-receivers-again')).toBeNull()
    expect(kept.get('kubeast.alerts.receivers.left')).toBe('[]')
  })

  it('does not say a new object is not in a cut list', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    api.list.mockResolvedValue(list({ truncated: true }))
    const m = await tab()
    await new Promise((done) => setTimeout(done, 5))
    await press(m, 'alert-receivers-new')
    await type(m, 'receiver-edit-object', 'zz')
    await type(m, 'receiver-edit-name-0', 'chat')
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/a')
    await press(m, 'receiver-edit-save')
    await press(m, 'receiver-edit-close')
    await press(m, 'confirm-dialog-ok')
    const said = m.find('alert-receivers-made')?.textContent
    expect(said).toContain('The list is cut')
    expect(said).not.toContain('is not in the list')
  })

  it('reads the list again on opening where the kept one is older than a save without an answer', async () => {
    api.put.mockRejectedValue(refused(504, 'unanswered'))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = await tab(undefined, 'c1', qc)
    await new Promise((done) => setTimeout(done, 5))
    await press(first, 'alert-receivers-new')
    await type(first, 'receiver-edit-object', 'fresh')
    await type(first, 'receiver-edit-name-0', 'chat')
    await type(first, 'receiver-edit-secret-0', 'https://hooks.x.io/a')
    await press(first, 'receiver-edit-save')
    await mounted?.unmount()
    mounted = null
    const m = await tab(undefined, 'c1', qc)
    expect(m.find('alert-receivers-made')?.textContent).toContain('mon/fresh')
  })
})

describe('the Receivers & routes tab, reviewed', () => {
  it('keeps the default on its line while another line is typed through its name', async () => {
    api.put.mockResolvedValue({})
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await press(m, 'receiver-edit-add')
    for (const value of ['chat', 'chat-', 'chat-2']) await type(m, 'receiver-edit-name-2', value)
    await type(m, 'receiver-edit-secret-2', 'https://hooks.x.io/b')
    await press(m, 'receiver-edit-save')
    expect(api.put.mock.calls[0][2].route.receiver).toBe('chat')
    // a renamed default line stays the default
    await press(m, 'alert-receivers-edit')
    await type(m, 'receiver-edit-name-0', 'talk')
    expect(m.find('receiver-edit-moved-0')).not.toBeNull()
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/c')
    await press(m, 'receiver-edit-save')
    expect(api.put.mock.calls[1][2].route.receiver).toBe('talk')
  })

  it('does not say a create with no answer was not saved', async () => {
    api.put.mockRejectedValueOnce(refused(504, 'unanswered'))
    const m = await tab()
    await press(m, 'alert-receivers-new')
    await type(m, 'receiver-edit-object', 'fresh')
    await type(m, 'receiver-edit-name-0', 'chat')
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/a')
    await press(m, 'receiver-edit-save')
    await press(m, 'receiver-edit-keep')
    expect(m.find('receiver-edit-note')?.textContent).toContain('may still arrive')
  })

  it('names the receivers keeping my changes would remove', async () => {
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await type(m, 'receiver-edit-channel-0', '#mine')
    const theirs = { ...row, resourceVersion: '6', receivers: [...row.receivers, { name: 'oncall', kinds: ['pagerduty'], type: 'pagerduty', sendResolved: true }] }
    api.list.mockResolvedValue(list({ receivers: [theirs] }))
    await press(m, 'receiver-edit-save')
    await press(m, 'receiver-edit-keep')
    expect(m.find('receiver-edit-lost')?.textContent).toContain('oncall')
    expect(m.find('receiver-edit-lost')?.textContent).not.toContain('mail')
  })

  it('says of an object in the list which alerts its own row says it sees', async () => {
    api.list.mockResolvedValue(list({ receivers: [{ ...row, scope: 'all' }] }))
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    expect(m.find('receiver-edit-scope')?.textContent).toContain('every alert')
  })

  it('says which alerts an object of this namespace sees, and that a mail needs a sender', async () => {
    for (const [strategy, said] of [['OnNamespace', 'its own namespace only'], ['None', 'every alert'], ['unknown', 'not known']]) {
      api.list.mockResolvedValue(list({ strategy }))
      const m = await tab()
      await press(m, 'alert-receivers-new')
      expect(m.find('receiver-edit-scope')?.textContent).toContain(said)
      expect(m.find('field-required')).toBeNull()
      await press(m, 'receiver-edit-type-email-0')
      expect(m.find('field-required')).not.toBeNull()
      await m.unmount()
      mounted = null
    }
  })

  it('keeps the names of buttons and windows in English in ko', () => {
    expect(ko.alertReceivers.field.routeReceiver).toBe('기본 Receiver')
    for (const k of ['new', 'newTitle', 'editTitle', 'deleteTitle', 'edit', 'delete', 'save', 'discard', 'refresh'] as const) expect(ko.alertReceivers[k]).toBe(en.alertReceivers[k])
  })

  it('tells the chat names and kinds, and no address, mail server, user name or typed value', async () => {
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    await type(m, 'receiver-edit-secret-0', 'https://hooks.x.io/typed')
    const said = JSON.stringify(told.layers.filter((l) => l.source === 'ReceiversTab').at(-1))
    for (const part of ['mon/team', 'chat', 'email', 'kubeast']) expect(said).toContain(part)
    for (const part of ['a@x.io', 'am@x.io', 'smtp.x.io', '"am"', '#ops', 'hooks.x.io']) expect(said).not.toContain(part)
    expect(JSON.stringify(told.layers)).not.toContain('hooks.x.io')
  })

  it('says a refused delete was refused, an unanswered one unknown, and stops where GitOps took the object', async () => {
    api.remove.mockRejectedValueOnce(refused(403, 'forbidden')).mockRejectedValueOnce(refused(504, 'unanswered'))
    const m = await tab()
    const remove = async () => { await press(m, 'alert-receivers-delete'); await press(m, 'confirm-dialog-ok') }
    await remove()
    expect(m.find('alert-receivers-status')?.textContent).toContain('cluster refuses')
    await remove()
    expect(m.find('alert-receivers-status')?.textContent).toContain('may have been deleted')
    api.list.mockResolvedValueOnce(list({ receivers: [{ ...row, editable: false, source: 'gitops' }] }))
    await remove()
    expect(api.remove).toHaveBeenCalledTimes(2)
    expect(m.find('alert-receivers-status')?.textContent).toContain('GitOps')
  })

  it('leaves a cut list to the server and does not call the object gone', async () => {
    api.put.mockResolvedValue({})
    api.remove.mockResolvedValue({})
    const m = await tab()
    await press(m, 'alert-receivers-edit')
    api.list.mockResolvedValue(list({ receivers: [], truncated: true }))
    await press(m, 'receiver-edit-save')
    expect(api.put).toHaveBeenCalledTimes(1)
  })
})

describe('the receivers form', () => {
  const stored = storedOf(row as never)

  it('keeps a stored value only for the same name, type and mail server', () => {
    const [chat, mail] = formOfRow(row as never).receivers
    expect(storedValue(chat, stored)).toBe('keep')
    expect(storedValue({ ...chat, name: 'other' }, stored)).toBe('moved')
    expect(storedValue({ ...emptyReceiver('other') }, stored)).toBe('none')
    expect(storedValue({ ...chat, type: 'webhook' }, stored)).toBe('moved')
    expect(storedValue({ ...mail, to: 'b@x.io', username: 'b' }, stored)).toBe('keep')
    expect(storedValue({ ...mail, smarthost: 'b:25' }, stored)).toBe('moved')
    // a mail without a user name keeps no password
    expect(storedValue({ ...mail, username: '' }, stored)).toBe('none')
    const form = formOfRow(row as never)
    expect(inputOfForm({ ...form, receivers: [{ ...mail, username: '' }] }, stored).receivers[0]).not.toHaveProperty('keepSecret')
    expect(inputOfForm({ ...form, receivers: [{ ...emptyReceiver('x'), to: 'kept only for mail' }] }, []).receivers[0]).toEqual({ name: 'x', type: 'slack', sendResolved: false })
  })

  it('does not call a typed value or a rewritten duration a clash', () => {
    const was = formOfRow(row as never)
    const mine = { ...was, groupWait: '60s', receivers: [{ ...was.receivers[0], secret: 'https://hooks.x.io/n', channel: '#n' }, was.receivers[1]] }
    const landed = { ...formOfRow({ ...row, receivers: [{ ...row.receivers[0], channel: '#n' }, row.receivers[1]] } as never), resourceVersion: '6', groupWait: '1m' }
    const { form, clashed } = keepTyped(was, mine, landed)
    expect(clashed).toEqual([])
    expect(form.receivers[0].secret).toBe('https://hooks.x.io/n')
    // a typed value alone is kept too
    expect(keepTyped(was, { ...was, receivers: [{ ...was.receivers[0], secret: 'x' }, was.receivers[1]] }, was).form.receivers[0].secret).toBe('x')
  })

  it('takes their part where the person did not change it, and names what both changed', () => {
    const was = formOfRow(row as never)
    const mine = { ...was, groupWait: '10s', labels: 'release=mine' }
    const now = { ...was, resourceVersion: '6', groupWait: '30s', receivers: [was.receivers[0]] }
    const { form, clashed } = keepTyped(was, mine, now)
    expect(form).toMatchObject({ resourceVersion: '6', groupWait: '10s', labels: 'release=mine' })
    expect(form.receivers).toHaveLength(1)
    expect(clashed).toEqual(['route'])
  })
})
