import { describe, expect, it } from 'vitest'

import type { ClusterFeatures, PrometheusStatus } from '@/services/api'
import { MODULES, enabledModules, moduleRoutes } from '@/modules/registry'
import { alertRange, dashboardLinkOn, metricsHref } from '@/utils/dashboardLink'

const on = { prometheus: { enabled: true } } as ClusterFeatures
const withMetrics = ['', 'monitoring', 'metrics']
const here: PrometheusStatus = { available: true }

describe('dashboardLinkOn', () => {
  it('draws the link only with the module on, Prometheus open to the caller, a source on this cluster, the read key and the Metrics route', () => {
    expect(dashboardLinkOn(['console', 'dashboards'], on, true, withMetrics, here)).toBe(true)
  })

  it('draws nothing when no module on serves the Metrics route', () => {
    expect(dashboardLinkOn(['console', 'dashboards'], on, true, ['', 'monitoring'], here)).toBe(false)
    expect(dashboardLinkOn(['console', 'dashboards'], on, true, [], here)).toBe(false)
  })

  it('draws in an install whose registry serves the Metrics route, and nothing where only console is on', () => {
    const routes = moduleRoutes(enabledModules(MODULES, ['console', 'dashboards'])).map((r) => r.path)
    expect(routes).toContain('metrics')
    expect(dashboardLinkOn(['console', 'dashboards'], on, true, routes, here)).toBe(true)
    const consoleOnly = moduleRoutes(enabledModules(MODULES, ['console'])).map((r) => r.path)
    expect(consoleOnly).not.toContain('metrics')
    expect(dashboardLinkOn(['console', 'dashboards'], on, true, consoleOnly, here)).toBe(false)
  })

  it('draws nothing with the module off', () => {
    expect(dashboardLinkOn(['console'], on, true, withMetrics, here)).toBe(false)
    expect(dashboardLinkOn([], on, true, withMetrics, here)).toBe(false)
  })

  it('draws nothing without a Prometheus, with one closed to a namespace grant, or before the features answer', () => {
    expect(dashboardLinkOn(['dashboards'], { prometheus: { enabled: false } } as ClusterFeatures, true, withMetrics, here)).toBe(false)
    expect(dashboardLinkOn(['dashboards'], { prometheus: { enabled: true, namespaceLimited: true } } as ClusterFeatures, true, withMetrics, here)).toBe(false)
    expect(dashboardLinkOn(['dashboards'], undefined, true, withMetrics, here)).toBe(false)
  })

  it('draws nothing without the key', () => {
    expect(dashboardLinkOn(['dashboards'], on, false, withMetrics, here)).toBe(false)
  })

  it('draws nothing on a cluster whose status says no metrics source', () => {
    expect(dashboardLinkOn(['dashboards'], on, true, withMetrics, { available: false, source: 'none' })).toBe(false)
    expect(dashboardLinkOn(['dashboards'], on, true, withMetrics, { available: false })).toBe(false)
  })

  it('draws nothing while the status has not answered, or failed', () => {
    expect(dashboardLinkOn(['dashboards'], on, true, withMetrics, undefined)).toBe(false)
  })
})

describe('alertRange and metricsHref', () => {
  const now = Date.parse('2026-01-01T12:00:00Z')

  it('runs from 15 minutes before the start to the resolve time, or now while firing, and is at least an hour wide', () => {
    const start = Date.parse('2026-01-01T10:00:00Z')
    // two hours of firing: 15 minutes before the start to now
    expect(alertRange('2026-01-01T10:00:00Z', null, now)).toEqual({ from: start - 900_000, to: now })
    // resolved after 30 minutes: 45 minutes wide, so the span reaches back to an hour
    const resolved = Date.parse('2026-01-01T10:30:00Z')
    expect(alertRange('2026-01-01T10:00:00Z', '2026-01-01T10:30:00Z', now)).toEqual({ from: resolved - 3600_000, to: resolved })
    // fired a minute ago: an hour wide ending now
    expect(alertRange('2026-01-01T11:59:00Z', null, now)).toEqual({ from: now - 3600_000, to: now })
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
