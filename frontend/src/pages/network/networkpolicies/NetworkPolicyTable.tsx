// NetworkPolicy 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/network/NetworkPolicies.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의
// ref/rowsPerPage 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { NetworkPolicyInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  formatDefaultDeny,
  formatPolicyTypes,
  formatSelector,
  networkPolicyToRawJson,
  type SortKey,
} from './networkPolicyHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedPolicies: NetworkPolicyInfo[]
  sortedPoliciesLength: number
  isLoading: boolean
  showNamespaceColumn: boolean
  sortKey: SortKey
  setSortKey: Dispatch<SetStateAction<SortKey>>
  sortDir: 'asc' | 'desc'
  setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
  currentPage: number
  setCurrentPage: Dispatch<SetStateAction<number>>
  searching?: boolean
  totalPages: number
  rowsPerPage: number
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  openDetail: (args: OpenDetailArgs) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export function NetworkPolicyTable({
  pagedPolicies,
  sortedPoliciesLength,
  isLoading,
  showNamespaceColumn,
  sortKey,
  setSortKey,
  sortDir,
  setSortDir,
  currentPage,
  setCurrentPage,
  searching,
  totalPages,
  rowsPerPage,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
  openDetail,
  tr,
}: Props) {
  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
      return
    }
    setSortKey(null)
  }

  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1140} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low className="w-[180px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                  {tr('networkPoliciesPage.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('networkPoliciesPage.table.name', 'Name')}
              </Th>
              <Th className="w-[280px]" data-col="podSelector" sort={sortKey === 'podSelector' && sortDir} onSort={() => handleSort('podSelector')}>
                {tr('networkPoliciesPage.table.podSelector', 'Pod selector')}
              </Th>
              <Th className="w-[170px]" data-col="types" sort={sortKey === 'types' && sortDir} onSort={() => handleSort('types')}>
                {tr('networkPoliciesPage.table.types', 'Types')}
              </Th>
              <Th className="w-[120px]" data-col="ingressRules" sort={sortKey === 'ingressRules' && sortDir} onSort={() => handleSort('ingressRules')}>
                {tr('networkPoliciesPage.table.ingressRules', 'Ingress rules')}
              </Th>
              <Th className="w-[120px]" data-col="egressRules" sort={sortKey === 'egressRules' && sortDir} onSort={() => handleSort('egressRules')}>
                {tr('networkPoliciesPage.table.egressRules', 'Egress rules')}
              </Th>
              <Th className="w-[150px]" data-col="defaultDeny" sort={sortKey === 'defaultDeny' && sortDir} onSort={() => handleSort('defaultDeny')}>
                {tr('networkPoliciesPage.table.defaultDeny', 'Default deny')}
              </Th>
              <Th low className="w-[90px] whitespace-nowrap" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('networkPoliciesPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedPolicies.map((policy, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${policy.namespace}/${policy.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'NetworkPolicy',
                  name: policy.name,
                  namespace: policy.namespace,
                  rawJson: networkPolicyToRawJson(policy),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={policy.namespace}><span className="block truncate">{policy.namespace}</span></td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{policy.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatSelector(policy)}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{formatPolicyTypes(policy)}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{policy.ingress_rules || 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{policy.egress_rules || 0}</td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{formatDefaultDeny(policy)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(policy.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 8 : 7} label={tr('common.loading', 'Loading…')} />}

            {sortedPoliciesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 8 : 7} resource="networkpolicies" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedPolicies.length - (isLoading ? 5 : 0)} columnCount={7 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="network/networkpolicies" currentPage={currentPage} totalPages={totalPages} total={sortedPoliciesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
