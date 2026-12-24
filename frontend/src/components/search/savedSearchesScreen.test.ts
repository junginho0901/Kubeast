import { mount, type Mounted } from '../../testing/renderTest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'

import { holdPerson } from '@/services/personStorage'
import SavedSearches from './SavedSearches'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))

const local: Record<string, string> = {}
Object.assign(window, {
  localStorage: {
    getItem: (k: string) => local[k] ?? null,
    setItem: (k: string, v: string) => { local[k] = v },
    removeItem: (k: string) => { delete local[k] },
    key: (i: number) => Object.keys(local)[i] ?? null,
    get length() { return Object.keys(local).length },
  },
})

const screens: Mounted[] = []
const open = async (query: string) => {
  const m = await mount(createElement(SavedSearches, { query, resources: new Set(['pods']), namespace: '', onLoad: () => {} }))
  screens.push(m)
  return m
}
// the dialog is put on the page itself, so the last screen's click is found there
const save = async (m: Mounted) => {
  await m.click(m.find('saved-search-save'))
  await m.click(m.find('saved-search-confirm'))
}
const names = (id: string) => (JSON.parse(local[`advanced-search-saved:${id}`] ?? '[]') as { name: string }[]).map((s) => s.name)

beforeEach(() => { for (const k of Object.keys(local)) delete local[k] })
afterEach(async () => { for (const m of screens.splice(0)) await m.unmount() })

describe('a save from a screen that was drawn before the list changed', () => {
  it('keeps what another tab of the same person saved since', async () => {
    holdPerson('a')
    const first = await open('name:web')
    const second = await open('name:db')
    await save(first)
    await save(second)
    expect(names('a')).toEqual(['name:db', 'name:web'])
  })

  it('is added to the list of whoever the tab holds now, without what the screen held of the last one', async () => {
    holdPerson('a')
    await save(await open('name:mine'))
    const stale = await open('name:later')
    holdPerson('b')
    await save(stale)
    expect(names('b')).toEqual(['name:later'])
    expect(names('a')).toEqual(['name:mine'])
  })

  it('keeps the first of two searches on the screen when the browser takes no write', async () => {
    holdPerson('a')
    const set = window.localStorage.setItem
    window.localStorage.setItem = (k: string, v: string) => {
      if (k.startsWith('advanced-search-saved:')) throw new Error('full')
      set(k, v)
    }
    try {
      const m = await open('name:web')
      await save(m)
      await save(m)
      expect(m.find('saved-search-count')?.textContent).toBe('2')
      expect(names('a')).toEqual([])
    } finally {
      window.localStorage.setItem = set
    }
  })
})
