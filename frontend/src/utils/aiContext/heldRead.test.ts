import { describe, expect, it } from 'vitest'
import { heldRead } from './readFailure'

const err = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })

describe('heldRead', () => {
  it('a read that works shows its data', () => {
    expect(heldRead({ data: [1], isError: false })).toEqual({ data: [1], failure: null, refused: null })
  })
  it('a refusal after an answer was held takes the answer down and says refused', () => {
    const r = heldRead({ data: [1], isError: true, error: err(403, 'no more') })
    expect(r.data).toBeUndefined()
    expect(r.failure).toBeNull()
    expect(r.refused).toEqual({ reason: 'no more' })
  })
  it('another failure after an answer was held keeps it with a failure line', () => {
    const r = heldRead({ data: [1], isError: true, error: err(502, 'down'), errorUpdatedAt: 5000 })
    expect(r.data).toEqual([1])
    expect(r.refused).toBeNull()
    expect(r.failure).toEqual({ reason: 'down', at: new Date(5000).toISOString() })
  })
  it('the failure keeps the time it began', () => {
    expect(heldRead({ data: [1], isError: true, error: err(502, 'down'), errorUpdatedAt: 9000 }, 5000).failure?.at).toBe(new Date(5000).toISOString())
  })
  it('a read that never answered holds nothing and leaves its failure to the screen', () => {
    expect(heldRead({ data: undefined, isError: true, error: err(502, 'down') })).toEqual({ data: undefined, failure: null, refused: null })
  })
})
