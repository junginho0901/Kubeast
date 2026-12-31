// StorageClasses 페이지의 검색 필터
//
// frontend/src/pages/storage/StorageClasses.tsx 의 Search input 추출.
// StorageClass 는 cluster-scoped 라 namespace dropdown 없음 (search 만).

import type { Dispatch, ReactNode, SetStateAction } from 'react'
import { ListFilterRow } from '@/components/ListFilterRow'
import { SearchInput } from '@/components/ui/SearchInput'

interface Props {
  searchQuery: string
  setSearchQuery: Dispatch<SetStateAction<string>>
  searchPlaceholder: string
  app?: ReactNode
}

export function StorageClassFilters({
  searchQuery,
  setSearchQuery,
  searchPlaceholder,
  app,
}: Props) {
  return (
    <ListFilterRow
      search={
        <SearchInput
          size="small"
          className="w-full"
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          value={searchQuery}
          onValueChange={setSearchQuery}
        />
      }
      app={app}
    />
  )
}
