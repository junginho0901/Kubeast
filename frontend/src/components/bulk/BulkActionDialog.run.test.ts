import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// What the window sends and says as a run goes on, with React's hooks run for real (fakeHooks) and a client whose answers
// the test holds: which cluster each request names, what stops the rest, what a row the Argo CD guard blocked says after
// the run, and what the Job delete sends.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (o) => ({
  ...(await o<object>()),
  useTranslation: () => ({ t: (_k: string, x: { defaultValue: string } & Record<string, unknown>) => x.defaultValue.replace(/\{\{(\w+)\}\}/g, (_: string, n: string) => String(x[n])) }),
}))
const now = { cluster: 'staging', features: undefined as unknown, argo: undefined as unknown, placeholder: false }
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: now.cluster }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: now.features ?? { gitops: { argocd: now.argo } }, isPlaceholderData: now.placeholder }) }))
const layers: { data: Record<string, unknown> }[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (l: { data: Record<string, unknown> }) => { layers.push(l) } }))

import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { clearDone, doneNoticeNow } from '@/services/createdNoticeStore'
import { BulkActionDialog, type BulkHelpers } from './BulkActionDialog'

const helpers: BulkHelpers = {
  resourceType: () => 'jobs',
  argoApp: (o) => (o as { app?: string }).app ?? null,
  isSystem: () => false,
  parseReplicas: (t) => (/^\d+$/.test(t) ? Number(t) : null),
  scalingHpa: () => null,
}

type Node = { props?: Record<string, unknown> } | null | undefined | string | number | boolean | Node[]
function find(n: Node, id: string): Record<string, unknown> | null {
  if (Array.isArray(n)) { for (const c of n) { const f = find(c, id); if (f) return f } return null }
  if (!n || typeof n !== 'object') return null
  const p = n.props ?? {}
  if (p['data-testid'] === id) return p
  const children = typeof p.children === 'function' ? (p.children as (ids: object) => Node)({ id: 'f' }) : (p.children as Node)
  return find(children, id) ?? find(p.footer as Node, id)
}
function texts(n: Node): string {
  return Array.isArray(n) ? n.map(texts).join(' ') : n && typeof n === 'object' ? texts((n.props ?? {}).children as Node) : typeof n === 'string' || typeof n === 'number' ? String(n) : ''
}
const call = (p: Record<string, unknown> | null, name: string, arg?: unknown) => (p![name] as (a?: unknown) => void)(arg)
// the quantity picker hands over the text, a text box the event
const type = (tree: Node, id: string, value: string) => call(find(tree, id), 'onChange', id === 'bulk-replicas' ? value : { target: { value } })
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

const sent: { method?: string; url?: string; params?: Record<string, unknown> }[] = []
const gates: (() => void)[] = []
const writes = () => sent.filter((s) => s.method !== 'get')
const targets = (n: number, kind = 'api') => Array.from({ length: n }, (_, i) => ({ namespace: 'shop', name: `${kind}-${i}`, createdAt: '2026-12-01T00:00:00Z' }))
const hold = () => {
  client.defaults.adapter = (config) => new Promise((resolve) => {
    sent.push({ method: config.method, url: config.url, params: config.params as Record<string, unknown> })
    gates.push(() => resolve({ data: {}, status: 200, statusText: '', headers: {}, config }))
  })
}
const answerAll = () => {
  client.defaults.adapter = async (config) => {
    sent.push({ method: config.method, url: config.url, params: config.params as Record<string, unknown> })
    return { data: {}, status: 200, statusText: '', headers: {}, config }
  }
}
const open = (action: 'scale' | 'restart' | 'delete', kind: string, list: ReturnType<typeof targets>) => {
  const render = () => fakeRender(() => BulkActionDialog({ helpers, action, kind, targets: list, onClose: () => {} }) as Node)
  let tree = render()
  if (action === 'scale') type(tree, 'bulk-replicas', '0')
  type(tree, 'bulk-type-count', String(list.length))
  tree = render()
  return { render, tree }
}

beforeEach(() => { setCurrentClusterRef('staging'); now.cluster = 'staging'; now.features = undefined; now.argo = undefined; now.placeholder = false })
afterEach(() => { fakeUnmount(); sent.length = 0; gates.length = 0; layers.length = 0; clearDone() })

describe('what a screen reader gets from a run', () => {
  it('says in a status line, there before the run, how many are done', async () => {
    hold()
    const { render, tree } = open('restart', 'Deployment', targets(2))
    const said = (at: Node) => texts(find(at, 'bulk-said')?.children as Node)
    expect(said(tree)).toBe('')
    expect(find(tree, 'bulk-said')?.role).toBe('status')
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick()
    expect(said(render())).toContain('0 of 2 done')
    gates.forEach((answer) => answer())
    await tick(20)
    expect(said(render())).toContain('2 of 2 done')
  })

  it('says the failures first, the first one at once and then in tenths', async () => {
    client.defaults.adapter = (config) => new Promise((_resolve, reject) => {
      gates.push(() => reject(Object.assign(new Error('refused'), { config, response: { data: { detail: 'refused' }, status: 500, statusText: '', headers: {}, config } })))
    })
    const { render, tree } = open('restart', 'Deployment', targets(25))
    const said = (at: Node) => texts(find(at, 'bulk-said')?.children as Node)
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick()
    const failed: string[] = []
    for (let i = 0; i < 25; i += 1) {
      gates[i]?.()
      await tick()
      const line = said(render())
      if (line.includes('failed')) expect(line.indexOf('failed'), line).toBeLessThan(line.indexOf('done'))
      const n = /(\d+) failed/.exec(line)?.[1]
      if (n && n !== failed[failed.length - 1]) failed.push(n)
    }
    expect(failed).toEqual(['1', '3', '6', '9', '12', '15', '18', '21', '24', '25'])
  })

  it('moves that line in tenths while the run goes, not once for every item', async () => {
    hold()
    const { render, tree } = open('restart', 'Deployment', targets(25))
    const said = (at: Node) => texts(find(at, 'bulk-said')?.children as Node)
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick()
    const lines: string[] = [said(render())]
    for (let i = 0; i < 25; i += 1) {
      gates[i]?.()
      await tick()
      const now = said(render())
      if (now !== lines[lines.length - 1]) lines.push(now)
    }
    expect(lines.map((l) => l.trim())).toEqual(['0', '3', '6', '9', '12', '15', '18', '21', '24', '25'].map((n) => `${n} of 25 done`))
  })
})

describe('the cluster a bulk run goes to', () => {
  it('stops the requests not yet sent when the selected cluster changes, though the window is never drawn again', async () => {
    hold()
    const { tree } = open('scale', 'Deployment', targets(8))
    expect(find(tree, 'bulk-confirm')!.disabled).toBe(false)
    sent.length = 0; gates.length = 0
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick()
    // what ClusterProvider does: the selected cluster moves and the old page is taken down (not drawn again)
    setCurrentClusterRef('prod'); now.cluster = 'prod'
    for (const g of gates.splice(0)) g()
    await tick(20)
    for (const g of gates.splice(0)) g()
    await tick(20)
    // the five writes that went out before the change, each to the cluster the window opened on, and no sixth (the HPA read is a get)
    expect(writes()).toHaveLength(5)
    expect(writes().every((s) => s.params?.cluster === 'staging')).toBe(true)
  })

  it('stops what is not yet sent when the window goes away (unmounted with no cluster change)', async () => {
    hold()
    const { tree } = open('restart', 'Deployment', targets(8))
    sent.length = 0; gates.length = 0
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick()
    fakeUnmount()
    for (const g of gates.splice(0)) g()
    await tick(20)
    expect(writes()).toHaveLength(5)
  })

  it('names the cluster it opened on in every call of every action, whichever cluster is selected when the call goes out', async () => {
    answerAll()
    setCurrentClusterRef('prod')
    await api.scaleWorkload('shop', 'a', 'Deployment', 0, 'staging')
    await api.restartWorkload('shop', 'a', 'Deployment', 'staging')
    await api.deleteJob('shop', 'j', 1_700_000_000, 'staging')
    await api.deletePod('shop', 'p', false, 1_700_000_000, 'staging')
    await api.deletePod('shop', 'p', true, 1_700_000_000, 'staging')
    expect(sent).toHaveLength(5)
    expect(sent.map((s) => s.params?.cluster)).toEqual(['staging', 'staging', 'staging', 'staging', 'staging'])
    // a call that names none still goes to the cluster selected when it goes out
    sent.length = 0
    await api.restartWorkload('shop', 'a', 'Deployment')
    expect(sent[0].params?.cluster).toBe('prod')
  })
})

describe('the features of the cluster while they are only the placeholder', () => {
  it('are not an answer: the count cannot be confirmed before Argo CD is known to be there or not', () => {
    answerAll()
    now.placeholder = true
    const { tree } = open('restart', 'Deployment', targets(3))
    expect(find(tree, 'bulk-confirm')!.disabled, 'sent before the cluster\'s features were read').toBe(true)
  })
})

describe('leaving the screen in the middle of a run', () => {
  it('says how many were done and that the rest was not sent, on the page the person lands on', async () => {
    hold()
    const { tree, render } = open('restart', 'Deployment', targets(8))
    sent.length = 0; gates.length = 0
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick()
    for (const g of gates.splice(0, 2)) g()
    await tick(20)
    render() // the window drawn as the run goes on
    fakeUnmount()
    const line = doneNoticeNow()
    expect(line?.key).toBe('bulk.left')
    expect(line?.values).toMatchObject({ action: 'Restart', total: 8 })
    expect(line?.values.done).toBeGreaterThanOrEqual(1)
    clearDone()
  })

  it('says nothing when the run had ended', async () => {
    answerAll()
    const { tree } = open('restart', 'Deployment', targets(2))
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick(30)
    fakeUnmount()
    expect(doneNoticeNow()).toBeNull()
  })
})

describe('what a Job delete sends', () => {
  it('the creation time of the Job it was shown, so one made again under the name is a 409 and is not deleted', async () => {
    answerAll()
    const { tree } = open('delete', 'Job', targets(2, 'job'))
    sent.length = 0
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick(20)
    expect(sent).toHaveLength(2)
    for (const s of sent) {
      expect(s.method).toBe('delete')
      expect(s.params?.created).toBe(Math.floor(Date.parse('2026-12-01T00:00:00Z') / 1000))
    }
  })
})

describe('a row the Argo CD guard blocked', () => {
  it('keeps saying "Not sent" and why after the run, in the list, in Copy and in the chat layer', async () => {
    now.argo = { enabled: true, mode: 'block' }
    client.defaults.adapter = async (config) => {
      sent.push({ method: config.method, url: config.url, params: config.params as Record<string, unknown> })
      const isRead = config.method === 'get'
      const name = String((config.params as Record<string, unknown> | undefined)?.resource_name ?? config.url)
      return { data: isRead && name.includes('job-0') ? { app: 'shop' } : {}, status: 200, statusText: '', headers: {}, config }
    }
    const list = targets(2, 'job')
    const render = () => fakeRender(() => BulkActionDialog({ helpers, action: 'delete', kind: 'Job', targets: list, onClose: () => {} }) as Node)
    render(); await tick(20)
    let tree = render()
    expect(texts(find(tree, 'bulk-list')!.children as Node)).toContain('Managed by Argo CD application "shop". Not sent.')
    type(tree, 'bulk-type-count', '1')
    tree = render()
    call(find(tree, 'bulk-confirm'), 'onClick')
    await tick(20)
    tree = render()
    const after = texts(find(tree, 'bulk-list')!.children as Node)
    expect(after).toContain('Not sent')
    expect(after).toContain('Managed by Argo CD application "shop". Not sent.')
    expect(after).not.toMatch(/job-0\s+Waiting/)
    expect(layers.at(-1)!.data.not_sent).toBe(1)
  })

  it('a read of Argo CD that stops (503) says "Could not check Argo CD" on the rows it never read', async () => {
    now.argo = { enabled: true, mode: 'warn' }
    client.defaults.adapter = async (config) => { throw Object.assign(new Error('503'), { response: { status: 503, data: { detail: 'unavailable' } }, config }) }
    const list = targets(8, 'job')
    const render = () => fakeRender(() => BulkActionDialog({ helpers, action: 'delete', kind: 'Job', targets: list, onClose: () => {} }) as Node)
    render(); await tick(30)
    const shown = texts(find(render(), 'bulk-list')!.children as Node)
    expect((shown.match(/Could not check Argo CD/g) ?? []).length).toBe(8)
  })
})
