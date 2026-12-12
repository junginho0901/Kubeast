import { describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { initialTraceStore, joinTraceStoreKind, splitTraceStoreKind, traceStorePatch, traceStoreProblem } from './traceStoreService'

describe('trace store kind prefix', () => {
  it('splits only the exact lowercase prefixes', () => {
    expect(splitTraceStoreKind('victoriatraces+http://a')).toEqual({ kind: 'victoriatraces', rest: 'http://a' })
    expect(splitTraceStoreKind('jaeger+tracing/q:16686')).toEqual({ kind: 'jaeger', rest: 'tracing/q:16686' })
    expect(splitTraceStoreKind('tempo+http://t:3200')).toEqual({ kind: 'tempo', rest: 'http://t:3200' })
    for (const v of ['', 'http://a', 'Tempo+http://a', 'tempo', 'victorialogs+http://a']) expect(splitTraceStoreKind(v)).toEqual({ kind: '', rest: v })
    expect(joinTraceStoreKind('tempo', 'http://a')).toBe('tempo+http://a')
    expect(joinTraceStoreKind('tempo', '')).toBe('')
  })

  it('an untouched dialog sends nothing', () => {
    for (const [url, service] of [['', ''], ['tempo+http://t:3200', ''], ['', 'jaeger+tracing/q:16686'], ['victoriatraces+http://vt:10428', '']]) {
      const f = initialTraceStore(url, service)
      expect(traceStorePatch({ url, service }, f), `${url}|${service}`).toEqual({})
    }
  })

  it('shows a stored prefix as the select and the text without it', () => {
    expect(initialTraceStore('victoriatraces+http://vt:10428', '')).toEqual({ kind: 'victoriatraces', url: 'http://vt:10428', service: '' })
    expect(initialTraceStore('', 'jaeger+tracing/q:16686')).toEqual({ kind: 'jaeger', url: '', service: 'tracing/q:16686' })
  })

  it('puts the prefix on what the kind picked', () => {
    expect(traceStorePatch({ url: '', service: '' }, { kind: 'victoriatraces', url: ' http://vt:10428 ', service: '' })).toEqual({ trace_store_url: 'victoriatraces+http://vt:10428' })
    expect(traceStorePatch({ url: '', service: '' }, { kind: 'jaeger', url: '', service: 'tracing/q:16686' })).toEqual({ trace_store_service: 'jaeger+tracing/q:16686' })
    expect(traceStorePatch({ url: 'tempo+http://t:3200', service: '' }, { kind: 'jaeger', url: 'http://t:3200', service: '' })).toEqual({ trace_store_url: 'jaeger+http://t:3200' })
  })

  it('clearing the text clears the stored value', () => {
    expect(traceStorePatch({ url: 'tempo+http://t:3200', service: '' }, { kind: 'tempo', url: '', service: '' })).toEqual({ trace_store_url: '' })
  })
})

describe('traceStoreProblem', () => {
  const base = { kind: 'tempo' as const, url: 'http://t:3200', service: '', authType: 'none', tenant: '', value: 'c1' }
  it('names nothing while no store is named', () => {
    expect(traceStoreProblem({ ...base, kind: '', url: '', value: '' })).toBeNull()
    expect(traceStoreProblem(base)).toBeNull()
  })
  it('wants a kind, a Service in the server form, one of URL and Service, no header with a Service, and the value', () => {
    expect(traceStoreProblem({ ...base, kind: '' })).toBe('kind')
    expect(traceStoreProblem({ ...base, url: '', service: 'tracing:3200' })).toBe('serviceInvalid')
    expect(traceStoreProblem({ ...base, service: 'tracing/tempo:3200' })).toBe('withUrl')
    expect(traceStoreProblem({ ...base, url: '', service: 'tracing/tempo:3200', authType: 'bearer' })).toBe('withAuth')
    expect(traceStoreProblem({ ...base, value: ' ' })).toBe('value')
  })
  it('reads the tenant as the kind picked', () => {
    expect(traceStoreProblem({ ...base, kind: 'jaeger', tenant: 't' })).toBe('tenantJaeger')
    expect(traceStoreProblem({ ...base, kind: 'victoriatraces', tenant: 'team-a' })).toBe('tenantVt')
    expect(traceStoreProblem({ ...base, kind: 'victoriatraces', tenant: '4294967296' })).toBe('tenantVt')
    expect(traceStoreProblem({ ...base, kind: 'victoriatraces', tenant: '12:34' })).toBeNull()
    expect(traceStoreProblem({ ...base, kind: 'tempo', tenant: 'team-a' })).toBeNull()
  })
})

describe('trace store texts', () => {
  it('has the same keys in English and Korean', () => {
    const keys = (c: unknown) => Object.keys((c as { cluster: { edit: { traceStore: object } } }).cluster.edit.traceStore).sort()
    expect(keys(ko)).toEqual(keys(en))
  })
})
