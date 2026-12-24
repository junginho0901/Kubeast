// The tabs of the Dashboards screen (the places the sidebar does not list: library panels, and the ones added later
// — recently deleted, playlists, templates). A tab is one entry here and one body in DashboardListPage's BODIES; the
// address keeps the chosen tab as ?tab=<id>. A tab shows only when its condition holds, so a person never opens an empty
// place they cannot use.

export type ListTabId = 'dashboards' | 'library' | 'recent' | 'templates' | 'playlists' | 'trash'

export interface ListTabContext {
  // library panels the person may read; null while the list is not read
  libraryCount: number | null
  // the person may change dashboards on some cluster
  mayWrite: boolean
  // dashboards the person opened last that the service answers; null while it is not read, left out where stars are not served
  recentCount?: number | null
  // playlists the person may read; null (or left out) while the list is not read or the service does not serve it
  playlistCount?: number | null
}

export interface ListTab {
  id: ListTabId
  // the key of the catalog (dashboards.*) for the name
  label: string
  testId: string
  visible: (c: ListTabContext) => boolean
}

export const LIST_TABS: readonly ListTab[] = [
  { id: 'dashboards', label: 'dashboards.tabs.dashboards', testId: 'dashboards-tab-dashboards', visible: () => true },
  { id: 'library', label: 'dashboards.tabs.library', testId: 'dashboards-tab-library', visible: (c) => (c.libraryCount ?? 0) > 0 || c.mayWrite },
  { id: 'recent', label: 'dashboards.tabs.recent', testId: 'dashboards-tab-recent', visible: (c) => (c.recentCount ?? 0) > 0 },
  // a template is for making a dashboard, so it shows to a person who may make one
  { id: 'templates', label: 'dashboards.tabs.templates', testId: 'dashboards-tab-templates', visible: (c) => c.mayWrite },
  // unlike the library, no tab until the list was read: a service that does not serve playlists, or a failed read, leaves none
  { id: 'playlists', label: 'dashboards.tabs.playlists', testId: 'dashboards-tab-playlists', visible: (c) => c.playlistCount != null && (c.playlistCount > 0 || c.mayWrite) },
  // the trash lists what a person who may write dashboards could bring back: no tab for anyone else
  { id: 'trash', label: 'dashboards.tabs.trash', testId: 'dashboards-tab-trash', visible: (c) => c.mayWrite },
]

export const visibleTabs = (c: ListTabContext): ListTab[] => LIST_TABS.filter((t) => t.visible(c))

/** The tab an address names (?tab=), the first one when it names none or one that is not shown to this person. */
export function tabOf(search: string, c: ListTabContext): ListTabId {
  const want = new URLSearchParams(search).get('tab')
  return visibleTabs(c).find((t) => t.id === want)?.id ?? 'dashboards'
}
