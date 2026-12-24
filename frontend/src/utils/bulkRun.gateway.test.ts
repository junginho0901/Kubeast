import { describe, expect, it } from 'vitest'
import { classifyFailure } from './bulkRun'

const http = (status: number) => ({ response: { status, data: { detail: 'x' } }, message: `status ${status}` })

describe('a gateway that gave up', () => {
  it('502 and 504 say nothing of whether the server did it: no answer, not a failure, and nothing stops', () => {
    for (const status of [502, 504]) {
      const f = classifyFailure(http(status))
      expect(f.state).toBe('noAnswer')
      expect(f.stop).toBe(false)
    }
  })

  it('401 and 503 still stop the rest, and a 500 is that row\'s failure', () => {
    expect(classifyFailure(http(401)).stop).toBe(true)
    expect(classifyFailure(http(503)).stop).toBe(true)
    expect(classifyFailure(http(500))).toMatchObject({ state: 'failed', stop: false })
  })
})
