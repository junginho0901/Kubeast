import { describe, expect, it } from 'vitest'

import type { ClusterFeatures } from '@/services/api'
import { alertRange, dashboardLinkOn, metricsHref } from '@/utils/dashboardLink'

const on = { prometheus: { enabled: true } } as ClusterFeatures

describe('dashboardLinkOn', () => {
  it('draws the link only with the module on, Prometheus open to the caller and the read key', () => {
    expect(dashboardLinkOn(['console', 'dashboards'], on, true)).toBe(true)
  })

  it('draws nothing with the module off', () => {
    expect(dashboardLinkOn(['console'], on, true)).toBe(false)
    expect(dashboardLinkOn([], on, true)).toBe(false)
  })

  it('draws nothing without a Prometheus, with one closed to a namespace grant, or before the features answer', () => {
    expect(dashboardLinkOn(['dashboards'], { prometheus: { enabled: false } } as ClusterFeatures, true)).toBe(false)
    expect(dashboardLinkOn(['dashboards'], { prometheus: { enabled: true, namespaceLimited: true } } as ClusterFeatures, true)).toBe(false)
    expect(dashboardLinkOn(['dashboards'], undefined, true)).toBe(false)
  })

  it('draws nothing without the key', () => {
    expect(dashboardLinkOn(['dashboards'], on, false)).toBe(false)
  })
})

describe('alertRange and metricsHref', () => {
  const now = Date.parse('2026-01-01T12:00:00Z')

  it('runs from an hour before the start to the resolve time, or now while firing', () => {
    const start = Date.parse('2026-01-01T10:00:00Z')
    expect(alertRange('2026-01-01T10:00:00Z', '2026-01-01T10:30:00Z', now)).toEqual({ from: start - 3600_000, to: Date.parse('2026-01-01T10:30:00Z') })
    expect(alertRange('2026-01-01T10:00:00Z', null, now)).toEqual({ from: start - 3600_000, to: now })
  })

  it('gives no range for a start that does not parse, and now for an end before the start', () => {
    expect(alertRange('x', null, now)).toBeNull()
    expect(alertRange('2026-01-01T10:00:00Z', '2026-01-01T09:00:00Z', now)?.to).toBe(now)
  })

  it('writes the address with the range and namespace only when given', () => {
    expect(metricsHref()).toBe('/metrics')
    expect(metricsHref({ from: 1, to: 2 }, 'web')).toBe('/metrics?from=1&to=2&namespace=web')
    expect(metricsHref(null, 'web')).toBe('/metrics?namespace=web')
  })
})
