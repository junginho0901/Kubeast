import { describe, expect, it } from 'vitest'

import { patternsMore } from './patterns'
import { atEnd, mergeTail, pausesFollow, pushTail, resumesFollow, TAIL_KEPT, type TailState } from './tail'

describe('the tail follows only while it is at the end', () => {
  it('is at the end within the slack and off it past that', () => {
    expect(atEnd({ scrollTop: 100, scrollHeight: 300, clientHeight: 200 })).toBe(true)
    expect(atEnd({ scrollTop: 80, scrollHeight: 300, clientHeight: 200 })).toBe(true)
    expect(atEnd({ scrollTop: 50, scrollHeight: 300, clientHeight: 200 })).toBe(false)
  })
})

describe('stopping the follow', () => {
  it('stops only on a person\'s input, never on a scroll event', () => {
    expect(pausesFollow({ kind: 'wheel', deltaY: -3 })).toBe(true)
    expect(pausesFollow({ kind: 'wheel', deltaY: 3 })).toBe(false)
    expect(pausesFollow({ kind: 'key', key: 'PageUp' })).toBe(true)
    expect(pausesFollow({ kind: 'key', key: 'a' })).toBe(false)
    expect(pausesFollow({ kind: 'touch' })).toBe(true)
    expect(pausesFollow({ kind: 'bar' })).toBe(true)
  })
  it('keeps the shown lines still and holds new ones back while stopped, up to the cap', () => {
    let s: TailState = { lines: [], pending: [], dropped: 0 }
    for (let i = 0; i < 2000; i++) s = pushTail(s, `a${i}`, false) // a fast inflow follows, nothing stops it
    expect(s.lines).toHaveLength(TAIL_KEPT)
    expect(s.pending).toHaveLength(0)
    const shown = s.lines
    for (let i = 0; i < 700; i++) s = pushTail(s, `b${i}`, true)
    expect(s.lines).toBe(shown)
    expect(s.pending).toHaveLength(TAIL_KEPT)
    expect(s.dropped).toBe(200) // 700 held, 500 kept: the older 200 are counted as dropped
    const merged = mergeTail(s.lines, s.pending)
    expect(merged).toHaveLength(TAIL_KEPT)
    expect(merged[TAIL_KEPT - 1]).toBe('b699')
  })
})

describe('starting the follow again', () => {
  it('only a push down starts it, so a small trackpad push up inside the slack does not', () => {
    expect(resumesFollow({ kind: 'wheel', deltaY: 4 })).toBe(true)
    expect(resumesFollow({ kind: 'wheel', deltaY: -4 })).toBe(false)
    expect(resumesFollow({ kind: 'key', key: 'End' })).toBe(true)
    expect(resumesFollow({ kind: 'key', key: 'PageUp' })).toBe(false)
    expect(resumesFollow({ kind: 'touch' })).toBe(false)
  })
  it('counts nothing dropped while the held lines fit', () => {
    let s: TailState = { lines: [], pending: [], dropped: 0 }
    for (let i = 0; i < TAIL_KEPT; i++) s = pushTail(s, `c${i}`, true)
    expect(s.dropped).toBe(0)
  })
})

describe('the patterns cut note', () => {
  const p = (n: number) => Array.from({ length: n }, (_, i) => ({ pattern: `p${i}`, count: 1, first: '', last: '' }))
  it('gives the whole count only when it is larger than what is shown', () => {
    expect(patternsMore({ patterns: p(50), total: 120 })).toEqual({ count: 50, total: 120 })
    expect(patternsMore({ patterns: p(50), total: 50 })).toBeNull()
    expect(patternsMore({ patterns: p(50), total: undefined as unknown as number })).toBeNull()
  })
})
