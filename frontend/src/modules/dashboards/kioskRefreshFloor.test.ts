import { describe, expect, it } from 'vitest'

import { KIOSK_MIN_REFRESH_SECONDS, MIN_REFRESH_SECONDS } from './model'
import { kioskRaisedRefresh, kioskRefreshSays, kioskRefreshSeconds, refreshSeconds } from './timeRange'
import { addDashboardsStrings } from './strings'
import i18next from 'i18next'

// A kiosk is a wall screen open for hours: its refresh is never faster than 30 s, the view's own floor stays 10 s.

describe('the kiosk refresh floor', () => {
  it('keeps 10 s as the floor of a view and raises a kiosk to 30 s', () => {
    expect(MIN_REFRESH_SECONDS).toBe(10)
    expect(KIOSK_MIN_REFRESH_SECONDS).toBe(30)
    expect(refreshSeconds('10s')).toBe(10)
    expect(kioskRefreshSeconds('10s', 0)).toBe(30)
    expect(kioskRefreshSeconds('15s', 0)).toBe(30)
  })

  it('leaves a refresh already at or past 30 s, and an off refresh, as they are', () => {
    expect(kioskRefreshSeconds('30s', 0)).toBe(30)
    expect(kioskRefreshSeconds('1m', 0)).toBe(60)
    expect(kioskRefreshSeconds('', 0)).toBe(0)
    expect(kioskRefreshSeconds('nonsense', 0)).toBe(0)
  })

  it('raises Auto too, when the range is short enough for a fast Auto', () => {
    // a five minute range: Auto asks for a few seconds, a view floors it at 10 s, a kiosk at 30 s
    expect(refreshSeconds('auto', 5 * 60_000)).toBe(10)
    expect(kioskRefreshSeconds('auto', 5 * 60_000)).toBe(30)
  })

  it('says a kiosk raised the refresh only when it did', () => {
    expect(kioskRaisedRefresh('10s', 0)).toBe(true)
    expect(kioskRaisedRefresh('30s', 0)).toBe(false)
    expect(kioskRaisedRefresh('5m', 0)).toBe(false)
    expect(kioskRaisedRefresh('', 0)).toBe(false)
  })

  it('tells the chat the refresh that runs, and draws the line only while the range names now', () => {
    expect(kioskRefreshSays(true, '10s', 30, true)).toEqual({ told: '30s', line: true })
    expect(kioskRefreshSays(true, '10s', 30, false)).toEqual({ told: '30s', line: false })
    expect(kioskRefreshSays(false, '1m', 60, true)).toEqual({ told: '1m', line: false })
  })

  it('names why in English and Korean', () => {
    const i18n = i18next.createInstance()
    void i18n.init({ lng: 'en', resources: {} })
    addDashboardsStrings(i18n)
    expect(i18n.t('dashboards.view.kioskRefreshFloor', { seconds: 30 })).toContain('30 s')
    void i18n.changeLanguage('ko')
    expect(i18n.t('dashboards.view.kioskRefreshFloor', { seconds: 30 })).toContain('30초')
  })
})
