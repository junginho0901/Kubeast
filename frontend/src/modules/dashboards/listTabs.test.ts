import { describe, expect, it } from 'vitest'

import { LIST_TABS, tabOf, visibleTabs } from './listTabs'

describe('the tabs of the Dashboards screen', () => {
  it('shows the library tab only with a library panel to read or a right to make one', () => {
    expect(visibleTabs({ libraryCount: null, mayWrite: false }).map((t) => t.id)).toEqual(['dashboards'])
    expect(visibleTabs({ libraryCount: 0, mayWrite: false }).map((t) => t.id)).toEqual(['dashboards'])
    expect(visibleTabs({ libraryCount: 3, mayWrite: false }).map((t) => t.id)).toEqual(['dashboards', 'library'])
    expect(visibleTabs({ libraryCount: 0, mayWrite: true }).map((t) => t.id)).toEqual(['dashboards', 'library', 'templates', 'trash', 'library-variables'])
  })

  it('shows the library variables tab only with a library variable to read or a right to make one, after the others', () => {
    const ids = (c: Parameters<typeof visibleTabs>[0]) => visibleTabs(c).map((t) => t.id)
    expect(ids({ libraryCount: 0, mayWrite: false, libraryVariableCount: 0 })).toEqual(['dashboards'])
    expect(ids({ libraryCount: 0, mayWrite: false, libraryVariableCount: 2 })).toEqual(['dashboards', 'library-variables'])
  })

  it('shows the templates tab only to a person who may make a dashboard', () => {
    expect(visibleTabs({ libraryCount: 5, mayWrite: false }).map((t) => t.id)).not.toContain('templates')
    expect(visibleTabs({ libraryCount: null, mayWrite: true }).map((t) => t.id)).toContain('templates')
    expect(tabOf('?tab=templates', { libraryCount: 0, mayWrite: false })).toBe('dashboards')
    expect(tabOf('?tab=templates', { libraryCount: 0, mayWrite: true })).toBe('templates')
  })

  it('shows the recent tab only when the service answers a dashboard the person opened', () => {
    const ids = (c: { libraryCount: number | null; mayWrite: boolean; recentCount?: number | null }) => visibleTabs(c).map((t) => t.id)
    expect(ids({ libraryCount: 0, mayWrite: false })).toEqual(['dashboards'])
    expect(ids({ libraryCount: 0, mayWrite: false, recentCount: null })).toEqual(['dashboards'])
    expect(ids({ libraryCount: 0, mayWrite: false, recentCount: 0 })).toEqual(['dashboards'])
    expect(ids({ libraryCount: 0, mayWrite: false, recentCount: 2 })).toEqual(['dashboards', 'recent'])
    expect(tabOf('?tab=recent', { libraryCount: 0, mayWrite: false, recentCount: 0 })).toBe('dashboards')
    expect(tabOf('?tab=recent', { libraryCount: 0, mayWrite: false, recentCount: 1 })).toBe('recent')
  })

  it('opens the tab the address names, the first one when it is unknown or hidden', () => {
    const shown = { libraryCount: 2, mayWrite: false }
    expect(tabOf('?tab=library', shown)).toBe('library')
    expect(tabOf('', shown)).toBe('dashboards')
    expect(tabOf('?tab=nothing', shown)).toBe('dashboards')
    expect(tabOf('?tab=library', { libraryCount: 0, mayWrite: false })).toBe('dashboards')
  })

  it('shows the recently deleted tab only to a person who may write dashboards', () => {
    expect(visibleTabs({ libraryCount: 0, mayWrite: false }).map((t) => t.id)).not.toContain('trash')
    expect(visibleTabs({ libraryCount: 0, mayWrite: true }).map((t) => t.id)).toContain('trash')
  })

  it('keeps each tab once, the first always shown', () => {
    expect(new Set(LIST_TABS.map((t) => t.id)).size).toBe(LIST_TABS.length)
    expect(LIST_TABS[0].visible({ libraryCount: null, mayWrite: false })).toBe(true)
  })

  it('shows the playlists tab only once the list was read, with one to read or a right to make one', () => {
    const ids = (c: Parameters<typeof visibleTabs>[0]) => visibleTabs(c).map((t) => t.id)
    expect(ids({ libraryCount: 0, mayWrite: true })).toEqual(['dashboards', 'library', 'templates', 'trash', 'library-variables'])
    expect(ids({ libraryCount: 0, mayWrite: true, playlistCount: null })).toEqual(['dashboards', 'library', 'templates', 'trash', 'library-variables'])
    expect(ids({ libraryCount: 0, mayWrite: false, playlistCount: 0 })).toEqual(['dashboards'])
    expect(ids({ libraryCount: 0, mayWrite: false, playlistCount: 2 })).toEqual(['dashboards', 'playlists'])
    expect(ids({ libraryCount: 0, mayWrite: true, playlistCount: 0 })).toEqual(['dashboards', 'library', 'templates', 'playlists', 'trash', 'library-variables'])
    expect(tabOf('?tab=playlists', { libraryCount: 0, mayWrite: false, playlistCount: null })).toBe('dashboards')
    expect(tabOf('?tab=playlists', { libraryCount: 0, mayWrite: false, playlistCount: 1 })).toBe('playlists')
  })
})
