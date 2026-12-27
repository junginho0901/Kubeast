import { describe, expect, it, vi } from 'vitest'

import { runAnswer, type AnswerRunPage } from './useAnswerRun'

// The one run of a query the AI wrote: each thing that stops it leaves the store unread.

interface Ran { expr: string; store: 'prometheus'; source: string; cluster: string; namespace: string; from: string; to: string; fromMs: number; toMs: number }
const RAN: Ran = { expr: 'up', store: 'prometheus', source: '', cluster: 'c1', namespace: '', from: 'now-1h', to: 'now', fromMs: 0, toMs: 3600_000 }

function page(over: Partial<AnswerRunPage<Ran>> = {}) {
  const run = vi.fn()
  const setRange = vi.fn()
  const restore = vi.fn()
  const p: AnswerRunPage<Ran> = {
    store: 'prometheus', source: '', cluster: 'c1', namespace: '', range: { from: 'now-1h', to: 'now' }, zone: '', visible: true,
    refuses: () => null, ran: RAN, read: { result: null }, requests: [{ kind: 'prometheus', refId: 'A', step: 15, instant: false } as never], resultWidth: 1000,
    run, setRange, restore, ...over,
  }
  return { p, run, setRange, restore }
}

const axios = (status: number) => ({ response: { status } })

describe('the run of a query the AI wrote', () => {
  it('reads once when nothing stops it, and Undo puts the run before back', () => {
    const s = page()
    const ran = runAnswer(s.p, 'sum(up)')
    expect(ran.block).toBeNull()
    expect(s.run.mock.calls).toEqual([['sum(up)', {}]])
    ran.undo()
    expect(s.restore).toHaveBeenCalledWith(RAN, { from: 'now-1h', to: 'now' })
  })

  it.each([
    ['a store that cannot be read', { refuses: () => 'store' as const }, 'store'],
    ['a metrics query on Jaeger', { refuses: () => 'jaeger' as const }, 'jaeger'],
    ['a hidden tab', { visible: false }, 'hidden'],
    ['a heavy read on screen', { read: { result: { frames: [], costs: [{ refId: 'A', ms: 60_000, points: 1, series: 1 }] } as never } }, 'heavy'],
    ['a read that met the limit', { read: { result: null, error: axios(422) } }, 'limit'],
    ['a read that ran out of time', { read: { result: null, error: { code: 'ECONNABORTED' } } }, 'limit'],
    ['a size called heavy', { resultWidth: 1000, requests: [{ kind: 'prometheus', refId: 'A', step: 1, instant: false } as never], ran: { ...RAN, fromMs: 0, toMs: 30 * 86400_000 } }, 'heavy'],
  ])('reads nothing with %s', (_, over, block) => {
    const s = page(over)
    expect(runAnswer(s.p, 'sum(up)').block).toBe(block)
    expect(s.run).not.toHaveBeenCalled()
  })

  it('does not read the query already on screen again', () => {
    const s = page()
    expect(runAnswer(s.p, 'up').block).toBe('same')
    expect(s.run).not.toHaveBeenCalled()
  })

  it('sets a longer range the answer asks for and reads nothing; Undo sets the one before', () => {
    const s = page()
    const ran = runAnswer(s.p, 'sum(up)', { from: 'now-7d', to: 'now' })
    expect(ran.block).toBe('wider')
    expect(s.run).not.toHaveBeenCalled()
    expect(s.setRange).toHaveBeenCalledWith({ from: 'now-7d', to: 'now' })
    ran.undo()
    expect(s.setRange).toHaveBeenLastCalledWith({ from: 'now-1h', to: 'now' })
  })

  it('reads a shorter range the answer asks for, once, with that range', () => {
    const s = page()
    expect(runAnswer(s.p, 'sum(up)', { from: 'now-15m', to: 'now' }).block).toBeNull()
    expect(s.run.mock.calls).toEqual([['sum(up)', { from: 'now-15m', to: 'now' }]])
    expect(s.setRange).not.toHaveBeenCalled()
  })
})
