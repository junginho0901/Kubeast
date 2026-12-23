// Kiosk: a dashboard drawn with no sidebar and no page header, for a screen on a wall. It is a value of the address
// (?kiosk=1) and nothing else: it changes what is drawn around the dashboard, never what the person may read, so the
// dashboard's own routes, the module's switch and the read permission apply as they do without it. Where the module is
// off, or the person may not read dashboards, the address draws as it always did.

export const KIOSK_PARAM = 'kiosk'

const ON = new Set(['', '1', 'true', 'on'])

/** The address asks for a kiosk: ?kiosk, ?kiosk=1, =true or =on. Any other value is no kiosk. */
export function kioskRequested(search: string): boolean {
  const v = new URLSearchParams(search).get(KIOSK_PARAM)
  return v !== null && ON.has(v.toLowerCase())
}

/** The same address with the kiosk turned on (kiosk=1) or off (the parameter dropped), the rest of it kept. */
export function withKiosk(search: string, on: boolean): string {
  const next = new URLSearchParams(search)
  if (on) next.set(KIOSK_PARAM, '1')
  else next.delete(KIOSK_PARAM)
  const text = next.toString()
  return text ? `?${text}` : ''
}

const VIEW = /^\/dashboards\/([^/]+)\/?$/

/** The path is a dashboard's view screen (/dashboards/<id>), not the list, the editor, the importer or the history. */
export function isDashboardView(pathname: string): boolean {
  const m = VIEW.exec(pathname)
  return !!m && m[1] !== 'new' && m[1] !== 'import'
}

export interface KioskContext {
  pathname: string
  search: string
  // the dashboards module is on (/cluster/features names it)
  moduleOn: boolean
  // the person holds resource.dashboard.read on the selected cluster
  mayRead: boolean
}

/**
 * Whether the shell leaves out its sidebar (and the page its header): the address asks for it, on a dashboard's view
 * screen, with the module on and the read permission held. Anything not known to hold is false, so the chrome stays.
 */
export function kioskActive(c: KioskContext): boolean {
  return c.moduleOn && c.mayRead && isDashboardView(c.pathname) && kioskRequested(c.search)
}
