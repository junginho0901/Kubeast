import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type Mounted } from '@/testing/renderTest'

const state = vi.hoisted(() => ({ read: vi.fn(), layers: [] as Array<Record<string, unknown> | null> }))
vi.mock('./storeCandidates', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), readServices: state.read }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Record<string, unknown> | null) => { state.layers.push(input) } }))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, o?: Record<string, string>) => String(o?.defaultValue ?? '').replace(/\{\{(\w+)\}\}/g, (_m, n: string) => o?.[n] ?? '') }),
}))

import StoreFinder from './StoreFinder'

const svc = (namespace: string, name: string, port: number) => ({ name, namespace, type: 'ClusterIP', cluster_ip: '10.0.0.1', ports: [{ port, target_port: String(port), protocol: 'TCP' }], selector: { 'app.kubernetes.io/name': name }, created_at: '' })
let mounted: Mounted | null = null
const onPick = vi.fn()
const open = async (registered: string[] = []) => {
  mounted = await mount(createElement(StoreFinder, { cluster: 'c1', signal: 'logs', registered, picked: '', onPick }))
  return mounted
}
const last = () => state.layers[state.layers.length - 1] as { summary: string; data: Record<string, unknown> } | null
beforeEach(() => { state.read.mockReset(); state.layers.length = 0; onPick.mockReset() })
afterEach(async () => { await mounted?.unmount(); mounted = null })

describe('Find in the cluster', () => {
  it('reads nothing until the button is pressed, then once, and lists the candidates with the not-connected line', async () => {
    state.read.mockResolvedValue([svc('logging', 'loki', 3100), svc('logging', 'loki-gateway', 80)])
    const m = await open()
    expect(state.read).not.toHaveBeenCalled()
    await m.click(m.find('cluster-store-find'))
    await m.settle()
    expect(state.read).toHaveBeenCalledTimes(1)
    expect(state.read.mock.calls[0][0]).toBe('c1')
    expect(m.find('cluster-store-find-note')?.textContent).toContain('Nothing was connected to yet')
    expect(m.find('cluster-store-candidate-logging/loki:3100')).toBeTruthy()
    await m.click(m.find('cluster-store-pick-logging/loki-gateway:80'))
    expect(onPick).toHaveBeenCalledWith({ kind: 'loki', service: 'logging/loki-gateway:80', registered: false })
    expect(last()?.data).toMatchObject({ state: 'list', candidates: 2, connected: false })
    expect(JSON.stringify(last())).not.toContain('loki-gateway')
  })
  it('marks a registered Service and cannot pick it', async () => {
    state.read.mockResolvedValue([svc('logging', 'loki', 3100)])
    const m = await open(['logging/loki:3100'])
    await m.click(m.find('cluster-store-find'))
    await m.settle()
    expect(m.props(m.find('cluster-store-pick-logging/loki:3100')).disabled).toBe(true)
  })
  it('says a refusal with the server reason, apart from a failure, from none found and from reading', async () => {
    const m = await open()
    state.read.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'no list on services' } } }))
    await m.click(m.find('cluster-store-find'))
    await m.settle()
    expect(m.find('cluster-store-find-refused')?.textContent).toContain('no list on services')
    expect(last()?.data).toMatchObject({ state: 'refused', read_refused: 'no list on services' })
    state.read.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'bad gateway' } } }))
    await m.click(m.find('cluster-store-find'))
    await m.settle()
    expect(m.find('cluster-store-find-refused')).toBeFalsy()
    expect(m.find('cluster-store-find-failed')?.textContent).toContain('bad gateway')
    expect(last()?.data).toMatchObject({ state: 'failed', read_failed: { status: 502 } })
    state.read.mockResolvedValueOnce([svc('a', 'web', 80)])
    await m.click(m.find('cluster-store-find'))
    await m.settle()
    expect(m.find('cluster-store-find-none')).toBeTruthy()
    expect(last()?.data).toMatchObject({ state: 'none' })
  })
  it('shows reading while the read is on its way', async () => {
    state.read.mockReturnValue(new Promise(() => undefined))
    const m = await open()
    await m.click(m.find('cluster-store-find'))
    expect(m.find('cluster-store-find-reading')).toBeTruthy()
    expect(m.props(m.find('cluster-store-find')).disabled).toBe(true)
    expect(last()?.summary).toContain('reading')
  })
})
