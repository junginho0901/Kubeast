import { useState } from 'react'

// The rows a page asks for come from its height, and a refusal notice changes that height, so a refused read must not
// ask again with another row count (a new key, a new request, the notice gone, the height back, and round again).
// While the read is refused the row count it was refused with stays; the next answer that is not a refusal lets it go.
export function useRefusedHold(rowsPerPage: number) {
  const [held, setHeld] = useState<number | null>(null)
  const perPage = held ?? rowsPerPage
  const settle = (refused: boolean, fetching: boolean) => {
    if (refused && held === null) setHeld(perPage)
    else if (!refused && !fetching && held !== null) setHeld(null)
  }
  return { perPage, settle }
}
