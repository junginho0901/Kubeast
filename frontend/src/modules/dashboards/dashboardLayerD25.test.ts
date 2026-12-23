import { describe, expect, it } from 'vitest'

import { dashboardLayer, type DashboardAbout } from './dashboardLayer'

const about: DashboardAbout = { id: 'd', title: 'T', cluster: 'c1', from: 'now-1h', to: 'now', panels: 0, state: 'shown' }
const data = (a: Partial<DashboardAbout>) => dashboardLayer({ ...about, ...a }, {}).data as Record<string, unknown>

describe('what the dashboard layer adds for the viewer\'s own state', () => {
  it('tells the layers switched off, that it was saved elsewhere, and that it is locked', () => {
    const d = data({ layersOff: ['rollouts'], changedElsewhere: true, locked: true })
    expect(d.annotation_layers_off).toEqual(['rollouts'])
    expect(d.changed_elsewhere).toBe(true)
    expect(d.locked).toBe(true)
    expect(dashboardLayer({ ...about, changedElsewhere: true, locked: true }, {}).summary).toContain('locked')
  })
  it('says nothing of them when they are not so', () => {
    const d = data({})
    expect(['annotation_layers_off', 'changed_elsewhere', 'locked'].some((k) => k in d)).toBe(false)
  })
})
