import { describe, expect, it } from 'vitest'
import { drainLayer, drainView } from './drainState'

describe('drainView', () => {
  it('keeps polling while the drain runs and shows its pods', () => {
    expect(drainView({ id: 'd', node: 'n1', status: 'pending' })).toEqual({ state: 'pending', ended: false, error: null, cordoned: null, pods: null })
    expect(drainView({ id: 'd', node: 'n1', status: 'draining', pods_total: 4, pods_done: 1 })).toEqual({
      state: 'draining', ended: false, error: null, cordoned: null, pods: { done: 1, total: 4 },
    })
  })

  it('reads an interrupted drain as ended, with the nodes the cluster still has cordoned', () => {
    expect(drainView({ id: 'd', node: 'n1', status: 'interrupted', message: 'the server running this drain stopped', cordoned_nodes: ['n1'] })).toEqual({
      state: 'interrupted', ended: true, error: null, cordoned: ['n1'], pods: null,
    })
    expect(drainView({ id: 'd', node: 'n1', status: 'interrupted', cordoned_nodes: [] }).cordoned).toEqual([])
  })

  it('says nothing of cordons the server did not read', () => {
    expect(drainView({ id: 'd', node: 'n1', status: 'interrupted' }).cordoned).toBeNull()
    expect(drainView({ id: 'd', node: 'n1', status: 'error', message: 'drain incomplete', cordoned_nodes: null }).cordoned).toBeNull()
  })

  it('keeps the reason of a failed drain and its cordoned nodes', () => {
    expect(drainView({ id: 'd', node: 'n1', status: 'error', message: 'drain incomplete: 1 of 3 pods', cordoned_nodes: ['n1'] })).toEqual({
      state: 'error', ended: true, error: 'drain incomplete: 1 of 3 pods', cordoned: ['n1'], pods: null,
    })
    expect(drainView({ id: 'd', node: 'n1', status: 'error' }).error).toBe('Failed')
  })

  describe('what the chat is told of the drain', () => {
    const said = (o: Partial<Parameters<typeof drainLayer>[1]> = {}) => ({ error: null, readError: null, pods: null, cordoned: null, ...o })

    it('says nothing before a drain', () => {
      expect(drainLayer('idle', said())).toBeUndefined()
    })

    it('keeps a failed status read apart from the drain failing', () => {
      expect(drainLayer('draining', said({ readError: 'said 502' }))).toEqual({ state: 'draining', status_read_error: 'said 502' })
      expect(drainLayer('error', said({ error: 'drain incomplete' }))).toEqual({ state: 'error', error: 'drain incomplete' })
      expect(drainLayer('error', said({ error: 'drain incomplete', readError: 'said 502' }))).toEqual({ state: 'error', error: 'drain incomplete' })
    })

    it('gives the pods only while the drain runs, as the banner does', () => {
      const pods = { done: 1, total: 4 }
      expect(drainLayer('draining', said({ pods }))).toEqual({ state: 'draining', pods_done: 1, pods_total: 4 })
      expect(drainLayer('error', said({ error: 'x', pods }))).toEqual({ state: 'error', error: 'x' })
      expect(drainLayer('success', said({ pods }))).toEqual({ state: 'success' })
    })

    it('gives the nodes still cordoned once the drain failed or was interrupted, an empty list included', () => {
      expect(drainLayer('interrupted', said({ cordoned: ['n1'] }))).toEqual({ state: 'interrupted', still_cordoned: ['n1'] })
      expect(drainLayer('error', said({ error: 'x', cordoned: [] }))).toEqual({ state: 'error', error: 'x', still_cordoned: [] })
      expect(drainLayer('interrupted', said())).toEqual({ state: 'interrupted' })
      expect(drainLayer('draining', said({ cordoned: ['n1'] }))).toEqual({ state: 'draining' })
    })
  })

  it('reads a completed drain as ended with nothing more to say', () => {
    expect(drainView({ id: 'd', node: 'n1', status: 'success', cordoned_nodes: ['n1'] })).toEqual({
      state: 'success', ended: true, error: null, cordoned: null, pods: null,
    })
  })
})
