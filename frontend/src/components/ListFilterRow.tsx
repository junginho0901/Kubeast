import type { ReactNode } from 'react'

// A list screen's search row. With an application choice the search box takes two columns of four, three without a
// namespace choice, so the application is in the same place on every list.
export function ListFilterRow({ search, namespace, app }: { search: ReactNode; namespace?: ReactNode; app?: ReactNode }) {
  return (
    <div className={`grid grid-cols-1 ${app ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-3 shrink-0`} data-testid="list-filter-row">
      <div className={`min-w-0 ${app && !namespace ? 'lg:col-span-3' : 'lg:col-span-2'}`}>{search}</div>
      {namespace && <div className="min-w-0">{namespace}</div>}
      {app && <div className="min-w-0">{app}</div>}
    </div>
  )
}
