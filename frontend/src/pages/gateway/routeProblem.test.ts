import { describe, expect, it } from 'vitest'
import { routeHasProblem } from './routeProblem'

describe('a route the chat is told has a problem', () => {
  it('is one not accepted, unresolved or partially invalid', () => {
    expect(routeHasProblem({ accepted: true, resolved_refs: true, status: 'PartiallyInvalid' })).toBe(true)
    expect(routeHasProblem({ accepted: false, resolved_refs: true, status: 'Accepted=False' })).toBe(true)
    expect(routeHasProblem({ accepted: true, resolved_refs: false, status: 'ResolvedRefs=False' })).toBe(true)
    expect(routeHasProblem({ accepted: true, resolved_refs: true, status: 'Accepted' })).toBe(false)
  })
})
