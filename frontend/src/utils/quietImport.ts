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

/** What the page does on vite:preloadError, which is sent before the import's promise is rejected. */
export function onPreloadError(reload: () => void = () => window.location.reload()): void {
  if (quiet === 0) reload()
}
