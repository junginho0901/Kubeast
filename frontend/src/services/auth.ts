import { forgetFloatingChat } from './floatingChatSession'
import { forgetPerson, heldPerson, lastTabPerson } from './personStorage'

const REDIRECT_AFTER_LOGIN_KEY = 'kubeast:redirect-after-login'
const SIGNED_IN_KEY = 'kubeast:signed-in'
const SESSION_ENDED_KEY = 'kubeast:session-ended'

// A browser that was signed in and loses its session without signing out — an admin changed the account or its
// access, deleted it, or the session timed out — gets one notice on the sign-in page. Signing out clears the mark.
export function markSignedIn() {
  try {
    window.localStorage.setItem(SIGNED_IN_KEY, '1')
  } catch {
    // storage off
  }
}

export function noteSessionEnded() {
  try {
    if (window.localStorage.getItem(SIGNED_IN_KEY) !== '1') return
    window.localStorage.removeItem(SIGNED_IN_KEY)
    window.sessionStorage.setItem(SESSION_ENDED_KEY, '1')
  } catch {
    // storage off
  }
}

export function sessionEndedNotice(): boolean {
  try {
    return window.sessionStorage.getItem(SESSION_ENDED_KEY) === '1'
  } catch {
    return false
  }
}

export function clearSessionEndedNotice() {
  try {
    window.sessionStorage.removeItem(SESSION_ENDED_KEY)
  } catch {
    // storage off
  }
}

// The session lives only in the HttpOnly cookie that POST /auth/login sets; the
// page never sees the token, so a script injected into it cannot read one.
// Every state-changing request the cookie authenticates must carry this header
// — the backend refuses it otherwise, and a cross-site page cannot add a custom
// header without a CORS preflight, which is what stops request forgery.
export const CSRF_HEADER: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' }

export function getAuthHeaders(): Record<string, string> {
  return { ...CSRF_HEADER }
}

// What the tab holds for the person signed in outside the query cache — the live watch socket, the chat answers on
// their way — registers here. A socket stays the identity it opened as and an answer goes on as its question's asker,
// so both are let go when that person signs out and again when someone signs in (a session can end without a sign-out).
const sessionResets = new Set<() => void>()

export function onSessionChange(reset: () => void): void {
  sessionResets.add(reset)
}

export function resetSessionState(): void {
  for (const reset of sessionResets) {
    try {
      reset()
    } catch (err) {
      console.warn('session state reset failed', err)
    }
  }
}

const KEPT_DRAFT = 'kubeast.dashboards.draft.'

// what is held in the page's memory only and unsaved (the Dock's YAML edits): a sign-out drops it too
const unsaved = new Set<() => boolean>()

export function holdsUnsaved(any: () => boolean): () => void {
  unsaved.add(any)
  return () => { unsaved.delete(any) }
}

/** Signing out drops the tab's kept drafts and unsaved edits, so a tab that holds one of this person's asks first. */
export async function askBeforeSignOut(person: string | undefined, ask: () => Promise<boolean>): Promise<boolean> {
  let kept = [...unsaved].some((any) => any())
  try {
    const store = window.sessionStorage
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i)
      if (key?.startsWith(KEPT_DRAFT)) kept ||= !person || draftOwner(store.getItem(key)) === person
    }
  } catch {
    // storage off: nothing is kept
  }
  return !kept || ask()
}

/** Whose a kept draft is; the editor offers a draft to no one else. */
function draftOwner(raw: string | null): unknown {
  try {
    return (JSON.parse(raw ?? '') as { owner?: unknown } | null)?.owner
  } catch {
    return undefined
  }
}

/** The tab's kept drafts (the dashboards module's keys), dropped. */
function dropKeptDrafts(): void {
  try {
    const store = window.sessionStorage
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i)
      if (key?.startsWith(KEPT_DRAFT)) store.removeItem(key)
    }
  } catch {
    // storage off
  }
}

// Ends the server session (the cookie is cleared by the response). Best-effort:
// if the call fails the cookie simply expires with the token. The tab's floating
// chat conversation is forgotten too, so the next sign-in starts a new one, and
// the live connection, the chat streams and the values of the chat answers' placeholders of this session go
// (resetSessionState, which signing in runs too).
export function logoutSession({ asked }: { asked: boolean } = { asked: true }): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  resetSessionState()
  forgetFloatingChat()
  forgetPerson(asked)
  try {
    window.localStorage.removeItem(SIGNED_IN_KEY)
  } catch {
    // storage off
  }
  // the person signing out takes the unsaved text they typed with them; a session that only ended keeps it
  if (asked) dropKeptDrafts()
  // `asked`: the person signed out, and the server ends the sign-in too, so the person's other tabs and any copy of the
  // token stop. A sign-out the app makes on its own — after the server refused a request, or after a change that
  // already ended the account's tokens — only clears the cookie (`end_sign_in=false`).
  return fetch(asked ? '/api/v1/auth/logout' : '/api/v1/auth/logout?end_sign_in=false', {
    method: 'POST',
    headers: CSRF_HEADER,
    credentials: 'same-origin',
    keepalive: true,
  })
    .then(() => undefined)
    .catch(() => undefined)
}

// Sliding session. The cookie carries a short-lived token (auth.tokenTTLMinutes);
// while the user is active the client re-issues it from POST /auth/refresh at
// half the TTL. An idle tab never refreshes, so the session ends at the TTL.
// The server rebuilds the token from the database, so role changes and
// revocations apply at the next refresh at the latest.
let refreshInFlight: Promise<boolean> | null = null

// A confirmation and a refresh each set the session cookie, and the later answer wins: one waits for the other, so an
// old refresh cannot put back a cookie from before the confirmation.
let confirmInFlight: Promise<ConfirmAnswer> | null = null

export interface ConfirmAnswer {
  ok: boolean
  status: number // 0: no answer
  body: Record<string, unknown>
}

/** Proves with the password that it is still the person (POST /auth/confirm); one request at a time. */
export function confirmIdentity(password: string): Promise<ConfirmAnswer> {
  if (confirmInFlight) return confirmInFlight
  const send = () =>
    fetch('/api/v1/auth/confirm', {
      method: 'POST',
      headers: { ...CSRF_HEADER, 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ password }),
    })
  confirmInFlight = (refreshInFlight ? refreshInFlight.then(send) : send())
    .then(async (res) => {
      if (res.status === 401) handleUnauthorized()
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      return { ok: res.ok, status: res.status, body }
    })
    .catch(() => ({ ok: false, status: 0, body: {} }))
    .finally(() => {
      confirmInFlight = null
    })
  return confirmInFlight
}

// Resolves to whether the token was re-issued.
export function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight
  // the confirmation sets a fresh cookie; a failed one leaves the refresh to the next tick
  if (confirmInFlight) return confirmInFlight.then((answer) => answer.ok)
  refreshInFlight = fetch('/api/v1/auth/refresh', {
    method: 'POST',
    headers: CSRF_HEADER,
    credentials: 'same-origin',
  })
    .then((res) => {
      if (res.status === 401) handleUnauthorized()
      return res.ok
    })
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null
    })
  return refreshInFlight
}

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

// Starts the refresh loop for a signed-in tab and returns the stop function.
export function startSessionKeepalive(ttlMinutes: number): () => void {
  if (typeof window === 'undefined') return () => undefined
  const ttlMs = Math.max(1, ttlMinutes) * 60 * 1000
  const refreshAfterMs = Math.max(60 * 1000, ttlMs / 2)
  let lastActivity = Date.now()
  let lastRefresh = Date.now()

  const markActivity = () => {
    lastActivity = Date.now()
  }
  const tick = () => {
    if (document.visibilityState === 'hidden') return
    if (lastActivity <= lastRefresh) return
    if (Date.now() - lastRefresh < refreshAfterMs) return
    const before = lastRefresh
    lastRefresh = Date.now()
    // A refresh the server could not make (a 503 while its database restarts, no answer) is asked again at the next
    // tick: half the TTL later the token would have run out.
    void refreshSession().then((refreshed) => {
      if (!refreshed && lastRefresh > before) lastRefresh = before
    })
  }

  ACTIVITY_EVENTS.forEach((ev) => window.addEventListener(ev, markActivity, { passive: true }))
  document.addEventListener('visibilitychange', tick)
  const timer = window.setInterval(tick, 60 * 1000)
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', tick)
    ACTIVITY_EVENTS.forEach((ev) => window.removeEventListener(ev, markActivity))
  }
}

// The page a session ended on, with whose session it was ('' when the tab had read nobody).
function keptRedirect(): { path: string; owner: string } | null {
  if (typeof window === 'undefined') return null
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(REDIRECT_AFTER_LOGIN_KEY) ?? 'null') as { path?: unknown; owner?: unknown } | null
    const path = typeof kept?.path === 'string' ? kept.path.trim() : ''
    return path ? { path, owner: typeof kept?.owner === 'string' ? kept.owner : '' } : null
  } catch {
    return null
  }
}

/** Keeps the page a session ended on and whose session it was; with nobody known, what is already kept stays. */
export function noteEndedPage(path: string, owner: string): void {
  if (!owner) return
  try {
    window.sessionStorage.setItem(REDIRECT_AFTER_LOGIN_KEY, JSON.stringify({ path, owner }))
  } catch {
    // storage off
  }
}

/** The page to return to after signing in; with `person`, none that was another person's. */
export function getRedirectAfterLogin(person?: string): string | null {
  const kept = keptRedirect()
  if (!kept || (person && kept.owner && kept.owner !== person)) return null
  return kept.path
}

/** Whether `path` is where another person's session ended: single sign-on returns there before anyone is known. */
export function isAnotherPersonsPage(person: string, path: string): boolean {
  const kept = keptRedirect()
  return !!kept?.owner && kept.owner !== person && kept.path === path
}

export function clearRedirectAfterLogin() {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(REDIRECT_AFTER_LOGIN_KEY)
  } catch {
    // ignore
  }
}

// What a failed read of the session (GET /auth/me) says. A 401 is the server's answer that the sign-in is over, the
// one every service gives a token that does not stand. Anything else (a 503 while the database restarts, a 429, a
// timeout, no answer) says nothing about the sign-in: the page keeps what it shows and asks again.
export function sessionReadSaysSignedOut(error: unknown): boolean {
  return (error as { response?: { status?: unknown } } | null | undefined)?.response?.status === 401
}

/** The retry of RequireAuth's /auth/me read: never after the server's answer that the sign-in is over, else on and on
 * at react-query's growing waits (up to 30 s). */
export const retrySessionRead = (_failureCount: number, error: unknown): boolean => !sessionReadSaysSignedOut(error)

// A WebSocket the server closed because the session it opened with no longer stands (auth.SessionEndedCloseCode).
// One the server closed because it could not check the session (1013, auth.SessionRetryCloseCode) connects again.
export const SESSION_ENDED_CLOSE_CODE = 4401
// The event an event stream ends with for the same reason; its data is the reason code.
export const SESSION_ENDED_EVENT = 'session-ended'
// A second end this soon after the first means the connection reopened with the same session.
const SESSION_END_REPEAT_MS = 60 * 1000

// One long-lived connection was ended by its session. The cookie may be newer than the connection (a sign-in in another
// tab), in which case the connection reopens with it and nobody is signed out; otherwise the session is over and the
// sign-in page says so. `lastEnd` is when this same connection last ended this way. Resolves to true when it may reopen.
export async function liveSessionEnded(lastEnd: number): Promise<boolean> {
  if (Date.now() - lastEnd >= SESSION_END_REPEAT_MS) {
    try {
      const res = await fetch('/api/v1/auth/me', { credentials: 'same-origin' })
      if (res.status !== 401) return true
    } catch {
      return true // a network failure says nothing about the session
    }
  }
  handleUnauthorized()
  return false
}

let handlingUnauthorized = false

// A request was refused with 401: the session is gone (expired, revoked, or
// never existed). Drop the stale cookie, remember where the user was and go
// to the login page.
export function handleUnauthorized() {
  if (typeof window === 'undefined') return
  if (window.location.pathname === '/login') return
  if (handlingUnauthorized) return
  handlingUnauthorized = true

  // read before the sign-out forgets it
  const owner = heldPerson() || lastTabPerson()
  noteSessionEnded()
  // The server refused a request, possibly for a reason other than the sign-in: the cookie goes, the sign-in is not ended.
  void logoutSession({ asked: false })

  try {
    const path = window.location.pathname + window.location.search
    window.sessionStorage.setItem(REDIRECT_AFTER_LOGIN_KEY, JSON.stringify({ path, owner }))
  } catch {
    // ignore
  }

  window.location.assign('/login')
}
