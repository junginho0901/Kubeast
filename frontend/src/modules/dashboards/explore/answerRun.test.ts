import { describe, expect, it, vi } from 'vitest'

import { runAnswer, type AnswerRunPage } from './useAnswerRun'

// The one run of a query the AI wrote: each thing that stops it leaves the store unread.

interface Ran { expr: string; store: 'prometheus'; source: string; cluster: string; namespace: string; from: string; to: string; fromMs: number; toMs: number }
const RAN: Ran = { expr: 'up', store: 'prometheus', source: '', cluster: 'c1', namespace: '', from: 'now-1h', to: 'now', fromMs: Date.now() - 3600_000, toMs: Date.now() }

function page(over: Partial<AnswerRunPage<Ran>> = {}) {
  const run = vi.fn()
  const restore = vi.fn()
  const p: AnswerRunPage<Ran> = {
    store: 'prometheus', source: '', cluster: 'c1', namespace: '', range: { from: 'now-1h', to: 'now' }, zone: '', visible: true,
    refuses: () => null, ran: RAN, read: { result: null }, requests: [{ kind: 'prometheus', refId: 'A', step: 15, instant: false } as never], resultWidth: 1000,
    run, restore, ...over,
  }
  return { p, run, restore }
}

const axios = (status: number) => ({ response: { status } })

describe('the run of a query the AI wrote', () => {
  it('reads once when nothing stops it', () => {
    const s = page()
    expect(runAnswer(s.p, 'sum(up)').block).toBeNull()
    expect(s.run.mock.calls).toEqual([['sum(up)', {}]])
  })

  it.each(['held', 'syntax', 'language'] as const)('reads nothing where the caller says the query is %s', (asked) => {
    const s = page()
    expect(runAnswer(s.p, 'sum(up)', undefined, asked).block).toBe(asked)
    expect(s.run).not.toHaveBeenCalled()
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

  it('reads it again once its time has moved on by a minute', () => {
    const s = page({ ran: { ...RAN, fromMs: RAN.fromMs - 120_000, toMs: RAN.toMs - 120_000 } })
    expect(runAnswer(s.p, 'up').block).toBeNull()
    expect(s.run.mock.calls).toEqual([['up', {}]])
  })

  it('reads nothing with a longer range the answer asks for', () => {
    const s = page()
    expect(runAnswer(s.p, 'sum(up)', { from: 'now-7d', to: 'now' }).block).toBe('wider')
    expect(s.run).not.toHaveBeenCalled()
  })

  it('reads a shorter range the answer asks for, once, with that range', () => {
    const s = page()
    expect(runAnswer(s.p, 'sum(up)', { from: 'now-15m', to: 'now' }).block).toBeNull()
    expect(s.run.mock.calls).toEqual([['sum(up)', { from: 'now-15m', to: 'now' }]])
  })
})
