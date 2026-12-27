import { afterEach, describe, expect, it, vi } from 'vitest'

import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { ViewScreen } from './viewActions'

// An answer none of whose changes went in keeps no sentence that says one did.

const post = vi.hoisted(() => vi.fn())
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('./postAssist', async (importOriginal) => ({ ...(await importOriginal<typeof import('./postAssist')>()), postAssist: post }))

import { useViewActions } from './useViewActions'

const screen: ViewScreen = {
  filters: [{ key: 'namespace', operator: '=', value: 'api' }],
  base: [],
  targets: [{ name: 'env', label: 'env', options: ['prod', 'dev'], value: ['prod'], fallback: ['prod'], multi: false, cut: false }],
}
const SAID = 'I took the filter off.'

async function answered(actions: unknown[], dropped: unknown[] = []) {
  post.mockResolvedValue({ say: SAID, actions, dropped, ask: [] })
  const draw = () => fakeRender(() => useViewActions({ cluster: 'c', dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, screen, apply: () => {} }))
  await draw().run('show all')
  return draw()
}

afterEach(() => fakeUnmount())

describe('the sentence of a view answer', () => {
  const nothing = (a: { say: string; notices: { id: string }[] }) => {
    expect(a.say).toBe('')
    expect(a.notices.filter((n) => n.id === 'nothing_changed')).toHaveLength(1)
  }
  it('is not shown where the server dropped every change', async () => nothing(await answered([], [{ id: 'remove_filter', reason: 'unknown_filter' }])))
  it('is not shown where the screen refused every change', async () => nothing(await answered([{ id: 'set_variable', args: { name: 'env', value: 'nowhere' } }])))
  it('stays where a part of the changes went in', async () => {
    const a = await answered([{ id: 'set_variable', args: { name: 'env', value: 'dev' } }], [{ id: 'remove_filter', reason: 'unknown_filter' }])
    expect(a.say).toBe(SAID)
    expect(a.notices.some((n) => n.id === 'nothing_changed')).toBe(false)
  })
  it('stays where there was nothing to change', async () => {
    expect((await answered([{ id: 'set_variable', args: { name: 'env', value: 'prod' } }])).say).toBe(SAID)
  })
})
