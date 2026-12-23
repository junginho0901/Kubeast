import { describe, expect, it } from 'vitest'
import { rangeLink } from './rangeLink'

const BASE = 'https://k.example/dashboards/d1'
const RANGE = { fromMs: 1000, toMs: 2000 }

describe('rangeLink', () => {
  it('writes a relative range as the two times it is now and drops refresh', () => {
    const url = new URL(rangeLink(BASE, new URLSearchParams('from=now-1h&to=now&refresh=5s&var-ns=a'), RANGE))
    expect(url.searchParams.get('from')).toBe('1000')
    expect(url.searchParams.get('to')).toBe('2000')
    expect(url.searchParams.get('refresh')).toBeNull()
    expect(url.searchParams.get('var-ns')).toBe('a')
  })

  it('names the panel only for a panel link', () => {
    const p = new URLSearchParams('viewPanel=old')
    expect(new URL(rangeLink(BASE, p, RANGE, 'cpu')).searchParams.get('viewPanel')).toBe('cpu')
    expect(new URL(rangeLink(BASE, p, RANGE)).searchParams.get('viewPanel')).toBeNull()
  })

  it('keeps the address range when none is resolved yet', () => {
    const url = new URL(rangeLink(BASE, new URLSearchParams('from=now-1h&to=now'), null))
    expect(url.searchParams.get('from')).toBe('now-1h')
  })
})
