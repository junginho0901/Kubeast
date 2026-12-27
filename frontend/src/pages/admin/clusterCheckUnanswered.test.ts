import { describe, expect, it } from 'vitest'

import { stateView } from './clusterCheckView'

// A store that is there and did not answer is not labelled "Missing".
describe('a check row of a store that did not answer', () => {
  it('has its own word, in the look of a missing one', () => {
    const view = stateView('missing', true)
    expect(view.key).toBe('cluster.check.state.unanswered')
    expect(view.tone).toBe(stateView('missing').tone)
    expect(stateView('ok', true)).toEqual(stateView('ok'))
  })
})
