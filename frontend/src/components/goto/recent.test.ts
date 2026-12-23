import { describe, expect, it } from 'vitest'
import { RECENT_KEY, RECENT_MAX, clearRecent, parseRecent, readRecent, rememberRecent, withRecent } from './recent'

const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}
const pod = (name: string) => ({ cluster: 'c', kind: 'Pod', namespace: 'ns', name })

describe('recent objects', () => {
  it('keeps the newest first, once each, at most ten', () => {
    let list = [] as ReturnType<typeof parseRecent>
    for (let i = 0; i < 14; i++) list = withRecent(list, pod(`p${i}`))
    list = withRecent(list, pod('p10'))
    expect(list).toHaveLength(RECENT_MAX)
    expect(list[0].name).toBe('p10')
    expect(list.filter((r) => r.name === 'p10')).toHaveLength(1)
  })

  it('reads a broken or foreign stored value as none', () => {
    expect(parseRecent('{not json')).toEqual([])
    expect(parseRecent('{"a":1}')).toEqual([])
    expect(parseRecent(JSON.stringify([{ kind: 'Pod' }, 5, null, pod('ok')]))).toEqual([pod('ok')])
  })

  it('is cleared with the sign-out and never throws on a store that refuses', () => {
    const store = memory()
    rememberRecent(pod('a'), store)
    expect(readRecent(store)).toEqual([pod('a')])
    clearRecent(store)
    expect(store.getItem(RECENT_KEY)).toBeNull()
    expect(() => rememberRecent(pod('a'), { getItem: () => { throw new Error('x') }, setItem: () => { throw new Error('x') }, removeItem: () => { throw new Error('x') } })).not.toThrow()
  })
})

describe('a recent custom resource instance', () => {
  it('is kept with its api, told apart from a same-named one of another group, and a bad api is dropped', () => {
    const a = { cluster: 'c', kind: 'Certificate', namespace: 'shop', name: 'tls', api: 'cert-manager.io/v1/certificates' }
    const b = { ...a, api: 'other.io/v1/certificates' }
    expect(withRecent([a], b)).toEqual([b, a])
    expect(parseRecent(JSON.stringify([a]))).toEqual([a])
    expect(parseRecent(JSON.stringify([{ ...a, api: 5 }]))).toEqual([])
  })
})
