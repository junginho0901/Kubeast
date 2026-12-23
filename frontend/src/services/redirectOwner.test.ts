import { afterAll, describe, expect, it, vi } from 'vitest'
import { readRecent, rememberRecent } from '../components/goto/recent'
import { clearRedirectAfterLogin, getRedirectAfterLogin, handleUnauthorized, isAnotherPersonsPage } from './auth'
import { holdPerson } from './personStorage'

function memory(data: Record<string, string> = {}) {
  return {
    data,
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => { data[k] = v },
    removeItem: (k: string) => { delete data[k] },
    key: (i: number) => Object.keys(data)[i] ?? null,
    get length() { return Object.keys(data).length },
  }
}

const session = memory()
vi.stubGlobal('sessionStorage', session)
vi.stubGlobal('window', { localStorage: memory(), sessionStorage: session, location: { pathname: '/explore', search: '?q=up', assign: () => {} } })
vi.stubGlobal('fetch', async () => ({ ok: true }))
afterAll(() => vi.unstubAllGlobals())

describe('where a session ended', () => {
  it('is returned to by the same person and not by another', () => {
    holdPerson('a')
    handleUnauthorized()
    expect(getRedirectAfterLogin('a')).toBe('/explore?q=up')
    expect(getRedirectAfterLogin('b')).toBeNull()
    expect(isAnotherPersonsPage('a', '/explore?q=up')).toBe(false)
    expect(isAnotherPersonsPage('b', '/explore?q=up')).toBe(true)
    expect(isAnotherPersonsPage('b', '/pods')).toBe(false)
    clearRedirectAfterLogin()
    expect(getRedirectAfterLogin('a')).toBeNull()
  })
})

describe('the objects opened lately', () => {
  const pod = { cluster: 'c1', kind: 'Pod', name: 'web' }

  it('stay for the same person and are not shown to the next, whichever way the session ended', () => {
    holdPerson('a')
    rememberRecent(pod)
    holdPerson('a')
    expect(readRecent()).toEqual([pod])
    // no sign-out ran in this tab: the next person is read after a single sign-on round trip
    holdPerson('b')
    expect(readRecent()).toEqual([])
  })
})
