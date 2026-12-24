import { describe, expect, it } from 'vitest'

import { rangeFromParams } from './timeRange'

const own = { from: 'now-6h', to: 'now' }
const of = (q: string) => rangeFromParams(new URLSearchParams(q), own)

describe('rangeFromParams', () => {
  it('uses from and to as they are', () => {
    expect(of('from=now-1h&to=now-5m')).toEqual({ from: 'now-1h', to: 'now-5m' })
  })

  it('falls back to the dashboard range', () => {
    expect(of('')).toEqual(own)
  })

  it('reads time and time.window as a centre and a width in milliseconds', () => {
    expect(of('time=1700000000000&time.window=600000')).toEqual({ from: '1699999700000', to: '1700000300000' })
  })

  it('reads a width written as steps', () => {
    expect(of('time=1700000000000&time.window=1h30m')).toEqual({ from: '1699997300000', to: '1700002700000' })
  })

  it('leaves a window with no centre, or one that is not a width, alone', () => {
    expect(of('time.window=1h')).toEqual(own)
    expect(of('time=1700000000000&time.window=abc')).toEqual(own)
    expect(of('time=1700000000000&time.window=0')).toEqual(own)
  })

  it('lets from and to beside them win', () => {
    expect(of('from=now-1h&time=1700000000000&time.window=1h')).toEqual({ from: 'now-1h', to: 'now' })
  })
})
