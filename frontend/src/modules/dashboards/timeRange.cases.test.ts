// The cases ai-service's dashboard tools are held to as well (tests/test_dashboard_time.py): the AI reads the range the
// screen draws.
import { describe, expect, it } from 'vitest'

import cases from './timeRange.cases.json'
import type { Panel } from './model'
import { panelTime } from './timeCompare'
import { resolveSpecRange } from './timeRange'

describe('the time cases shared with ai-service', () => {
  it('reads each dashboard range as recorded', () => {
    for (const c of cases.range) {
      const spec = c.spec as { time: { from: string; to: string }; timezone: string; weekStart?: string; fiscalYearStartMonth?: number; nowDelay?: string }
      const got = resolveSpecRange(spec.time, c.now, spec.timezone, spec)
      expect(got ? [got.fromMs, got.toMs] : null, JSON.stringify(spec)).toEqual(c.want)
    }
  })

  it('reads each panel time as recorded', () => {
    for (const c of cases.panel) {
      const got = panelTime({ ext: c.ext } as unknown as Panel, c.dash[0], c.dash[1], 'utc')
      expect([Math.floor(got.fromMs), Math.floor(got.toMs)], JSON.stringify(c.ext)).toEqual(c.want)
    }
  })
})
