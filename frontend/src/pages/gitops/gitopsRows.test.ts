import { describe, expect, it } from 'vitest'

import type { GitopsItem, GitopsKind, GitopsList } from '@/services/api'
import { chatLayer, facetOptions, facetSpecs, filtered, inProblemOrder, kindProblems, noneInstalled, nothingRead, sourceText } from './gitopsRows'

const app = (name: string, sync: string, health: string, sync_stage: GitopsItem['stage'], health_stage: GitopsItem['stage'], extra: Partial<GitopsItem> = {}): GitopsItem => ({
  name, namespace: 'argocd', group: 'argoproj.io', version: 'v1alpha1', plural: 'applications', project: 'p',
  sync: { status: sync }, health: { status: health }, sync_stage, health_stage,
  stage: sync_stage === 'critical' || health_stage === 'critical' ? 'critical' : sync_stage === 'warning' || health_stage === 'warning' ? 'warning' : sync_stage === 'unknown' || health_stage === 'unknown' ? 'unknown' : 'ok',
  ...extra,
})

const items = [
  app('a', 'Synced', 'Healthy', 'ok', 'ok'),
  app('b', 'OutOfSync', 'Healthy', 'warning', 'ok'),
  app('c', 'OutOfSync', 'Degraded', 'warning', 'critical'),
  app('d', 'Synced', 'Unknown', 'ok', 'unknown'),
]
const specs = facetSpecs('argocd')
const [sync, health] = specs

describe('the chips', () => {
  it('count among the objects the other filters leave, not their own', () => {
    const filters = { search: '', chosen: { health: 'Healthy' } }
    const syncOpts = Object.fromEntries(facetOptions(items, specs, sync, filters).map((o) => [o.value, o.count]))
    expect(syncOpts).toEqual({ Synced: 1, OutOfSync: 1 })
    // the health row ignores its own choice: every health value is still counted
    const healthOpts = Object.fromEntries(facetOptions(items, specs, health, filters).map((o) => [o.value, o.count]))
    expect(healthOpts).toEqual({ Healthy: 2, Degraded: 1, Unknown: 1 })
  })

  it('follow the search too, and keep a chosen value with none', () => {
    const filters = { search: 'b', chosen: { sync: 'Synced' } }
    const opts = facetOptions(items, specs, sync, filters)
    expect(opts.find((o) => o.value === 'OutOfSync')?.count).toBe(1)
    expect(opts.find((o) => o.value === 'Synced')?.count).toBe(0)
    expect(filtered(items, specs, filters)).toEqual([])
  })

  it('never put an unknown status in the colour of ok', () => {
    const unknown = facetOptions(items, specs, health, { search: '', chosen: {} }).find((o) => o.value === 'Unknown')
    expect(unknown?.stage).toBe('unknown')
    const noStage = [{ ...items[0], stage: undefined, health_stage: undefined } as unknown as GitopsItem]
    expect(facetOptions(noStage, specs, health, { search: '', chosen: {} })[0].stage).toBe('unknown')
    expect(inProblemOrder(noStage)[0]).toBeTruthy()
  })

  it('order problems first and ok last', () => {
    expect(inProblemOrder(items).map((i) => i.name)).toEqual(['c', 'b', 'd', 'a'])
  })
})

describe('what a read that was not whole says', () => {
  const kinds = (...k: Partial<GitopsKind>[]): GitopsKind[] => k.map((x) => ({ kind: 'K', crd: 'k.example', served: true, count: 0, ...x }))
  it('tells a missing CRD from a refusal from a failure', () => {
    const p = kindProblems(kinds({ served: false, crd: 'x.y' }, { kind: 'A', forbidden: true }, { kind: 'B', error: 'boom' }, { kind: 'C', forbidden_namespaces: ['n1'] }))
    expect(p).toEqual({ notInstalled: ['x.y'], forbidden: ['A'], failed: [{ kind: 'B', reason: 'boom' }], forbiddenIn: [{ kind: 'C', namespaces: ['n1'] }], notRead: [] })
  })
  it('is not installed only when no kind is served; not read when every served kind refused or failed', () => {
    expect(noneInstalled(kinds({ served: false }, { served: false }))).toBe(true)
    expect(noneInstalled(kinds({ served: false }, { count: 2 }))).toBe(false)
    expect(nothingRead(kinds({ forbidden: true }, { error: 'x' }))).toBe(true)
    expect(nothingRead(kinds({ forbidden: true }, { count: 3 }))).toBe(false)
    expect(nothingRead(kinds({ served: false }))).toBe(false)
  })
})

describe('the chat layer', () => {
  const list: GitopsList = {
    tool: 'argocd', total: 4, truncated: false, items,
    kinds: [{ kind: 'Application', crd: 'applications.argoproj.io', served: true, count: 4 }],
  }
  const idle = { loading: false }
  it('says reading, refused and failed in their own words, never zero', () => {
    const base = { tool: 'argocd' as const, cluster: 'c', filters: { search: '', chosen: {} } }
    expect(chatLayer({ ...base, list: undefined, read: { loading: true } }).data).toMatchObject({ loading: true })
    expect(chatLayer({ ...base, list: undefined, read: { loading: false, refused: 'no' } }).data).toMatchObject({ refused: 'no' })
    expect(chatLayer({ ...base, list: undefined, read: { loading: false, failed: { status: 502, reason: 'bad' } } }).data).toMatchObject({ failed: { status: 502 } })
    for (const state of [chatLayer({ ...base, list: undefined, read: { loading: true } }), chatLayer({ ...base, list: undefined, read: { loading: false, refused: 'no' } })]) {
      expect(state.data).not.toHaveProperty('total')
    }
  })
  it('gives the counts, the problems first and no address', () => {
    const withRepo = [{ ...items[2], source: { repo: 'https://git.example/secret-repo.git' }, destination: { server: 'https://k.example' } }, ...items]
    const layer = chatLayer({ tool: 'argocd', cluster: 'c', list: { ...list, items: withRepo }, filters: { search: '', chosen: {} }, read: idle })
    expect(layer.summary).toContain('5 of 4')
    const rows = layer.data.rows as { name: string }[]
    expect(rows[0].name).toBe('c')
    expect(JSON.stringify(layer.data)).not.toMatch(/git\.example|k\.example/)
    expect((layer.data.counts as Record<string, Record<string, number>>).health.Unknown).toBe(1)
  })
  it('says a cluster without the tool, and kinds not read', () => {
    const absent: GitopsList = { ...list, items: [], total: 0, kinds: [{ kind: '', crd: 'applications.argoproj.io', served: false, count: 0 }] }
    expect(chatLayer({ tool: 'argocd', cluster: 'c', list: absent, filters: { search: '', chosen: {} }, read: idle }).data).toMatchObject({ not_installed: true })
    const refused: GitopsList = { ...list, items: [], total: 0, kinds: [{ kind: 'Application', crd: 'a', served: true, forbidden: true, count: 0 }] }
    const layer = chatLayer({ tool: 'argocd', cluster: 'c', list: refused, filters: { search: '', chosen: {} }, read: idle })
    expect(layer.data).toMatchObject({ not_read: true, forbidden_kinds: ['Application'] })
  })
})

describe('cells', () => {
  it('names the first source and how many more', () => {
    expect(sourceText({ ...items[0], sources: [{ repo: 'https://git.example/org/r.git', path: 'x', target_revision: 'main' }, { chart: 'redis' }] })).toBe('git.example/org/r · x @ main (+1)')
    expect(sourceText({ ...items[0], sources: [{ chart: 'redis', target_revision: '1.2' }] })).toBe('redis @ 1.2')
  })
})

describe('the Argo CD link', () => {
  const cfg = { enabled: true, mode: 'warn' as const, url: 'https://argo.example.com', trackingAnnotation: 'a', instanceLabel: '' }
  it('is the badge address with the name made safe, http or https only, none without a value', async () => {
    const { argoLink } = await import('./gitopsRows')
    expect(argoLink(cfg, { ...items[0], name: 'a b/c' })).toBe('https://argo.example.com/applications/a%20b%2Fc')
    expect(argoLink({ ...cfg, url: '' }, items[0])).toBeNull()
    expect(argoLink({ ...cfg, url: 'javascript:alert(1)' }, items[0])).toBeNull()
    expect(argoLink({ ...cfg, url: 'ftp://x' }, items[0])).toBeNull()
    expect(argoLink({ ...cfg, enabled: false }, items[0])).toBeNull()
    expect(argoLink(undefined, items[0])).toBeNull()
    expect(argoLink(cfg, { ...items[0], plural: 'rollouts' })).toBeNull()
  })
})

describe('a read narrowed to a grant and a list cut before a kind', () => {
  const base = { tool: 'argocd' as const, cluster: 'c', filters: { search: '', chosen: {} }, read: { loading: false } }
  it('tells the chat the namespaces it was read in, so an empty list is not "there are none"', () => {
    const list: GitopsList = { tool: 'argocd', total: 0, truncated: false, items: [], read_namespaces: ['team-a', 'team-b'], kinds: [{ kind: 'Application', crd: 'applications.argoproj.io', served: true, count: 0 }] }
    expect(chatLayer({ ...base, list }).data).toMatchObject({ total: 0, read_only_in_namespaces: ['team-a', 'team-b'] })
    expect(chatLayer({ ...base, list: { ...list, read_namespaces: undefined } }).data.read_only_in_namespaces).toBeUndefined()
  })
  it('names a kind the cut left unread instead of counting it as none', () => {
    const kinds: GitopsKind[] = [{ kind: 'Kustomization', crd: 'k', served: true, count: 2000 }, { kind: 'HelmRelease', crd: 'h', served: true, not_read: true, count: 0 }]
    expect(kindProblems(kinds).notRead).toEqual(['HelmRelease'])
    expect(chatLayer({ ...base, list: { tool: 'flux', total: 2000, truncated: true, items: [], kinds } }).data).toMatchObject({ kinds_not_read: ['HelmRelease'] })
  })
})
