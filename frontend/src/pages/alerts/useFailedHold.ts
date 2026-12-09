import { useState } from 'react'

// The rows a page asks for come from its height, and a failure line changes that height, so a failed read (a refusal or
// any other error) must not ask again with another row count (a new key, a new request, the line gone, the height back,
// and round again). While the read fails the row count it failed with stays; the next answer that is not a failure lets it go.
export function useFailedHold(rowsPerPage: number) {
  const [held, setHeld] = useState<number | null>(null)
  const perPage = held ?? rowsPerPage
  const settle = (failed: boolean, fetching: boolean) => {
    if (failed && held === null) setHeld(perPage)
    else if (!failed && !fetching && held !== null) setHeld(null)
  }
  return { perPage, settle }
}
