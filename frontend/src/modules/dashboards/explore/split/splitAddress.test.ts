import { describe, expect, it } from 'vitest'
import { paneRange, readSplit, readsOf, writeSplit, type SplitState } from './splitAddress'

const PAGE = { from: 'now-1h', to: 'now' }

describe('the second pane in the address', () => {
  it('is none until the address asks for it', () => {
    expect(readSplit(new URLSearchParams('store=prometheus&expr=up'), PAGE)).toBeNull()
    expect(readSplit(new URLSearchParams('split=0'), PAGE)).toBeNull()
  })

  it('reads linked by default, and takes the first pane range', () => {
    const s = readSplit(new URLSearchParams('split=1&split_store=loki&split_expr=%7Bpod%3D%22a%22%7D&split_from=1&split_to=2'), PAGE)
    expect(s).toMatchObject({ store: 'loki', expr: '{pod="a"}', linked: true, from: 'now-1h', to: 'now' })
    expect(paneRange(s as SplitState, { from: '5', to: '6' })).toEqual({ from: '5', to: '6' })
  })

  it('keeps its own range once unlinked', () => {
    const s = readSplit(new URLSearchParams('split=1&split_unlinked=1&split_from=1&split_to=2'), PAGE) as SplitState
    expect(s.linked).toBe(false)
    expect(paneRange(s, { from: '5', to: '6' })).toEqual({ from: '1', to: '2' })
  })

  it('falls back to Prometheus for a store it does not know', () => {
    expect(readSplit(new URLSearchParams('split=1&split_store=elastic'), PAGE)?.store).toBe('prometheus')
  })

  it('writes and removes only its own keys', () => {
    const p = new URLSearchParams('store=loki&expr=x&from=1&to=2')
    writeSplit(p, { store: 'tempo', expr: '{ }', kind: 'table', linked: false, from: '3', to: '4' })
    expect(readSplit(p, PAGE)).toMatchObject({ store: 'tempo', kind: 'table', linked: false, from: '3', to: '4' })
    expect(p.get('expr')).toBe('x')
    writeSplit(p, null)
    expect(p.toString()).toBe('store=loki&expr=x&from=1&to=2')
  })

  it('counts one read per pane that holds a run, so two panes read two, within the six at once', () => {
    expect(readsOf(true, false)).toBe(1)
    expect(readsOf(true, true)).toBe(2)
    expect(readsOf(false, false)).toBe(0)
  })
})
