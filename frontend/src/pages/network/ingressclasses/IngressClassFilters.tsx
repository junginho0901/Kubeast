// IngressClasses 페이지의 검색 필터
//
// frontend/src/pages/network/IngressClasses.tsx 의 Search input 추출.
// IngressClass 는 cluster-scoped 라 namespace dropdown 없음 (search 만).

import type { Dispatch, SetStateAction } from 'react'
import { SearchInput } from '@/components/ui/SearchInput'

interface Props {
  searchQuery: string
  setSearchQuery: Dispatch<SetStateAction<string>>
  searchPlaceholder: string
}

export function IngressClassFilters({
  searchQuery,
  setSearchQuery,
  searchPlaceholder,
}: Props) {
  return (
    <SearchInput
      size="small"
      className="shrink-0"
      placeholder={searchPlaceholder}
      aria-label={searchPlaceholder}
      value={searchQuery}
      onValueChange={setSearchQuery}
    />
  )
}
