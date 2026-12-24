// StorageClasses 페이지의 검색 필터
//
// frontend/src/pages/storage/StorageClasses.tsx 의 Search input 추출.
// StorageClass 는 cluster-scoped 라 namespace dropdown 없음 (search 만).

import type { Dispatch, SetStateAction } from 'react'
import { SearchInput } from '@/components/ui/SearchInput'

interface Props {
  searchQuery: string
  setSearchQuery: Dispatch<SetStateAction<string>>
  searchPlaceholder: string
}

export function StorageClassFilters({
  searchQuery,
  setSearchQuery,
  searchPlaceholder,
}: Props) {
  return (
    <div className="grid grid-cols-1 gap-3 shrink-0">
      <div>
        <SearchInput size="small"
        aria-label={searchPlaceholder}
        placeholder={searchPlaceholder}
        value={searchQuery}
        onValueChange={setSearchQuery}
      />
      </div>
    </div>
  )
}
