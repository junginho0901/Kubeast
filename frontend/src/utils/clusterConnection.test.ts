import { describe, expect, it } from 'vitest'
import { connectionState } from './clusterHealth'

describe('the connection line', () => {
  const of = (over: Partial<Parameters<typeof connectionState>[0]>) => connectionState({ serverDown: false, listed: true, listFailed: false, health: 'healthy', ...over })

  it('is not green while the server does not answer, whatever health is stored', () => {
    expect(of({ serverDown: true })).toBe('disconnected')
    expect(of({ serverDown: true, listed: false })).toBe('disconnected')
  })

  it('is the selected cluster\'s stored health once the server answers', () => {
    expect(of({})).toBe('connected')
    expect(of({ health: 'unreachable' })).toBe('disconnected')
    expect(of({ health: 'unknown' })).toBe('unknown')
    expect(of({ listed: false })).toBe('checking')
    expect(of({ listFailed: true })).toBe('unknown')
  })
})
