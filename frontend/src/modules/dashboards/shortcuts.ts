// The dashboards' keyboard shortcuts: what a key does on each screen, as a function of the key, so the screens and the
// help list read one table. A key typed into a field, or with Alt, is never a shortcut; a plain letter is one only
// where the screen has no text field (or Monaco editor) in focus. Undo, redo and save (with Ctrl or Command) are the
// editor's; "g" then "d" or "e" (within a second and a half) goes to the list or Explore, as the key pair a screen
// that has the handler answers to.

export type Scope = 'view' | 'editor' | 'list' | 'explore' | 'global'
export type Shortcut =
  | 'refresh' | 'edit' | 'alarms' | 'help' | 'undo' | 'redo' | 'save' | 'search' | 'create' | 'focusQuery'
  | 'goDashboards' | 'goExplore' | 'goAlerts' | 'jump' | 'goTo'
  | 'shiftBack' | 'shiftForward' | 'zoomOut' | 'legends' | 'editPanel' | 'viewPanel' | 'inspect'
  | 'explorePanel' | 'sharePanel' | 'copyPanel' | 'legendPanel' | 'kiosk'
  | 'duplicatePanel' | 'removePanel' | 'pastePanel' | 'expandRows' | 'dashSettings' | 'copyTime' | 'pasteTime' | 'zoomIn'

/** The first key of a two-key shortcut: g (go), t (time), d (dashboard), p (the panel the pointer is over). */
export type Prefix = 'g' | 't' | 'd' | 'p'

/** The second keys of each prefix. A key after a waiting prefix is read here before the one-key table, so "g" then "e" is Explore though "e" alone is Edit. */
export const CHORDS: Record<Prefix, Record<string, Shortcut>> = {
  g: { d: 'goDashboards', e: 'goExplore', a: 'goAlerts' },
  t: { z: 'zoomOut', '-': 'zoomOut', '+': 'zoomIn', c: 'copyTime', v: 'pasteTime', ArrowLeft: 'shiftBack', ArrowRight: 'shiftForward' },
  d: { r: 'refresh', l: 'legends', k: 'kiosk', e: 'expandRows', s: 'dashSettings' },
  p: { e: 'editPanel', v: 'pastePanel', i: 'inspect', x: 'explorePanel', s: 'sharePanel', u: 'sharePanel', c: 'copyPanel', l: 'legendPanel', d: 'duplicatePanel', r: 'removePanel' },
}

/** How long the first key of a two-key shortcut waits for its second key. */
export const SEQUENCE_MS = 1500

export interface KeyInfo {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export interface ShortcutRow {
  id: Shortcut
  scope: Scope
  // the keys as the help writes them
  keys: string
}

export const SHORTCUTS: ShortcutRow[] = [
  { id: 'refresh', scope: 'view', keys: 'R / D R' },
  { id: 'edit', scope: 'view', keys: 'E' },
  { id: 'alarms', scope: 'view', keys: 'A' },
  { id: 'shiftBack', scope: 'view', keys: 'T ←' },
  { id: 'shiftForward', scope: 'view', keys: 'T →' },
  { id: 'zoomOut', scope: 'view', keys: 'T Z' },
  { id: 'legends', scope: 'view', keys: 'D L' },
  { id: 'editPanel', scope: 'view', keys: 'P E' },
  { id: 'viewPanel', scope: 'view', keys: 'V' },
  { id: 'pastePanel', scope: 'view', keys: 'P V' },
  { id: 'inspect', scope: 'view', keys: 'I / P I' },
  { id: 'explorePanel', scope: 'view', keys: 'P X' },
  { id: 'sharePanel', scope: 'view', keys: 'P S / P U' },
  { id: 'duplicatePanel', scope: 'view', keys: 'P D' },
  { id: 'removePanel', scope: 'view', keys: 'P R' },
  { id: 'expandRows', scope: 'view', keys: 'D E' },
  { id: 'dashSettings', scope: 'view', keys: 'D S' },
  { id: 'copyTime', scope: 'view', keys: 'T C' },
  { id: 'pasteTime', scope: 'view', keys: 'T V' },
  { id: 'zoomIn', scope: 'view', keys: 'T +' },
  { id: 'copyPanel', scope: 'view', keys: 'P C' },
  { id: 'legendPanel', scope: 'view', keys: 'P L' },
  { id: 'kiosk', scope: 'view', keys: 'D K' },
  { id: 'goAlerts', scope: 'view', keys: 'G A' },
  { id: 'jump', scope: 'view', keys: 'F' },
  { id: 'undo', scope: 'editor', keys: 'Ctrl+Z' },
  { id: 'redo', scope: 'editor', keys: 'Ctrl+Shift+Z / Ctrl+Y' },
  { id: 'save', scope: 'editor', keys: 'Ctrl+S' },
  { id: 'search', scope: 'list', keys: '/' },
  { id: 'create', scope: 'list', keys: 'N' },
  { id: 'focusQuery', scope: 'explore', keys: '/' },
  { id: 'help', scope: 'global', keys: '?' },
  { id: 'goDashboards', scope: 'global', keys: 'G D' },
  { id: 'goExplore', scope: 'global', keys: 'G E' },
  // the layout's Go to window: listed for the help, never returned by shortcutOf (the layout listens for it)
  { id: 'goTo', scope: 'global', keys: 'Ctrl+K' },
]

/** The rows the help lists for some screens, less the shortcuts the screen has switched off for now. */
export function helpRows(scopes: Scope[], off: Shortcut[] = []): ShortcutRow[] {
  return SHORTCUTS.filter((s) => scopes.includes(s.scope) && !off.includes(s.id))
}

/** A key typed where text goes: a field, a text area, a picker, the Monaco editor or anything editable. */
export function typingIn(target: { tagName?: string; isContentEditable?: boolean; getAttribute?: (n: string) => string | null; closest?: (s: string) => unknown } | null): boolean {
  if (!target) return false
  const tag = (target.tagName ?? '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  if (target.closest?.('.monaco-editor')) return true
  const role = target.getAttribute?.('role')
  return role === 'textbox' || role === 'combobox' || role === 'searchbox' || role === 'spinbutton'
}

/** What a key does on a screen, or null: the table above, with a held modifier and a typed-in field ruled out. */
export function shortcutOf(e: KeyInfo, scope: Scope, typing: boolean, _mac = false): Shortcut | null {
  if (e.altKey) return null
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const mod = e.ctrlKey || e.metaKey
  // Save is a chord, so it also works from a field; the browser's own "save page" is what it takes over
  if (scope === 'editor' && mod && key === 's' && !e.shiftKey) return 'save'
  // Ctrl+K (⌘K on a Mac) is the console's Go to window (components/goto), on this screen as on every other: no shortcut of
  // the screen takes it, so the key reaches the layout's own handler. The jump to the dashboards list is the F key.
  if (typing) return null
  if (scope === 'editor') {
    if (!mod) return null
    if (key === 'z') return e.shiftKey ? 'redo' : 'undo'
    if (key === 'y' && !e.shiftKey) return 'redo'
    return null
  }
  if (mod) return null
  if (scope === 'explore') {
    if (e.key === '?') return 'help'
    return !e.shiftKey && key === '/' ? 'focusQuery' : null
  }
  if (scope === 'view') {
    if (e.key === '?') return 'help'
    if (e.shiftKey) return null
    // v and i are the pointer's panel opened large and inspected, f the dashboard finder (as Grafana's one-key forms); e stays this dashboard's Edit
    return key === 'r' ? 'refresh' : key === 'e' ? 'edit' : key === 'a' ? 'alarms' : key === 'v' ? 'viewPanel' : key === 'i' ? 'inspect' : key === 'f' ? 'jump' : null
  }
  if (e.shiftKey) return null
  return key === '/' ? 'search' : key === 'n' ? 'create' : null
}

/** Which screens' handlers a prefix is worth waiting for: one it has a handler for, else the key is left alone. */
const startsPrefix = (key: string, has: (s: Shortcut) => boolean): Prefix | null => (
  (key === 'g' || key === 't' || key === 'd' || key === 'p') && Object.values(CHORDS[key]).some(has) ? key : null
)

/**
 * The two-key shortcuts (CHORDS): the step a key makes, given the prefix that is waiting (or none) and the shortcuts
 * the screen has a handler for. A typed-in field, Alt or a held Ctrl, Command or Shift never starts or finishes one;
 * a key after a prefix that is none of its second keys (or has no handler) drops it, or starts another prefix.
 */
export function sequenceStep(armed: Prefix | null, e: KeyInfo, typing: boolean, has: (s: Shortcut) => boolean = () => true): { armed: Prefix | null; which: Shortcut | null } {
  const none = { armed: null, which: null }
  // the "+" of "t +" is typed with Shift on most layouts; no other key of a chord is
  if (typing || e.altKey || e.ctrlKey || e.metaKey || (e.shiftKey && e.key !== '+')) return none
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (armed) {
    const which = CHORDS[armed][key]
    if (which && has(which)) return { armed: null, which }
  }
  const start = startsPrefix(key, has)
  return start ? { armed: start, which: null } : none
}

/**
 * What a key does on a screen when the first key of a two-key shortcut may be waiting: a waiting prefix reads the key
 * as its second key first (so "g" then "e" is Explore even where "e" alone is Edit), else the one-key table; the
 * next state of the wait comes with it, and a one-key shortcut clears it.
 */
export function keyOutcome(armed: Prefix | null, e: KeyInfo, scope: Scope, typing: boolean, has: (s: Shortcut) => boolean, mac = false): { armed: Prefix | null; which: Shortcut | null } {
  if (scope !== 'editor') {
    const step = sequenceStep(armed, e, typing, has)
    if (step.armed || step.which) return step
  }
  return { armed: null, which: shortcutOf(e, scope, typing, mac) }
}
