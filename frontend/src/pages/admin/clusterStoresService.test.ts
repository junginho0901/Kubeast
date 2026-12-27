import { describe, expect, it } from 'vitest'
import type { ClusterStore } from '@/services/api/clusterStores'
import { createBody, emptyStoreForm, formOfStore, kindsOf, signalsOf, storeProblem, storesOf, updateBody } from './clusterStoresService'

const row = (o: Partial<ClusterStore>): ClusterStore => ({ signal: 'logs', name: 'main', kind: 'loki', url: 'https://l.example.com', is_default: true, auth: false, ...o })
const opts = (o: Partial<Parameters<typeof storeProblem>[2]> = {}) => ({ creating: true, taken: [], kinds: ['loki', 'victorialogs'], count: 0, max: 5, ...o })
const form = (o: Partial<ReturnType<typeof emptyStoreForm>> = {}) => ({ ...emptyStoreForm('loki'), name: 'main', url: 'https://l.example.com', ...o })

describe('the signals the stores screen lists', () => {
  it('follows the answer: a signal it brings is listed, in a fixed order, with no signal written in for it', () => {
    expect(signalsOf([])).toEqual(['logs', 'traces', 'profiles'])
    expect(signalsOf([row({ signal: 'profiles', kind: 'pyroscope' }), row({ signal: 'metrics', kind: 'prometheus' })])).toEqual(['metrics', 'logs', 'traces', 'profiles'])
    expect(signalsOf([row({ signal: 'zzz' })])).toEqual(['logs', 'traces', 'profiles', 'zzz'])
  })
  it('takes the kinds of a signal it does not know from its own rows, and puts the default first', () => {
    expect(kindsOf('zzz', [row({ signal: 'zzz', kind: 'a' }), row({ signal: 'zzz', name: 'b', kind: 'a' })])).toEqual(['a'])
    expect(storesOf([row({ name: 'b', is_default: false }), row({ name: 'a', is_default: false }), row({ name: 'z' })], 'logs').map((s) => s.name)).toEqual(['z', 'a', 'b'])
  })
})

describe('what keeps a store from being saved', () => {
  it('asks a profile store for a URL and a cluster value, and takes no tenant for Parca', () => {
    const profiles = opts({ kinds: ['pyroscope', 'parca'] })
    const parca = { kind: 'parca', clusterValue: 'c' }
    expect(storeProblem('profiles', form(parca), profiles)).toBeNull()
    expect(storeProblem('profiles', form({ ...parca, url: '' }), profiles)).toBe('addressUrl')
    expect(storeProblem('profiles', form({ ...parca, clusterValue: '' }), profiles)).toBe('valueRequired')
    expect(storeProblem('profiles', form({ ...parca, tenant: 'team' }), profiles)).toBe('tenantKind')
  })
  it('passes a plain form', () => expect(storeProblem('logs', form(), opts())).toBeNull())
  it('refuses a metrics Service with a tenant or a cluster value', () => {
    const metrics = opts({ kinds: ['prometheus'] })
    const service = { kind: 'prometheus', url: '', service: 'monitoring/prometheus:9090' }
    expect(storeProblem('metrics', form({ ...service, clusterValue: 'alpha' }), metrics)).toBe('serviceValue')
    expect(storeProblem('metrics', form({ ...service, tenant: 'a' }), metrics)).toBe('serviceValue')
    expect(storeProblem('metrics', form(service), metrics)).toBeNull()
  })
  it('names the first thing wrong, in the server order', () => {
    expect(storeProblem('logs', form({ name: 'A_b' }), opts())).toBe('name')
    expect(storeProblem('logs', form({ name: 'a--b' }), opts())).toBe('name')
    expect(storeProblem('logs', form(), opts({ taken: ['main'] }))).toBe('nameTaken')
    expect(storeProblem('logs', form(), opts({ count: 5 }))).toBe('full')
    expect(storeProblem('logs', form({ kind: 'tempo' }), opts())).toBe('kind')
    expect(storeProblem('logs', form({ url: '' }), opts())).toBe('address')
    expect(storeProblem('logs', form({ service: 'loki/loki:3100' }), opts())).toBe('both')
    expect(storeProblem('logs', form({ url: 'ftp://x' }), opts())).toBe('url')
    expect(storeProblem('logs', form({ url: '', service: 'nope' }), opts())).toBe('service')
    expect(storeProblem('logs', form({ url: '', service: 'loki/loki:3100', authType: 'bearer', token: 't' }), opts())).toBe('withAuth')
    expect(storeProblem('logs', form({ authType: 'bearer' }), opts())).toBe('authIncomplete')
  })
  it('asks a trace store for its cluster value and a Jaeger store for no tenant', () => {
    const o = opts({ kinds: ['tempo', 'jaeger'] })
    expect(storeProblem('traces', form({ kind: 'tempo' }), o)).toBe('valueRequired')
    expect(storeProblem('traces', form({ kind: 'tempo', clusterValue: 'c1' }), o)).toBeNull()
    expect(storeProblem('traces', form({ kind: 'jaeger', clusterValue: 'c1', tenant: 't' }), o)).toBe('tenantKind')
  })
  it('does not count the store being edited against the limit or its name', () => expect(storeProblem('logs', form(), opts({ creating: false, count: 5, taken: ['main'] }))).toBeNull())
})

describe('what the screen sends', () => {
  it('sends the filled fields only on create', () => {
    expect(createBody('logs', form())).toEqual({ signal: 'logs', name: 'main', kind: 'loki', url: 'https://l.example.com' })
    expect(createBody('logs', form({ displayName: ' Main ', tenant: 't', authType: 'basic', username: 'u', password: 'p', isDefault: true }))).toEqual({
      signal: 'logs', name: 'main', kind: 'loki', url: 'https://l.example.com', display_name: 'Main', tenant: 't', auth: { type: 'basic', username: 'u', password: 'p' }, is_default: true,
    })
  })
  it('sends nothing for an untouched row, and keeps a stored header unless told otherwise', () => {
    const r = row({ auth: true, display_name: 'M', tenant: 't', cluster_value: 'c' })
    expect(updateBody(r, formOfStore(r))).toEqual({})
    expect(updateBody(r, { ...formOfStore(r), authType: 'none' })).toEqual({ auth: { type: 'none' } })
    expect(updateBody(r, { ...formOfStore(r), authType: 'bearer', token: 'x' })).toEqual({ auth: { type: 'bearer', token: 'x' }, url_seen: r.url ?? '' })
  })
  it('sends what changed, an empty string for a cleared field, and the default flag', () => {
    const r = row({ is_default: false, tenant: 't' })
    expect(updateBody(r, { ...formOfStore(r), tenant: '', url: '', service: 'loki/loki:3100', isDefault: true })).toEqual({ tenant: '', url: '', service: 'loki/loki:3100', is_default: true })
  })
})
