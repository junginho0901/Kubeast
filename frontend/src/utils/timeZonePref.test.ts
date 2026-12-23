import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetTimeZoneHeldHere, getTimeZone, knownZone, setTimeZone, zoneOrder } from './timeZonePref'

// the page passes the dashboards module's own check; here any check that refuses what Intl refuses
const valid = (z: string) => z === '' || knownZone(z) || z === 'UTC'
const order = (asked: string | null, dashboard: string | undefined, mine: string) => zoneOrder({ asked, dashboard, mine, valid })

describe('the zone a dashboard is drawn in', () => {
  it('takes the address first, the browser choice included', () => {
    expect(order('UTC', 'Asia/Tokyo', 'Asia/Seoul')).toBe('UTC')
    expect(order('browser', 'Asia/Tokyo', 'Asia/Seoul')).toBe('')
  })
  it('takes the dashboard\'s own zone before the viewer\'s', () => {
    expect(order(null, 'UTC', 'Asia/Seoul')).toBe('UTC')
    expect(order(null, 'Europe/Paris', 'Asia/Seoul')).toBe('Europe/Paris')
  })
  it('takes the viewer\'s zone when the dashboard names none or says browser', () => {
    expect(order(null, undefined, 'Asia/Seoul')).toBe('Asia/Seoul')
    expect(order(null, '', 'Asia/Seoul')).toBe('Asia/Seoul')
    expect(order(null, 'browser', 'Asia/Seoul')).toBe('Asia/Seoul')
  })
  it('falls back to the browser', () => {
    expect(order(null, undefined, '')).toBe('')
    expect(order(null, 'Not/AZone', 'Asia/Seoul')).toBe('')
  })
})

describe('the viewer\'s zone kept in this browser', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
  })
  afterEach(() => { vi.unstubAllGlobals(); forgetTimeZoneHeldHere() })
  it('keeps a known name and refuses an unknown one', () => {
    setTimeZone('Asia/Seoul')
    expect(getTimeZone()).toBe('Asia/Seoul')
    setTimeZone('Mars/Base')
    expect(getTimeZone()).toBe('')
    expect(knownZone('browser')).toBe(false)
  })
})
