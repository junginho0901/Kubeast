import { describe, expect, it } from 'vitest'

import { namespaceCardCounts } from './namespaceHelpers'

describe('the cards of the Namespaces screen', () => {
  it('count the namespaces whose state could not be read, so the cards add up', () => {
    expect(namespaceCardCounts([{ status: 'Active' }, { status: 'Unreadable' }, { status: 'Terminating' }])).toEqual({ total: 3, active: 1, terminating: 1, unreadable: 1 })
  })
})
