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

async function answered(actions: unknown[], dropped: unknown[] = [], loading = false) {
  post.mockResolvedValue({ say: SAID, actions, dropped, ask: [] })
  let reading = false
  const draw = () => fakeRender(() => useViewActions({ cluster: 'c', dashboardId: 'd', time: { from: 'now-1h', to: 'now' }, screen, loading: reading, apply: () => {} }))
  const first = draw()
  if (!loading) await first.run('show all')
  else {
    // the variables start to be read again after the press and are still read when the wait ends
    vi.useFakeTimers()
    const run = first.run('show all')
    reading = true
    draw()
    await vi.advanceTimersByTimeAsync(11_000)
    await run
    vi.useRealTimers()
  }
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
  it('is not shown where the screen was still read when the answer had changes, or had them dropped', async () => {
    for (const [actions, dropped] of [[[{ id: 'set_variable', args: { name: 'env', value: 'dev' } }], []], [[], [{ id: 'remove_filter', reason: 'unknown_filter' }]]]) {
      const a = await answered(actions, dropped, true)
      expect([a.say, a.late]).toEqual(['', true])
      fakeUnmount()
    }
  })
  it('stays where the screen was still read and the answer changed nothing', async () => {
    const a = await answered([], [], true)
    expect([a.say, a.late]).toEqual([SAID, true])
  })
  it('is not shown where only a part of the changes went in, and the screen says so', async () => {
    const env = (value: string) => ({ id: 'set_variable', args: { name: 'env', value } })
    for (const [actions, dropped] of [[[env('dev')], [{ id: 'remove_filter', reason: 'unknown_filter' }]], [[env('dev'), env('nowhere')], []]]) {
      const a = await answered(actions, dropped)
      expect([a.say, a.notices.map((n) => n.id).filter((id) => id.endsWith('_changed') || id === 'part_dropped')]).toEqual(['', ['part_dropped']])
      fakeUnmount()
    }
  })
  it('stays where every change went in', async () => {
    expect((await answered([{ id: 'set_variable', args: { name: 'env', value: 'dev' } }])).say).toBe(SAID)
  })
  it('stays where there was nothing to change', async () => {
    expect((await answered([{ id: 'set_variable', args: { name: 'env', value: 'prod' } }])).say).toBe(SAID)
  })
})
