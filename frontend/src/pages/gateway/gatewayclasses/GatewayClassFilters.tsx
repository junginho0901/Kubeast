// GatewayClasses 페이지의 검색 필터
//
// frontend/src/pages/gateway/GatewayClasses.tsx 의 Search input 추출.
// GatewayClass 는 cluster-scoped 라 namespace dropdown 없음 (search 만).
// IngressClassFilters 와 동일 패턴.

import type { Dispatch, SetStateAction } from 'react'
import { SearchInput } from '@/components/ui/SearchInput'

interface Props {
  searchQuery: string
  setSearchQuery: Dispatch<SetStateAction<string>>
  searchPlaceholder: string
}

export function GatewayClassFilters({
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
