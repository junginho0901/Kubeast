/** The kinds a list could not show, for the floating chat's summary: it keeps the first 300 characters, so with both kinds of gap the counts come before the names. */
export function kindGapsText(forbidden: string[], failed: string[]): string {
  return `${forbidden.length && failed.length ? ` · not read: ${failed.length} failed to load, ${forbidden.length} without permission` : ''}${
    forbidden.length ? ` · kinds without permission to view: ${forbidden.join(', ')}` : ''
  }${failed.length ? ` · kinds that could not be loaded: ${failed.join(', ')}` : ''}`
}
