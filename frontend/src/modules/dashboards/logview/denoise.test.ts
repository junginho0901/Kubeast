import { describe, expect, it } from 'vitest'

import { denoise, type LogPattern } from './patterns'

const p = (pattern: string, count: number, level?: string): LogPattern => ({ pattern, count, first: '2026-12-11T10:00:00Z', last: '2026-12-11T10:05:00Z', ...(level ? { level } : {}) })

describe('hiding common patterns', () => {
  it('drops the patterns holding a twentieth or more of the lines, but keeps errors and warnings however common', () => {
    const list = [p('GET <_> 200', 900), p('level=error db <_> failed', 500), p('cache refreshed', 400, 'warn'), p('rare thing <_>', 3), p('another rare <_>', 2)]
    expect(denoise(list).map((x) => x.pattern)).toEqual(['level=error db <_> failed', 'cache refreshed', 'rare thing <_>', 'another rare <_>'])
  })

  it('keeps every pattern when none is common, and an empty list as it is', () => {
    const even = Array.from({ length: 30 }, (_, i) => p(`shape ${i}`, 10))
    expect(denoise(even)).toHaveLength(30)
    expect(denoise([])).toEqual([])
  })
})
