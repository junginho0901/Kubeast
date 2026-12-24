import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Tx } from './DetailCommon'
import { ActionButton } from '@/components/ui/ActionButton'
import { Divider } from '@/components/ui/Divider'

// Paginate a list inline. Returns the current page slice + a navigation node
// that hides itself when the list fits in one page. Matches NamespaceInfo's
// existing pager UX so all detail-modal inner tables look consistent.
export function usePagination<T>(items: T[], pageSize = 10): {
  items: T[]
  page: number
  totalPages: number
  total: number
  nav: ReactNode
} {
  const [page, setPage] = useState(1)
  const total = Array.isArray(items) ? items.length : 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const paged = useMemo(() => {
    if (!Array.isArray(items)) return [] as T[]
    const start = (page - 1) * pageSize
    return items.slice(start, start + pageSize)
  }, [items, page, pageSize])

  const start = total === 0 ? 0 : (page - 1) * pageSize + 1
  const end = Math.min(page * pageSize, total)
  const nav = total <= pageSize ? null : (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-neutral-muted mt-2">
      <Divider className="w-full" />
      <span>{start}-{end} / {total}</span>
      <div className="flex gap-1">
        <ActionButton
          size="tiny"
          onClick={() => setPage((p) => Math.max(1, p - 1))}
          disabled={page <= 1}
          className="min-h-6"
        >
          <Tx>Prev</Tx></ActionButton>
        <ActionButton
          size="tiny"
          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          disabled={page >= totalPages}
          className="min-h-6"
        >
          <Tx>Next</Tx></ActionButton>
      </div>
    </div>
  )

  return { items: paged, page, totalPages, total, nav }
}
