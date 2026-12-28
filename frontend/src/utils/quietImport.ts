// A lazy import whose caller shows its failure in place. Any other chunk that cannot be read reloads the page (a tab
// opened before a deploy), which would lose what an editor has not saved.

let quiet = 0

export async function quietImport<T>(load: () => Promise<T>): Promise<T> {
  quiet += 1
  try {
    return await load()
  } finally {
    quiet -= 1
  }
}

// when this tab last reloaded for a file it could not read
const RELOADED_KEY = 'kubeast:preload-reloaded'
// A file still unread this soon after a reload is not coming with the next one either. By the clock: after a reload most
// files do load, so a load that worked says nothing of the one that did not.
const RELOADED_MS = 60_000

/** Notes a reload in the tab's storage; false when one was noted within RELOADED_MS, or none can be noted. */
function noteReload(now: number): boolean {
  try {
    const tab = window.sessionStorage
    const since = now - Number(tab.getItem(RELOADED_KEY) ?? Number.NaN)
    if (since >= 0 && since < RELOADED_MS) return false
    tab.setItem(RELOADED_KEY, String(now))
    return true
  } catch {
    // no storage: nothing would stop the next page from reloading too
    return false
  }
}

/**
 * What the page does on vite:preloadError, which is sent before the import's promise is rejected: it reloads, once. A
 * reload not made leaves the rejection to the place that asked (its error boundary).
 */
export function onPreloadError(reload: () => void = () => window.location.reload(), now = Date.now()): void {
  if (quiet === 0 && noteReload(now)) reload()
}
