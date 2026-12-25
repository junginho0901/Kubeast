import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ deletePod: vi.fn(async () => {}), evictPod: vi.fn(async () => {}) }))
vi.mock('@/services/api', () => ({ api }))

import { seenState, allowedMode, createdSecondsOf, graceIsOver, hasNoController, podReplacedOf, removalShut, isTerminating, pdbBlockOf, podRemovalModes, refusalOf, removePod } from './podRemoval'

beforeEach(() => { api.deletePod.mockClear(); api.evictPod.mockClear() })

describe('the ways a pod is removed', () => {
  it('Force delete is offered to a pod stuck Terminating and to no other, Evict to the others', () => {
    expect(podRemovalModes(true)).toEqual(['delete', 'force'])
    expect(podRemovalModes(false)).toEqual(['delete', 'evict'])
    expect(allowedMode('force', false)).toBe('delete')
    expect(allowedMode('evict', true)).toBe('delete')
    expect(allowedMode('force', true)).toBe('force')
    expect(allowedMode('evict', false)).toBe('evict')
  })

  it('Force delete waits for the pod\'s deletion time: while its grace period runs only Delete is offered', () => {
    const now = Date.parse('2026-12-20T10:00:00Z')
    expect(graceIsOver('2026-12-20T10:00:20Z', now)).toBe(false)
    expect(graceIsOver('2026-12-20T09:59:59Z', now)).toBe(true)
    expect(graceIsOver(undefined, now)).toBe(true)
    expect(podRemovalModes(true, false)).toEqual(['delete'])
    expect(podRemovalModes(true, true)).toEqual(['delete', 'force'])
    expect(allowedMode('force', true, false)).toBe('delete')
  })

  it('an Evict the caller may not make stays the chosen way and is shut; it never turns into Delete by itself', () => {
    expect(allowedMode('evict', false)).toBe('evict')
    expect(removalShut('evict', true)).toBe(true)
    expect(removalShut('evict', false)).toBe(false)
    expect(removalShut('delete', true)).toBe(false)
    expect(removalShut('force', true)).toBe(false)
  })

  it('a pod is Terminating by its row or by its deletion time', () => {
    expect(isTerminating('Terminating')).toBe(true)
    expect(isTerminating('Running', '2026-12-19T00:00:00Z')).toBe(true)
    expect(isTerminating('Running', undefined)).toBe(false)
    expect(isTerminating('Running', '')).toBe(false)
  })

  it('nothing creates a pod that has no controller among its owners', () => {
    expect(hasNoController([])).toBe(true)
    expect(hasNoController(undefined)).toBe(true)
    expect(hasNoController([{ controller: false }])).toBe(true)
    expect(hasNoController([{ controller: true }])).toBe(false)
    expect(hasNoController([{ controller: null }])).toBe(false)
  })

  it('each way asks the server for its own call', async () => {
    await removePod('evict', 'shop', 'web-1')
    expect(api.evictPod).toHaveBeenCalledWith('shop', 'web-1', undefined, undefined)
    expect(api.deletePod).not.toHaveBeenCalled()
    await removePod('delete', 'shop', 'web-1')
    expect(api.deletePod).toHaveBeenLastCalledWith('shop', 'web-1', false, undefined, undefined)
    await removePod('force', 'shop', 'web-1')
    expect(api.deletePod).toHaveBeenLastCalledWith('shop', 'web-1', true, undefined, undefined)
  })

  it('each way names the pod that was shown, so a pod of the same name made since is not removed', async () => {
    await removePod('evict', 'shop', 'web-1', 1797674400, 'c1')
    expect(api.evictPod).toHaveBeenLastCalledWith('shop', 'web-1', 1797674400, 'c1')
    await removePod('delete', 'shop', 'web-1', 1797674400, 'c1')
    expect(api.deletePod).toHaveBeenLastCalledWith('shop', 'web-1', false, 1797674400, 'c1')
    await removePod('force', 'shop', 'web-1', 1797674400, 'c1')
    expect(api.deletePod).toHaveBeenLastCalledWith('shop', 'web-1', true, 1797674400, 'c1')
  })

  it('a creation time is read as unix seconds, and an unreadable one names no pod', () => {
    expect(createdSecondsOf('2026-12-19T10:00:00Z')).toBe(1797674400)
    expect(createdSecondsOf('')).toBeUndefined()
    expect(createdSecondsOf(undefined)).toBeUndefined()
    expect(createdSecondsOf('not a time')).toBeUndefined()
  })

  it('the refusal of a replaced pod is a 409 with the server words', () => {
    expect(podReplacedOf({ response: { status: 409, data: { detail: 'This pod was replaced after you chose it' } } })).toBe(true)
    expect(podReplacedOf({ response: { status: 409, data: { detail: 'Force delete is only for a pod that is Terminating' } } })).toBe(false)
    expect(podReplacedOf(new Error('x'))).toBe(false)
  })

  it('an Evict a budget refuses throws and nothing else is asked', async () => {
    const refusal = { response: { status: 409, data: { detail: 'blocked', code: 'pdb_blocked' } } }
    api.evictPod.mockRejectedValueOnce(refusal as never)
    await expect(removePod('evict', 'shop', 'web-1')).rejects.toBe(refusal)
    expect(api.deletePod).not.toHaveBeenCalled()
  })
})

describe('what a failed Evict says', () => {
  it('a budget is a 409 with its code; the same status without it is not', () => {
    expect(pdbBlockOf({ response: { status: 409, data: { detail: 'The disruption budget web-pdb needs 2 healthy pods and has 2 currently', code: 'pdb_blocked', pdb: 'web-pdb' } } }))
      .toEqual({ message: 'The disruption budget web-pdb needs 2 healthy pods and has 2 currently', pdb: 'web-pdb' })
    expect(pdbBlockOf({ response: { status: 409, data: { detail: 'conflict' } } })).toBeNull()
    expect(pdbBlockOf({ response: { status: 429, data: { code: 'pdb_blocked' } } })).toBeNull()
    expect(pdbBlockOf(new Error('Network Error'))).toBeNull()
  })

  it('a refusal of the caller is a 403 with the cluster\'s words', () => {
    expect(refusalOf({ response: { status: 403, data: { detail: 'cannot create resource "pods/eviction"' } } })).toBe('cannot create resource "pods/eviction"')
    expect(refusalOf({ response: { status: 500, data: { detail: 'x' } } })).toBeNull()
  })
})

describe('whether the window knows the pod it was opened on', () => {
  it('knows it by its creation time; reading is not unknown, and a read that failed is unknown', () => {
    expect(seenState(1797674400, true)).toBe('known')
    expect(seenState(undefined, true)).toBe('reading')
    expect(seenState(undefined, false)).toBe('unknown')
  })
})
