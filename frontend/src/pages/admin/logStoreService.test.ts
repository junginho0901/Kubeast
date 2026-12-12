import { describe, expect, it } from 'vitest'

import { effectiveLogStoreKind, initialLogStore, joinLogStoreKind, logStorePatch, logStoreServiceProblem, splitLogStoreKind } from './logStoreService'

describe('log store kind prefix', () => {
  it('splits only the exact lowercase prefixes', () => {
    expect(splitLogStoreKind('victorialogs+https://a')).toEqual({ kind: 'victorialogs', rest: 'https://a' })
    expect(splitLogStoreKind('loki+ns/s:3100')).toEqual({ kind: 'loki', rest: 'ns/s:3100' })
    for (const v of ['', 'https://a', 'VictoriaLogs+https://a', 'victorialogs', 'lokix+a']) expect(splitLogStoreKind(v)).toEqual({ kind: '', rest: v })
    expect(joinLogStoreKind('victorialogs', 'https://a')).toBe('victorialogs+https://a')
    expect(joinLogStoreKind('victorialogs', '')).toBe('')
    expect(joinLogStoreKind('', 'https://a')).toBe('https://a')
  })

  it('an untouched dialog sends nothing', () => {
    for (const [url, service] of [['', ''], ['https://l.example.com', ''], ['', 'loki/loki:3100'], ['victorialogs+https://v.example.com', ''], ['', 'victorialogs+vl/vl:9428']]) {
      const f = initialLogStore(url, service)
      expect(logStorePatch({ url, service }, f), `${url}|${service}`).toEqual({})
    }
  })

  it('shows a stored prefix as the select and the text without it', () => {
    expect(initialLogStore('victorialogs+https://v.example.com', '')).toEqual({ kind: 'victorialogs', url: 'https://v.example.com', service: '' })
    expect(initialLogStore('', 'victorialogs+vl/vl:9428')).toEqual({ kind: 'victorialogs', url: '', service: 'vl/vl:9428' })
  })

  it('puts the prefix on what the kind picked and nothing on the default', () => {
    expect(logStorePatch({ url: '', service: '' }, { kind: 'victorialogs', url: ' https://v.example.com ', service: '' })).toEqual({ log_search_url: 'victorialogs+https://v.example.com' })
    expect(logStorePatch({ url: '', service: '' }, { kind: 'victorialogs', url: '', service: 'vl/vl:9428' })).toEqual({ log_search_service: 'victorialogs+vl/vl:9428' })
    expect(logStorePatch({ url: 'https://l.example.com', service: '' }, { kind: 'victorialogs', url: 'https://l.example.com', service: '' })).toEqual({ log_search_url: 'victorialogs+https://l.example.com' })
    expect(logStorePatch({ url: 'victorialogs+https://v.example.com', service: '' }, { kind: '', url: 'https://v.example.com', service: '' })).toEqual({ log_search_url: 'https://v.example.com' })
  })

  it('leaves the other field alone when URL and Service are stored with different prefixes', () => {
    const stored = { url: 'victorialogs+https://v.example.com', service: 'loki+ns/svc:1' }
    const f = initialLogStore(stored.url, stored.service)
    expect(logStorePatch(stored, f)).toEqual({})
    // only the URL text changes: the Service keeps its own prefix and is not in the PATCH
    expect(logStorePatch(stored, { ...f, url: 'https://w.example.com' })).toEqual({ log_search_url: 'victorialogs+https://w.example.com' })
    // only the Service text changes: it keeps its own prefix, the URL is not in the PATCH
    expect(logStorePatch(stored, { ...f, service: 'ns/other:1' })).toEqual({ log_search_service: 'loki+ns/other:1' })
    // the kind select is touched: both take it
    expect(logStorePatch(stored, { ...f, kind: 'loki' })).toEqual({ log_search_url: 'loki+https://v.example.com' })
  })

  it('reads the tenant text as the kind picked, else the deployment default', () => {
    expect(effectiveLogStoreKind('victorialogs', undefined)).toBe('victorialogs')
    expect(effectiveLogStoreKind('loki', 'victorialogs')).toBe('loki')
    expect(effectiveLogStoreKind('', 'victorialogs')).toBe('victorialogs')
    expect(effectiveLogStoreKind('', undefined)).toBe('loki')
  })
})

describe('logStoreServiceProblem', () => {
  it('takes the forms the server takes', () => {
    for (const ok of ['loki/loki:3100', 'loki/https:loki-gateway:443', 'o11y/https:loki-gateway:8443/tenant1', ' loki/loki-read:3100 ', '']) {
      expect(logStoreServiceProblem(ok, '', 'none'), ok).toBeNull()
    }
  })

  it('refuses what the server refuses', () => {
    for (const bad of ['loki:3100', 'loki/loki', 'loki/http:loki:3100', 'loki/HTTPS:loki:443', 'Loki/loki:3100', 'loki/loki:3100/', 'https://loki/loki:3100']) {
      expect(logStoreServiceProblem(bad, '', 'none'), bad).toBe('invalid')
    }
  })

  it('asks for a URL or a Service, and no credentials with a Service', () => {
    expect(logStoreServiceProblem('loki/loki:3100', 'https://loki.example.com', 'none')).toBe('withUrl')
    expect(logStoreServiceProblem('loki/loki:3100', '', 'bearer')).toBe('withAuth')
    expect(logStoreServiceProblem('loki/loki:3100', '', 'basic')).toBe('withAuth')
    // a stored header kept or removed is not sent with the Service
    expect(logStoreServiceProblem('loki/loki:3100', '', 'keep')).toBeNull()
    expect(logStoreServiceProblem('', 'https://loki.example.com', 'bearer')).toBeNull()
  })
})
