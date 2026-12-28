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

/**
 * What the page does on vite:preloadError, which is sent before the import's promise is rejected: it reloads, once for a
 * file. A reload not made leaves the rejection to the place that asked (its error boundary).
 */
export function onPreloadError(error?: unknown, reload: () => void = () => window.location.reload()): void {
  if (quiet === 0 && noteReload(error)) reload()
}
