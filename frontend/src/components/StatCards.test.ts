import { describe, expect, it } from 'vitest'

import { stateOf, withState } from './statState'

describe('the state of a list in the address', () => {
  it('reads ?state= only when it is one the screen has', () => {
    const valid = ['healthy', 'degraded', 'unavailable']
    expect(stateOf('degraded', valid)).toBe('degraded')
    expect(stateOf('deleted', valid)).toBeNull()
    expect(stateOf(null, valid)).toBeNull()
    expect(stateOf('', valid)).toBeNull()
  })

  it('sets and drops it and keeps the other parameters', () => {
    const at = new URLSearchParams('cluster=self&namespace=a,b')
    expect(withState(at, 'healthy').toString()).toBe('cluster=self&namespace=a%2Cb&state=healthy')
    expect(withState(new URLSearchParams('state=healthy&cluster=self'), null).toString()).toBe('cluster=self')
    expect(at.has('state')).toBe(false)
  })
})
