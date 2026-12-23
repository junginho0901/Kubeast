import { useState } from 'react'

/** The rows of one page of `perPage`, and the page now shown (held to the pages there are when the rows change). */
export function usePaged<T>(rows: T[], perPage: number): { shown: T[]; page: number; pages: number; setPage: (p: number) => void } {
  const [asked, setPage] = useState(0)
  const pages = Math.max(1, Math.ceil(rows.length / perPage))
  const page = Math.min(asked, pages - 1)
  return { shown: rows.slice(page * perPage, (page + 1) * perPage), page, pages, setPage }
}
