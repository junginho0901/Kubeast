import { describe, expect, it } from 'vitest'
import type { ClusterStore } from '@/services/api/clusterStores'
import { formOfStore, storeProblem, updateBody } from './clusterStoresService'
import { editBlock } from './editBlocked'
import storesSource from './ClusterStores.tsx?raw'
import editSource from './EditClusterDialog.tsx?raw'
import traceSource from './TraceStoreFields.tsx?raw'

const store: ClusterStore = { signal: 'metrics', name: 'default', kind: 'prometheus', url: 'http://prom.example.com:9090', is_default: true, auth: true, created_at: '', updated_at: '' }
const problem = (change: object, before: ClusterStore = store) =>
  storeProblem('metrics', { ...formOfStore(before), ...change }, { creating: false, taken: [], kinds: ['prometheus'], count: 1, max: 5, before })

describe('a stored header and a new address', () => {
  it('cannot be kept at another scheme, host or port', () => {
    for (const url of ['http://other.example.com:9090', 'https://prom.example.com:9090', 'http://prom.example.com:9091']) {
      expect(problem({ url }), url).toBe('authMoved')
    }
    expect(problem({ url: 'http://prom.example.com:9090' }, { ...store, url: undefined })).toBe('authMoved')
  })

  it('is kept at the same one, and goes with a new header or none', () => {
    expect(problem({})).toBeNull()
    expect(problem({ url: 'http://PROM.example.com.:9090/select' })).toBeNull()
    expect(problem({ url: 'http://other:1', authType: 'none' })).toBeNull()
    expect(problem({ url: 'http://other:1', authType: 'bearer', token: 't' })).toBeNull()
    expect(problem({ url: 'http://other:1' }, { ...store, auth: false })).toBeNull()
    expect(updateBody(store, { ...formOfStore(store), url: 'http://other:1', authType: 'none' })).toEqual({ url: 'http://other:1', auth: { type: 'none' } })
  })

  it('is the same rule for a Parca profiles store', () => {
    const parca: ClusterStore = { ...store, signal: 'profiles', kind: 'parca', url: 'http://parca.example.com:7070' }
    const form = { ...formOfStore(parca), url: 'http://other.example.com:7070' }
    expect(storeProblem('profiles', form, { creating: false, taken: [], kinds: ['parca'], count: 1, max: 5, before: parca })).toBe('authMoved')
  })

  it('turns the keep choice off and says why in each form', () => {
    expect(storesSource).toContain("disabled: authMoved")
    for (const moved of ['promAuthMoved', 'lsAuthMoved']) expect(editSource).toContain(`disabled: ${moved}`)
    expect(traceSource).toContain('disabled: form.authMoved')
    const ok = { nameFilled: true, authComplete: true, serviceValid: true, promUrlProblem: null, lsAuthComplete: true, lsUrlProblem: null, lsServiceProblem: null, traceValid: true }
    expect(editBlock({ ...ok, promAuthMoved: true })).toBe('promAuthMoved')
    expect(editBlock({ ...ok, lsAuthMoved: true })).toBe('lsAuthMoved')
  })
})
