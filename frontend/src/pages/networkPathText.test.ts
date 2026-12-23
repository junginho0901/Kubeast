import { describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { hopText, nextAsked, type Asked, type Tr } from './networkPathText'
import type { PathHop } from '@/services/api'

const form = { kind: 'ingress', namespace: 'web', name: 'shop', port: '', from: '' }

// the same i18next-style lookup the page uses, over a locale's own words
const trOf = (words: { networkPath: { code: Record<string, string> } }): Tr => (key, fallback, opts = {}) => {
  const raw = key.split('.').reduce<any>((o, k) => o?.[k], words) ?? fallback
  return String(raw).replace(/\{\{(\w+)\}\}/g, (m, k) => (k in opts ? String(opts[k]) : m))
}
const hop = (params?: Record<string, string>): PathHop => ({ kind: 'service', name: 's', namespace: 'n', status: 'unknown', code: 'check_failed', params } as PathHop)

describe('Trace pressed again with the same input', () => {
  it('is a new query key each press', () => {
    const a = nextAsked(null, form)
    const b = nextAsked(a, form)
    expect(b.start).toBe(a.start)
    expect(JSON.stringify(['network-path', b])).not.toBe(JSON.stringify(['network-path', a]))
  })

  // the failing shape: a new object holding the same values as the key it replaces is not read again
  const reads = async (next: (prev: Asked | null) => Asked) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const queryFn = vi.fn(async () => ({ ok: true }))
    const obs = new QueryObserver<unknown, Error, unknown, unknown[]>(qc, { queryKey: ['network-path', null], enabled: false })
    const unsub = obs.subscribe(() => {})
    let asked: Asked | null = null
    for (let i = 0; i < 2; i++) {
      asked = next(asked)
      obs.setOptions({ queryKey: ['network-path', asked], queryFn, enabled: true, retry: false })
      await new Promise((r) => setTimeout(r, 20))
    }
    unsub()
    return queryFn.mock.calls.length
  }
  it('asks the server twice with the press count in the key', async () => {
    expect(await reads((prev) => nextAsked(prev, form))).toBe(2)
  })
  it('asked once before: the same values without the count', async () => {
    expect(await reads(() => ({ ...nextAsked(null, form), n: 1 }))).toBe(1)
  })
})

describe('check_failed text', () => {
  for (const [lng, words] of [['en', en], ['ko', ko]] as const) {
    it(`${lng}: names the reason when the server sent one`, () => {
      expect(hopText(hop({ error: 'boom' }), trOf(words as any))).toContain('boom')
    })
    it(`${lng}: shows no placeholder when the server sent none`, () => {
      const text = hopText(hop(), trOf(words as any))
      expect(text).not.toContain('{{')
      expect(text.length).toBeGreaterThan(5)
    })
  }
})

describe('listener_not_found text', () => {
  const lis = (params?: Record<string, string>): PathHop => ({ kind: 'gateway', name: 'g', namespace: 'n', status: 'broken', code: 'listener_not_found', params } as PathHop)
  for (const [lng, words] of [['en', en], ['ko', ko]] as const) {
    it(`${lng}: names the listener the route asked for`, () => {
      expect(hopText(lis({ section: 'https' }), trOf(words as any))).toContain('https')
    })
    it(`${lng}: leaves no blank where the name would be when the route names none`, () => {
      const text = hopText(lis({ section: '' }), trOf(words as any))
      expect(text).not.toContain('{{')
      expect(text).toBe(words.networkPath.code.listener_not_found_unnamed)
    })
  }
})
