import { describe, expect, it } from 'vitest'

import { advance, clampInterval, firstId, nextId, placeOf, playAddress, playlistOf } from './playlistPlayer'

/** Plays `steps` moves from the first dashboard, reading the place back from each address as the screen does. */
function walk(ids: string[], steps: number, kiosk = true): string[] {
  const seen = [ids[0]]
  let search = ''
  for (let i = 0; i < steps; i++) {
    const to = advance(ids, seen[seen.length - 1], 'p', false, placeOf(search), kiosk)
    if (!to) break
    search = to.slice(to.indexOf('?'))
    seen.push(to.slice('/dashboards/'.length, to.indexOf('?')))
  }
  return seen
}

describe('a playlist that names a dashboard twice', () => {
  it('goes on through every place of the list, round to the first', () => {
    expect(walk(['a', 'b', 'a', 'c'], 5)).toEqual(['a', 'b', 'a', 'c', 'a', 'b'])
    expect(walk(['a', 'a', 'b'], 4)).toEqual(['a', 'a', 'b', 'a', 'a'])
  })

  it('takes the place from the address only while the dashboard there is the one shown', () => {
    expect(advance(['a', 'b', 'a', 'c'], 'b', 'p', false, 0)).toBe('/dashboards/a?playlist=p&kiosk=1&playlist_at=2')
    expect(placeOf('?playlist_at=x')).toBeUndefined()
  })

  it('keeps a kiosk that was turned off turned off', () => {
    expect(advance(['a', 'b'], 'a', 'p', false, undefined, false)).toBe('/dashboards/b?playlist=p')
    expect(advance(['a', 'b', 'a'], 'a', 'p', false, 0, false)).toBe('/dashboards/b?playlist=p&playlist_at=1')
  })
})

describe('playing a playlist', () => {
  it('keeps the interval inside what the service allows, at 30 seconds at the least', () => {
    expect(clampInterval(5)).toBe(30)
    expect(clampInterval(29.4)).toBe(30)
    expect(clampInterval(45)).toBe(45)
    expect(clampInterval(999999)).toBe(86400)
    expect(clampInterval(Number.NaN)).toBe(30)
  })

  it('reads the playlist the address names', () => {
    expect(playlistOf('?playlist=abc&kiosk=1')).toBe('abc')
    expect(playlistOf('?kiosk=1')).toBeNull()
    expect(playlistOf('?playlist=')).toBeNull()
  })

  it('names the next screen round to the first, in a kiosk', () => {
    expect(nextId(['a', 'b', 'c'], 'a')).toBe('b')
    expect(nextId(['a', 'b', 'c'], 'c')).toBe('a')
    expect(nextId(['a', 'b'], 'gone')).toBe('a')
    expect(nextId([], 'a')).toBeNull()
    expect(firstId(['x', 'y'])).toBe('x')
    expect(firstId([])).toBeNull()
    expect(playAddress('a b', 'p1')).toBe('/dashboards/a%20b?playlist=p1&kiosk=1')
  })

  it('moves only when there is somewhere to go and the page is drawn', () => {
    expect(advance(['a', 'b'], 'a', 'p', false)).toBe('/dashboards/b?playlist=p&kiosk=1')
    expect(advance(['a', 'b'], 'a', 'p', true)).toBeNull()
    expect(advance(['a'], 'a', 'p', false)).toBeNull()
    expect(advance([], 'a', 'p', false)).toBeNull()
  })
})
