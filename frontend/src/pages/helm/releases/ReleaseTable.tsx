import { RefObject } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Package } from '@/components/ui/icons'
import { utcTitle } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { LinkActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableFillerRows, TableHead, Th } from '@/components/ui/Table'
import type { HelmReleaseSummary } from '@/services/api'
import {
  formatUpdated,
  statusBadgeTone,
  HELM_DOCS_URL,
  HELM_INSTALL_GUIDE_URL,
  type SortKey,
  type SortDir,
} from './releaseHelpers'
import { Card } from '@/components/ui/Card'
import { useCluster } from '@/contexts/ClusterContext'

interface Props {
  paged: HelmReleaseSummary[]
  sortedCount: number
  // the search box holds text and the cluster has releases: none matching is not none installed
  searching?: boolean
  sortKey: SortKey
  sortDir: SortDir
  onSort: (key: NonNullable<SortKey>) => void
  currentPage: number
  totalPages: number
  rowsPerPage: number
  onPageChange: (page: number) => void
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
}

export default function ReleaseTable({
  searching = false,
  paged,
  sortedCount,
  sortKey,
  sortDir,
  onSort,
  currentPage,
  totalPages,
  rowsPerPage,
  onPageChange,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
}: Props) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { currentCluster } = useCluster()
  // a new tab starts on the cluster last picked in any tab, so the address names this one
  const at = currentCluster ? `?cluster=${encodeURIComponent(currentCluster)}` : ''

  if (sortedCount === 0) {
    return (
      <div className="flex-1 min-h-0 flex items-start">
        {searching
          ? <ResultSection size="small" className="w-full" title={t('common.noSearchResults', { defaultValue: 'No results found.' })} data-testid="helm-no-search-results" />
          : <EmptyState />}
      </div>
    )
  }

  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th low className="w-[140px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => onSort('namespace')}>
                {t('helmReleases.table.namespace')}
              </Th>
              <Th className="w-[200px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => onSort('name')}>
                {t('helmReleases.table.name')}
              </Th>
              <Th className="w-[90px]" data-col="revision" sort={sortKey === 'revision' && sortDir} onSort={() => onSort('revision')}>
                {t('helmReleases.table.revision')}
              </Th>
              <Th className="w-[130px]" data-col="status" sort={sortKey === 'status' && sortDir} onSort={() => onSort('status')}>
                {t('helmReleases.table.status')}
              </Th>
              <Th className="w-[180px]" data-col="chart" sort={sortKey === 'chart' && sortDir} onSort={() => onSort('chart')}>
                {t('helmReleases.table.chart')}
              </Th>
              <Th className="w-[120px]" data-col="chartVersion" sort={sortKey === 'chartVersion' && sortDir} onSort={() => onSort('chartVersion')}>
                {t('helmReleases.table.chartVersion')}
              </Th>
              <Th className="col-optional w-[120px]" data-col="appVersion" sort={sortKey === 'appVersion' && sortDir} onSort={() => onSort('appVersion')}>
                {t('helmReleases.table.appVersion')}
              </Th>
              <Th low className="w-[180px]" data-col="updated" sort={sortKey === 'updated' && sortDir} onSort={() => onSort('updated')}>
                {t('helmReleases.table.updated')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {paged.map((r, idx) => {
              const to = `/helm/releases/${encodeURIComponent(r.namespace)}/${encodeURIComponent(r.name)}${at}`
              return (
                <tr
                  key={`${r.namespace}/${r.name}`}
                  ref={idx === 0 ? firstRowRef : undefined}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  onClick={() => navigate(to)}
                >
                  <td className="col-low py-3 px-4 text-xs font-mono" title={r.namespace}>{r.namespace}</td>
                  <td className="py-3 px-4 font-medium text-fg-neutral">
                    {/* Link kept for cmd/middle-click new-tab;
                        stopPropagation so the row onClick does not
                        double-fire. */}
                    <Link to={to} className="hover:text-fg-brand" onClick={(e) => e.stopPropagation()}>
                      <span className="block truncate">{r.name}</span>
                    </Link>
                  </td>
                  <td className="py-3 px-4 text-xs font-mono">{r.revision}</td>
                  <td className="py-3 px-4">
                    <Badge tone={statusBadgeTone(r.status)}>{r.status}</Badge>
                  </td>
                  <td className="py-3 px-4 text-xs"><span className="block truncate">{r.chart || '-'}</span></td>
                  <td className="py-3 px-4 text-xs font-mono">{r.chartVersion || '-'}</td>
                  <td className="col-optional py-3 px-4 text-xs font-mono">{r.appVersion || '-'}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono text-fg-neutral-muted" title={utcTitle(r.updated)}>{formatUpdated(r.updated)}</td>
                </tr>
              )
            })}
          </TableBody>
          <TableFillerRows count={rowsPerPage - paged.length} columnCount={8} />
        </Table>
      </div>
      <ListPager columnsId="helm/releases" currentPage={currentPage} totalPages={totalPages} total={sortedCount} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </Card>
  )
}

function EmptyState() {
  const { t } = useTranslation()
  const link = (href: string, words: string) => (
    <LinkActionButton href={href} target="_blank" rel="noopener noreferrer" size="small" suffixIcon={<ExternalLink className="w-3 h-3" />}>
      {words}
    </LinkActionButton>
  )
  return (
    <ResultSection
      className="w-full"
      icon={<Package />}
      title={t('helmReleases.empty.title')}
      description={t('helmReleases.empty.description')}
      action={<>
        {link(HELM_DOCS_URL, t('helmReleases.empty.docs'))}
        {link(HELM_INSTALL_GUIDE_URL, t('helmReleases.empty.installGuide'))}
      </>}
    />
  )
}
