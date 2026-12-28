// A lazy import whose caller shows its failure in place. Any other chunk that cannot be read reloads the page (a tab
// opened before a deploy), which would lose what an editor has not saved.

// the failures such a caller shows, by the error itself: another file may fail while a quiet one is still on its way
const shown = new WeakSet<object>()

export async function quietImport<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (error) {
    if (typeof error === 'object' && error !== null) shown.add(error)
    throw error
  }
}

// the files this tab has reloaded for. Names of files carry a hash of what is in them, and the page's entry file is
// renamed with any of them, so a file unread after a reload is not coming with the next one, however long it took to fail.
const RELOADED_KEY = 'kubeast:preload-reloaded'
const MOST_KEPT = 50

/** Notes a reload in the tab's storage; false when one was made for this file already, or none can be noted. */
function noteReload(error: unknown): boolean {
  try {
    const tab = window.sessionStorage
    // Safari's message names no file: there it is once for the page's build
    const file = `${document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? ''} ${error instanceof Error ? error.message : ''}`
    const kept: unknown = JSON.parse(tab.getItem(RELOADED_KEY) ?? '[]')
    const files = Array.isArray(kept) ? kept : []
    if (files.includes(file)) return false
    tab.setItem(RELOADED_KEY, JSON.stringify([...files, file].slice(-MOST_KEPT)))
    return true
  } catch {
    // no storage: nothing would stop the next page from reloading too
    return false
  }
}

// when a navigation away began: WebKit fails the imports it cuts short, which are not files that are missing
let leftAt = -Infinity
// beforeunload can be answered with "stay", after which nothing says so
const LEAVING_FOR_MS = 10_000

export function watchLeaving(): void {
  window.addEventListener('beforeunload', () => { leftAt = Date.now() })
  window.addEventListener('pagehide', () => { leftAt = Infinity })
  // a page taken back from the back/forward cache
  window.addEventListener('pageshow', () => { leftAt = -Infinity })
}

/**
 * What the page does on vite:preloadError: it reloads, once for a file. A reload not made leaves the rejection to the
 * place that asked (its error boundary), as does a page being left, which counts nothing. The event is sent right
 * before the import is rejected with the same error, so whether a quiet import asked is known a task later.
 */
export function onPreloadError(error?: unknown, reload: () => void = () => window.location.reload()): void {
  setTimeout(() => {
    if (Date.now() - leftAt < LEAVING_FOR_MS) return
    if (!(typeof error === 'object' && error !== null && shown.has(error)) && noteReload(error)) reload()
  })
}
