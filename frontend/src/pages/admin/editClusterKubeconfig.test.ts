import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const update = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, updateCluster: update } }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: (p: { children?: unknown }) => p.children }))

import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import EditClusterDialog from '@/pages/admin/EditClusterDialog'
import type { ClusterMeta } from '@/services/api/clusters'
import { ConfirmContext, type ConfirmOptions } from '@/services/confirm'
import en from '@/i18n/locales/en.json'

// Replacing a kubeconfig in Edit cluster: a 409 cluster_not_compared is asked about, and only an answer of yes sends
// the request again, with accept_uncompared_kubeconfig.

let mounted: Mounted | null = null
const asked: ConfirmOptions[] = []
let answer = false
const notCompared = { response: { status: 409, data: { code: 'cluster_not_compared', detail: 'd', unread: ['registered', 'new'], registered_server: 'https://old:6443', new_server: 'https://new:6443', registered_as: 'other' } } }

beforeEach(() => { update.mockReset(); update.mockResolvedValue({}); asked.length = 0; answer = false })
afterEach(async () => { await mounted?.unmount(); mounted = null })

async function save() {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  const onSaved = vi.fn()
  const cluster = { id: 'c1', display_name: 'one', mode: 'external', is_self_cluster: false } as unknown as ClusterMeta
  const confirm = async (o: ConfirmOptions) => { asked.push(o); return answer }
  mounted = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(ConfirmContext.Provider, { value: confirm }, createElement(EditClusterDialog, { cluster, onClose: () => {}, onSaved })))))
  const m = mounted
  await m.settle()
  await m.change(m.find('edit-kubeconfig'), 'apiVersion: v1')
  await m.click(m.find('edit-submit'))
  await m.settle()
  await m.settle()
  return { m, onSaved }
}
const sent = (i: number) => update.mock.calls[i][1] as Record<string, unknown>

describe('replacing a kubeconfig that could not be compared', () => {
  it('asks with what was not read and both servers, and sends nothing more on Cancel', async () => {
    update.mockRejectedValueOnce(notCompared)
    const { m, onSaved } = await save()
    expect(update).toHaveBeenCalledTimes(1)
    expect(sent(0)).not.toHaveProperty('accept_uncompared_kubeconfig')
    expect(asked).toHaveLength(1)
    for (const text of ['c1', 'https://old:6443', 'https://new:6443', 'other']) expect(asked[0].message).toContain(text)
    expect(asked[0].warning).toContain('c1')
    expect(onSaved).not.toHaveBeenCalled()
    expect(m.find('edit-cluster-dialog')?.textContent).toContain('nothing was saved')
  })

  it('sends the same change once more with the acceptance on yes', async () => {
    update.mockRejectedValueOnce(notCompared)
    answer = true
    const { onSaved } = await save()
    expect(update).toHaveBeenCalledTimes(2)
    expect(sent(1)).toEqual({ ...sent(0), accept_uncompared_kubeconfig: true })
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('shows a dash for a server address that is empty', async () => {
    update.mockRejectedValueOnce({ response: { status: 409, data: { ...notCompared.response.data, registered_server: '' } } })
    await save()
    expect(asked[0].message).toContain('Registered API server: —.')
  })

  it('asks nothing about another refusal', async () => {
    update.mockRejectedValueOnce({ response: { status: 409, data: { detail: 'a different cluster' } } })
    const { onSaved } = await save()
    expect(asked).toHaveLength(0)
    expect(update).toHaveBeenCalledTimes(1)
    expect(onSaved).not.toHaveBeenCalled()
  })
})
