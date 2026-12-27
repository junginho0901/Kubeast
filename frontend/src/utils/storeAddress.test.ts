import { describe, expect, it } from 'vitest'
import CASES from './storeAddress.cases.json'
import { authWouldMove, sameStoreOrigin } from './storeAddress'

describe('the address rule of a stored header', () => {
  it('answers the cases the servers answer', () => {
    for (const c of CASES) expect(sameStoreOrigin(c.old, c.new), c.name).toBe(c.same)
  })

  it('moves only a stored header to a named, different address', () => {
    expect(authWouldMove('http://a:9090', 'http://b:9090', true)).toBe(true)
    expect(authWouldMove('', 'http://a:9090', true)).toBe(true)
    expect(authWouldMove('http://a:9090', '', true)).toBe(false)
    expect(authWouldMove('http://a:9090', ' http://a:9090/x ', true)).toBe(false)
    expect(authWouldMove('http://a:9090', 'http://b:9090', false)).toBe(false)
  })
})
