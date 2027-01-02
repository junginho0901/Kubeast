// What a person typed or copied that the browser keeps for them: queries, copied panels, saved filters. Each entry is
// kept under the person's id, so the same person finds it at the next sign-in and nobody else is shown it. The person is
// what this tab last read from GET /auth/me, and the browser's mark must still name them: a sign-out or another sign-in
// in any tab takes the lists away from a tab that has not read it yet. No person, no store: reads are empty, writes throw.

const PERSON_KEY = 'kubeast:person'

// keys an unreleased build of this version had before they named their person: whose they are is not known, so they go
const UNOWNED_KEYS = [
  'kubeast.dashboards.styleClipboard',
  'kubeast.dashboards.stylePresets',
  'kubeast.dashboards.panelClipboard',
  'kubeast.dashboards.recentRanges',
  'kubeast.dashboards.traceFunnels',
  'kubeast.dashboards.profileFilters',
  'kubeast.explore.history.v1',
]
// those were one key each; a table's dragged widths had a key of its own, with the panel's title and columns in it
const UNOWNED_PREFIX = 'kubeast.table.widths:'

// What 0.8.5 and before kept for everyone under one key and a person made by hand (named entries, newest first): it goes
// to the first person read after the upgrade, who keeps their own entry of a name they already have.
const MOVED_KEYS = ['advanced-search-saved']

function moveUnowned(person: string): void {
  const names = (raw: string | null): { name?: unknown }[] => {
    try {
      const list: unknown = JSON.parse(raw ?? '[]')
      return Array.isArray(list) ? list.filter((e) => !!e && typeof e === 'object') : []
    } catch {
      return []
    }
  }
  for (const key of MOVED_KEYS) {
    const old = window.localStorage.getItem(key)
    if (old === null) continue
    const own = names(window.localStorage.getItem(`${key}:${person}`))
    const merged = [...own, ...names(old).filter((e) => !own.some((o) => o.name === e.name))]
    // written first: a store that refuses keeps the old key
    if (merged.length > 0) window.localStorage.setItem(`${key}:${person}`, JSON.stringify(merged))
    window.localStorage.removeItem(key)
  }
}

let tabPerson = ''

/** The id of the person this tab last read, '' before that and after a sign-out. */
export const heldPerson = (): string => tabPerson

// what the tab lists by itself (components/goto/recent.ts, pages/alerts/receiverLeft.ts) and what it keeps while at the
// identity provider (services/identityConfirm.ts) goes when another person is read
const TAB_PERSON_KEY = 'kubeast:tab-person'
const REAUTH_KEPT_KEY = 'kubeast:reauth-kept'
const TAB_LISTS = ['kubeast.goto.recent', 'kubeast.alerts.receivers.left', REAUTH_KEPT_KEY]

/** Whom this tab last read, kept over a reload and a session that ended; '' after a sign-out the person asked for. */
export function lastTabPerson(): string {
  try {
    return window.sessionStorage.getItem(TAB_PERSON_KEY) ?? ''
  } catch {
    return ''
  }
}

/**
 * Taken before a read that a write follows: false once another person was read in this tab, and while the browser's mark
 * names another one than this tab shows (a sign-in in another tab), however often it is asked. No mark names nobody.
 */
export function samePerson(): () => boolean {
  const who = lastTabPerson()
  return () => {
    if (lastTabPerson() !== who) return false
    try {
      const mark = window.localStorage.getItem(PERSON_KEY)
      return !mark || !who || mark === who
    } catch {
      return true
    }
  }
}

function dropTabLists(person: string): void {
  try {
    const tab = window.sessionStorage
    if (tab.getItem(TAB_PERSON_KEY) === person) return
    for (const key of TAB_LISTS) tab.removeItem(key)
    tab.setItem(TAB_PERSON_KEY, person)
  } catch {
    // storage off: nothing is kept
  }
}

export function holdPerson(id: string | undefined): void {
  tabPerson = id ?? ''
  if (tabPerson) dropTabLists(tabPerson)
  try {
    if (tabPerson) {
      window.localStorage.setItem(PERSON_KEY, tabPerson)
      moveUnowned(tabPerson)
    }
    for (const key of UNOWNED_KEYS) window.localStorage.removeItem(key)
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const key = window.localStorage.key(i)
      if (key?.startsWith(UNOWNED_PREFIX)) window.localStorage.removeItem(key)
    }
  } catch {
    // storage off: nothing is kept
  }
}

/** `asked`: the person signed out themselves, so what the tab shows next is nobody's page. */
export function forgetPerson(asked = false): void {
  tabPerson = ''
  if (asked) {
    try {
      window.sessionStorage.removeItem(TAB_PERSON_KEY)
      window.sessionStorage.removeItem(REAUTH_KEPT_KEY)
    } catch {
      // storage off
    }
  }
  try {
    window.localStorage.removeItem(PERSON_KEY)
  } catch {
    // storage off
  }
}

const keyOf = (key: string): string | null => (tabPerson && window.localStorage.getItem(PERSON_KEY) === tabPerson ? `${key}:${tabPerson}` : null)

/** localStorage as the signed-in person sees it. */
export const personStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
  getItem(key) {
    const own = keyOf(key)
    return own === null ? null : window.localStorage.getItem(own)
  },
  setItem(key, value) {
    const own = keyOf(key)
    if (own === null) throw new Error('nobody is signed in')
    window.localStorage.setItem(own, value)
  },
  removeItem(key) {
    const own = keyOf(key)
    if (own !== null) window.localStorage.removeItem(own)
  },
}
