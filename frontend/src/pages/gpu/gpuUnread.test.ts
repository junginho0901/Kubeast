import { describe, expect, it } from 'vitest'
import { devicePluginState } from './gpuNumbers'

// What the server could not read is its own state.
describe('unread is not absent', () => {
  it('a plugin that could not be read is not "missing"', () => {
    expect(devicePluginState({ vendor: 'NVIDIA', found: false, unread: true })).toBe('unread')
    expect(devicePluginState({ vendor: 'NVIDIA', found: false })).toBe('missing')
  })
})
