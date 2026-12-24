import { describe, expect, it } from 'vitest'

import { isDashboardView, kioskActive, kioskRequested, withKiosk } from './kiosk'

const on = { moduleOn: true, mayRead: true }

describe('the kiosk address value', () => {
  it('is asked for by ?kiosk, =1, =true or =on, and by nothing else', () => {
    for (const s of ['?kiosk', '?kiosk=', '?kiosk=1', '?kiosk=true', '?kiosk=ON', '?a=b&kiosk=1']) expect(kioskRequested(s)).toBe(true)
    for (const s of ['', '?kiosk=0', '?kiosk=false', '?kiosk=yes', '?kiosks=1', '?playlist=x']) expect(kioskRequested(s)).toBe(false)
  })

  it('turns on and off with the rest of the address kept', () => {
    expect(withKiosk('?playlist=p', true)).toBe('?playlist=p&kiosk=1')
    expect(withKiosk('?kiosk=1&playlist=p', false)).toBe('?playlist=p')
    expect(withKiosk('?kiosk=1', false)).toBe('')
  })
})

describe('where the kiosk draws without the sidebar', () => {
  it('only on a dashboard view screen', () => {
    expect(isDashboardView('/dashboards/3f2a')).toBe(true)
    expect(isDashboardView('/dashboards/3f2a/')).toBe(true)
    for (const p of ['/dashboards', '/dashboards/new', '/dashboards/import', '/dashboards/3f2a/edit', '/dashboards/3f2a/history', '/explore', '/pods']) expect(isDashboardView(p)).toBe(false)
  })

  it('with the module on and the read key held, and otherwise leaves the chrome as it is', () => {
    const base = { pathname: '/dashboards/3f2a', search: '?kiosk=1', ...on }
    expect(kioskActive(base)).toBe(true)
    expect(kioskActive({ ...base, moduleOn: false })).toBe(false)
    expect(kioskActive({ ...base, mayRead: false })).toBe(false)
    expect(kioskActive({ ...base, search: '' })).toBe(false)
    expect(kioskActive({ ...base, pathname: '/pods' })).toBe(false)
    expect(kioskActive({ ...base, pathname: '/dashboards/3f2a/edit' })).toBe(false)
  })
})
