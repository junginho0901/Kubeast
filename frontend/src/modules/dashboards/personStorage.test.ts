import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const me = vi.hoisted(() => ({ id: '' }))
vi.mock('@/services/api/client', () => ({ client: { get: async () => ({ data: { id: me.id } }) } }))

import { loadRecent, saveRecent } from './timeRange'
import { browserStorage, loadHistory, recordRunInBrowser } from './explore/history'
import { readSavedSearches, writeSavedSearches } from '@/components/search/savedSearchStore'
import { readWidths, widthsKeyOf, writeWidths } from './panels/tableLayout'
import { authApi } from '@/services/api/auth'
import { lastTabPerson } from '@/services/personStorage'
import { logoutSession } from '@/services/auth'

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

const local = memory()
vi.stubGlobal('localStorage', local)
vi.stubGlobal('window', { localStorage: local, sessionStorage: memory() })
vi.stubGlobal('fetch', async () => ({ ok: true }))
afterAll(() => vi.unstubAllGlobals())

const signIn = async (id: string) => {
  me.id = id
  await authApi.me()
}
const scope = { store: 'loki', cluster: 'c1', source: '' } as const
const queries = () => loadHistory(browserStorage()).map((e) => e.query)
const range = { from: 'now-3d', to: 'now-1d' }

beforeEach(async () => {
  await logoutSession({ asked: true })
  for (const k of Object.keys(local.data)) delete local.data[k]
})

describe('what a person typed stays theirs in a shared browser', () => {
  it('is not shown after the sign-out nor to the next person, and is there again for the same person', async () => {
    await signIn('a')
    recordRunInBrowser(scope, '{app="mine"}', 1)
    saveRecent([range])
    expect(queries()).toEqual(['{app="mine"}'])
    expect(loadRecent()).toEqual([range])

    await logoutSession({ asked: true })
    expect(queries()).toEqual([])
    expect(loadRecent()).toEqual([])

    await signIn('b')
    expect(queries()).toEqual([])
    expect(loadRecent()).toEqual([])

    await logoutSession({ asked: false })
    await signIn('a')
    expect(queries()).toEqual(['{app="mine"}'])
    expect(loadRecent()).toEqual([range])
  })

  it('leaves the tab saying whose it was when a session only ended, and nobody\'s after a sign-out the person asked for', async () => {
    await signIn('a')
    await logoutSession({ asked: false })
    expect(lastTabPerson()).toBe('a')
    await signIn('a')
    await logoutSession({ asked: true })
    expect(lastTabPerson()).toBe('')
  })

  it('is out of reach of a tab another tab signed out of, or signed someone else in from', async () => {
    await signIn('a')
    recordRunInBrowser(scope, '{app="mine"}', 1)
    const before = { ...local.data }
    for (const mark of [null, 'b']) {
      // what the other tab does to the storage the two share
      if (mark === null) delete local.data['kubeast:person']
      else local.data['kubeast:person'] = mark
      expect(queries()).toEqual([])
      recordRunInBrowser(scope, '{app="late"}', 2)
      saveRecent([range])
      expect(Object.keys(local.data).filter((k) => k !== 'kubeast:person').sort()).toEqual(Object.keys(before).filter((k) => k !== 'kubeast:person').sort())
    }
  })

  it('keeps a table\'s dragged widths, whose key names the panel and its columns, under the person', async () => {
    local.data['kubeast.table.widths:Payments:customer|amount'] = '{}'
    await signIn('a')
    expect(local.data['kubeast.table.widths:Payments:customer|amount']).toBeUndefined()
    const key = widthsKeyOf('Payments', ['customer', 'amount'])
    writeWidths(key, { customer: 200 })
    expect(readWidths(key)).toEqual({ customer: 200 })
    expect(Object.keys(local.data).filter((k) => k.includes('Payments'))).toEqual([`${key}:a`])

    await logoutSession({ asked: true })
    expect(readWidths(key)).toEqual({})
    await signIn('b')
    expect(readWidths(key)).toEqual({})
    await signIn('a')
    writeWidths(key, {})
    expect(Object.keys(local.data).filter((k) => k.includes('Payments'))).toEqual([])
  })

  it('removes the values kept without a person, whose they are not being known', async () => {
    const old = [
      'kubeast.dashboards.styleClipboard', 'kubeast.dashboards.stylePresets', 'kubeast.dashboards.panelClipboard', 'kubeast.dashboards.recentRanges',
      'kubeast.dashboards.traceFunnels', 'kubeast.dashboards.profileFilters', 'kubeast.explore.history.v1',
    ]
    for (const k of old) local.data[k] = '[]'
    local.data['kubeast.colorMode'] = 'dark'
    await signIn('a')
    expect(old.filter((k) => k in local.data)).toEqual([])
    expect(local.data['kubeast.colorMode']).toBe('dark')
  })

  const search = (name: string, query: string) => ({ id: query, name, query, resources: ['pods'], namespace: 'team-a', createdAt: 1 })

  it('gives the saved searches of an earlier version to the first person read after the upgrade, and to nobody after', async () => {
    const saved = [search('mine', 'name:web'), search('other', 'name:db')]
    local.data['advanced-search-saved'] = JSON.stringify(saved)
    await signIn('a')
    expect(local.data['advanced-search-saved']).toBeUndefined()
    expect(readSavedSearches()).toEqual(saved)

    await logoutSession({ asked: true })
    expect(readSavedSearches()).toEqual([])
    await signIn('b')
    expect(readSavedSearches()).toEqual([])
    await signIn('a')
    expect(readSavedSearches()).toEqual(saved)
  })

  it('merges them into what the person already has, whose entry of a name stays', async () => {
    await signIn('a')
    writeSavedSearches([search('mine', 'name:new')])
    local.data['advanced-search-saved'] = JSON.stringify([search('mine', 'name:old'), search('other', 'name:db')])
    await signIn('a')
    expect(readSavedSearches().map((s) => [s.name, s.query])).toEqual([['mine', 'name:new'], ['other', 'name:db']])
    expect(local.data['advanced-search-saved']).toBeUndefined()
  })

  it('keeps the old key while the store takes no write', async () => {
    const old = JSON.stringify([search('mine', 'name:web')])
    local.data['advanced-search-saved'] = old
    const set = local.setItem
    local.setItem = (k, v) => {
      if (k.startsWith('advanced-search-saved:')) throw new Error('full')
      set(k, v)
    }
    try {
      await signIn('a')
    } finally {
      local.setItem = set
    }
    expect(local.data['advanced-search-saved']).toBe(old)
  })
})
