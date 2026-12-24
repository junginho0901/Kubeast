import { describe, expect, it } from 'vitest'
import { LayoutCache, layoutKey, layoutOnce, type Placement } from './layoutCache'

const placement = (x = 0): Placement => ({ positions: { a: { x, y: 0 } }, parents: {}, groups: [], routes: {} })

describe('layout cache', () => {
  it('lays a structure out once and answers the second time from memory', async () => {
    const cache = new LayoutCache()
    let calls = 0
    const compute = async () => { calls++; return placement() }
    const key = layoutKey('c1', ['a', 'b'])
    expect((await layoutOnce(cache, key, compute)).cached).toBe(false)
    expect((await layoutOnce(cache, key, compute)).cached).toBe(true)
    expect(calls).toBe(1)
    expect((await layoutOnce(cache, layoutKey('c1', ['a', 'b', 'c']), compute)).cached).toBe(false)
    expect(calls).toBe(2)
  })

  it('keeps a key apart by cluster and by structure', () => {
    expect(layoutKey('c1', ['a'])).not.toBe(layoutKey('c2', ['a']))
    expect(layoutKey('c1', ['a', 'b'])).not.toBe(layoutKey('c1', ['ab']))
    expect(layoutKey('c1', ['a', 'b'])).toBe(layoutKey('c1', ['a', 'b']))
  })

  it('drops the least recently used at the eleventh', () => {
    const cache = new LayoutCache(10)
    for (let i = 0; i < 10; i++) cache.set(`k${i}`, placement(i))
    cache.get('k0')
    cache.set('k10', placement(10))
    expect(cache.size).toBe(10)
    expect(cache.get('k0')).toBeDefined()
    expect(cache.get('k1')).toBeUndefined()
  })

  it('without the use of the first, the eleventh pushes it out', () => {
    const cache = new LayoutCache(10)
    for (let i = 0; i < 11; i++) cache.set(`k${i}`, placement(i))
    expect(cache.get('k0')).toBeUndefined()
    expect(cache.get('k10')).toBeDefined()
  })

  it('keeps where boxes were dragged to, until the layout is reset or the structure changes', () => {
    const cache = new LayoutCache()
    cache.set('k', placement())
    cache.setMoved('k', 'a', { x: 5, y: 6 })
    cache.setMoved('k', 'b', { x: 1, y: 2 })
    expect(cache.movedOf('k')).toEqual({ a: { x: 5, y: 6 }, b: { x: 1, y: 2 } })
    cache.resetMoved('k')
    expect(cache.movedOf('k')).toEqual({})
    cache.setMoved('k', 'a', { x: 5, y: 6 })
    cache.set('k2', placement())
    expect(cache.movedOf('k2')).toEqual({})
    cache.set('k', placement(9))
    expect(cache.movedOf('k'), 'a layout made anew has no dragged boxes').toEqual({})
  })

  it('forgets other clusters, and everything on clear', () => {
    const cache = new LayoutCache()
    cache.set(layoutKey('c1', ['a']), placement())
    cache.set(layoutKey('c2', ['a']), placement())
    cache.keepCluster('c2')
    expect(cache.size).toBe(1)
    cache.clear()
    expect(cache.size).toBe(0)
  })
})
