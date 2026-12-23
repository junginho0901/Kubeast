import { describe, expect, it } from 'vitest'

import { filesOpen, withFiles, withoutFiles } from './filesParam'

describe('trace files address', () => {
  it('opens only on 1 and keeps the other parameters', () => {
    expect(filesOpen('?traceFiles=1')).toBe(true)
    expect(filesOpen('?traceFiles=0')).toBe(false)
    expect(filesOpen('')).toBe(false)
    expect(withoutFiles(withFiles('?a=b'))).toBe('?a=b')
    expect(withoutFiles('?traceFiles=1')).toBe('')
  })
})
