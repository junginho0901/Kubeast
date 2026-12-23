import { describe, expect, it } from 'vitest'

import { changedElsewhere } from './dashboardStale'
import type { DashboardEnvelope } from './model'

const envelope = (version: number, title = 'a', tags: string[] = []): DashboardEnvelope => ({
  dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { name: 'd', title: 'd', tags, scope: { cluster: 'c' }, version }, spec: { time: { from: 'now-1h', to: 'now' }, panels: { p1: { title, kind: 'stat' } }, layout: {} } },
  visibility: 'private', owner_user_id: 'u', created_at: '', updated_at: '',
} as unknown as DashboardEnvelope)

describe('changedElsewhere', () => {
  it('is false for the same version', () => {
    expect(changedElsewhere(envelope(3), envelope(3, 'b'))).toBe(false)
  })

  it('is false for a newer version with the same content', () => {
    expect(changedElsewhere(envelope(3), envelope(4))).toBe(false)
  })

  it('is true for a newer version whose content or tags differ', () => {
    expect(changedElsewhere(envelope(3), envelope(4, 'b'))).toBe(true)
    expect(changedElsewhere(envelope(3), envelope(4, 'a', ['x']))).toBe(true)
  })

  it('is false for an older version', () => {
    expect(changedElsewhere(envelope(5), envelope(4, 'b'))).toBe(false)
  })
})
