import { useState, useRef, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, ChevronLeft, ChevronRight, Copy, Check, X, Download } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { copyText } from '@/utils/clipboard'
import { saveCsv } from '@/utils/csv'
import { searchCsvFile } from './searchCsv'
import { SearchResult, SearchSortKey, compareResults } from './searchEngine'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { detailTarget } from '@/components/resource-detail/crDetail'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface Props {
  results: SearchResult[]
  maxDisplay?: number
  // the types the read of the objects cut at the server's limit: the file holds only what was read of them
  cut?: { type: string; limit: number }[]
  // the types whose read failed (all of it or a later page): the file holds none of them or only what came before
  failed?: string[]
}

type SortKey = SearchSortKey
type SortDir = 'asc' | 'desc'

// for a row that is not drawn yet; everything else is read from what is drawn
const ROW_HEIGHT = 40

/** How many rows fit: the height of `root` less what is drawn around the rows (the notice, the pager, their margins, the
 *  table's head and its box's border), by the drawn row height. Fractions count: a row is not a whole number of pixels. */
function rowsThatFit(root: HTMLElement): number {
  const height = (el: Element | null | undefined) => el?.getBoundingClientRect().height ?? 0
  const box = root.querySelector<HTMLElement>('[data-search-box]')
  let around = height(box?.querySelector('thead')) + (box ? box.offsetHeight - box.clientHeight : 0)
  for (const el of Array.from(root.children)) {
    if (el === box) continue
    const style = getComputedStyle(el)
    around += height(el) + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
  }
  // the tallest: the first row is half a line's border shorter than the ones under it
  const row = Math.max(0, ...Array.from(box?.querySelectorAll('tbody tr') ?? [], height)) || ROW_HEIGHT
  return Math.max(1, Math.floor((root.clientHeight - around) / row))
}

export default function SearchResultTable({ results, maxDisplay = 500, cut = [], failed = [] }: Props) {
  const { t } = useTranslation()
  const { open: openDetail } = useResourceDetail()
  // the object's apiVersion goes along, so a Kind two groups serve opens the right group's object
  const openResult = (item: SearchResult) => openDetail(detailTarget(
    item.kind, item.name, item.namespace || undefined, typeof item.raw?.apiVersion === 'string' ? item.raw.apiVersion : undefined, item.raw,
  ))
  const containerRef = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState(0)
  const [sortKey, setSortKey] = useState<SortKey>('name')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const [notCopiedIdx, setNotCopiedIdx] = useState<number | null>(null)
  const [pageSize, setPageSize] = useState(15)

  const calcPageSize = useCallback(() => {
    if (containerRef.current) setPageSize(rowsThatFit(containerRef.current))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the notice above the rows and the ones beside the pager come and go with these
  }, [results.length, maxDisplay, cut.length, failed.length])

  useEffect(() => {
    calcPageSize()
    const obs = new ResizeObserver(calcPageSize)
    if (containerRef.current) obs.observe(containerRef.current)
    return () => obs.disconnect()
  }, [calcPageSize])

  const sorted = [...results].sort((a, b) => {
    const cmp = compareResults(a, b, sortKey)
    return sortDir === 'asc' ? cmp : -cmp
  })

  const capped = Math.min(sorted.length, maxDisplay)
  const totalPages = Math.max(1, Math.ceil(capped / pageSize))
  const safePage = Math.min(page, totalPages - 1)
  const pageItems = sorted.slice(safePage * pageSize, Math.min((safePage + 1) * pageSize, maxDisplay))

  useEffect(() => { setPage(0) }, [results])

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortKey(key); setSortDir('asc') }
    setPage(0)
  }
  const sortHead = sortHeaderProps(sortKey, sortDir, toggleSort)

  // the result stays on the row last copied until the next copy, as a pressed button's result does on every screen
  const copyName = async (name: string, idx: number) => {
    const ok = await copyText(name)
    setCopiedIdx(ok ? idx : null)
    setNotCopiedIdx(ok ? null : idx)
  }

  const columns: { key: SortKey; label: string; className: string }[] = [
    { key: 'kind', label: t('advancedSearch.colKind', 'Kind'), className: 'w-[8rem]' },
    { key: 'name', label: t('advancedSearch.colName', 'Name'), className: 'flex-1 min-w-0' },
    { key: 'namespace', label: t('advancedSearch.colNamespace', 'Namespace'), className: 'w-[10rem]' },
    { key: 'status', label: t('advancedSearch.colStatus', 'Status'), className: 'w-[10rem]' },
    { key: 'age', label: t('advancedSearch.colAge', 'Age'), className: 'w-[6rem] whitespace-nowrap' },
  ]

  const statusColor = (s: string) => {
    const lower = s.toLowerCase()
    if (['running', 'ready', 'active', 'bound', 'succeeded', 'available'].some(k => lower.includes(k)))
      return 'text-fg-positive'
    if (['pending', 'waiting', 'creating'].some(k => lower.includes(k)))
      return 'text-fg-warning'
    if (['failed', 'error', 'crashloop', 'notready', 'terminating'].some(k => lower.includes(k)))
      return 'text-fg-critical'
    return 'text-fg-neutral-muted'
  }

  if (results.length === 0) return null

  return (
    <div ref={containerRef} data-list-card="" className="flex flex-col flex-1 min-h-0">
      {results.length > maxDisplay && (
        <Callout tone="warning" className="shrink-0 mb-2">
          {t('advancedSearch.tooManyResults', 'Found {{total}} results. Showing first {{max}}.', {
            total: results.length,
            max: maxDisplay,
          })}
        </Callout>
      )}

      <div data-search-box="" className="flex-[0_1_auto] min-h-0 rounded-xl border border-stroke-neutral-muted bg-bg-layer-default overflow-auto">
        <Table minWidth="51rem" fixed>
          <TableHead>
            <tr className="bg-bg-layer-default/95">
              {columns.map(col => (
                <Th
                  key={col.key}
                  className={`text-xs font-semibold ${col.className}`}
                  {...sortHead(col.key)}
                  sort={sortKey === col.key ? sortDir : false}
                >
                  {col.label}
                </Th>
              ))}
              <Th align="right" className="w-[6rem] text-xs font-semibold">
                {t('advancedSearch.colActions', 'Actions')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pageItems.map((item, i) => {
              const globalIdx = safePage * pageSize + i
              return (
                <tr
                  key={`${item.kind}-${item.namespace}-${item.name}-${i}`}
                  className="hover:bg-bg-neutral-weak/30 transition-colors h-[40px]"
                >
                  <td className="px-4 py-2">
                    <Badge>{item.kind}</Badge>
                  </td>
                  <td className="px-4 py-2 font-medium text-fg-neutral truncate max-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <LinkButton
                        onClick={() => openResult(item)}
                        className="truncate text-left"
                      >
                        {item.name}
                      </LinkButton>
                      <IconButton
                        size="tiny"
                        onClick={() => void copyName(item.name, globalIdx)}
                        className="shrink-0"
                        aria-label={t('advancedSearch.copyName', 'Copy name')}
                        title={notCopiedIdx === globalIdx ? t('common.copyFailed', 'Not copied: the browser did not take it. Select the text and copy it yourself.') : t('advancedSearch.copyName', 'Copy name')}
                        icon={copiedIdx === globalIdx ? <Check className="w-3 h-3 text-fg-positive" /> : notCopiedIdx === globalIdx ? <X className="w-3 h-3 text-fg-critical" /> : <Copy className="w-3 h-3" />}
                      />
                      {(copiedIdx === globalIdx || notCopiedIdx === globalIdx) && (
                        <span role="status" data-testid="search-copy-result" className={`shrink-0 text-t1 ${copiedIdx === globalIdx ? 'text-fg-positive-contrast' : 'text-fg-critical'}`}>
                          {copiedIdx === globalIdx ? t('common.copied', 'Copied') : t('common.notCopied', 'Not copied')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2 text-fg-neutral-muted truncate">
                    {item.namespace && item.namespace !== '-' ? (
                      <LinkButton
                        tone="neutral"
                        onClick={() => openDetail({ kind: 'Namespace', name: item.namespace, rawJson: undefined })}
                      >
                        {item.namespace}
                      </LinkButton>
                    ) : '-'}
                  </td>
                  <td className={`px-4 py-2 font-medium truncate ${statusColor(item.status ?? '-')}`} title={item.status}>
                    {item.status}
                  </td>
                  <td className="px-4 py-2 text-fg-neutral-subtle">{item.age}</td>
                  <td className="px-4 py-2 text-right">
                    <ActionButton
                      size="xsmall"
                      onClick={() => openResult(item)}
                      prefixIcon={<Eye className="w-3.5 h-3.5" />}
                    >
                      {t('advancedSearch.detail', 'Detail')}
                    </ActionButton>
                  </td>
                </tr>
              )
            })}
          </TableBody>
        </Table>
      </div>

      {/* Pagination */}
      <div className="shrink-0 flex flex-wrap gap-2 items-center justify-between pt-2 pl-1 pr-3" data-testid="search-pager">
        <span className="text-xs text-fg-neutral-subtle" data-testid="search-page-info">
          {t('common.paginationRange', {
            start: safePage * pageSize + 1,
            end: Math.min((safePage + 1) * pageSize, capped),
            total: capped,
            defaultValue: 'Showing {{start}}-{{end}} of {{total}}',
          })}
          {totalPages > 1 && ` (${t('advancedSearch.page', 'Page {{current}} of {{total}}', { current: safePage + 1, total: totalPages })})`}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {cut.length > 0 && (
            <span className="text-xs text-fg-warning" data-testid="search-csv-partial">
              {t('advancedSearch.csvPartial', { defaultValue: 'Only the first {{limit}} of {{types}} are in the file.', limit: cut[0].limit.toLocaleString('en-US'), types: cut.map((c) => c.type).join(', ') })}
            </span>
          )}
          {failed.length > 0 && (
            <span className="text-xs text-fg-warning" data-testid="search-csv-failed">
              {t('advancedSearch.csvFailed', { defaultValue: 'Not all of {{types}} is in the file: the read failed.', types: failed.join(', ') })}
            </span>
          )}
          <ActionButton
            size="xsmall"
            onClick={() => { const file = searchCsvFile(sorted, cut, failed); saveCsv(file.text, file.name) }}
            data-testid="search-csv"
            prefixIcon={<Download className="w-3.5 h-3.5" />}
          >
            {t('advancedSearch.downloadCsv', 'Download CSV')}
          </ActionButton>
        </div>
        {/* list-pager-pages: the page buttons end clear of the floating chat button, as a list footer's do (index.css) */}
        <div className="list-pager-pages flex items-center gap-1">
          <ActionButton
            size="xsmall"
            onClick={() => setPage(p => Math.max(0, p - 1))}
            disabled={safePage === 0}
            aria-label={t('common.prev', 'Previous')}
            title={t('common.prev', 'Previous')}
            className="px-2"
          >
            <ChevronLeft className="w-4 h-4" />
          </ActionButton>
          <ActionButton
            size="xsmall"
            onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
            disabled={safePage >= totalPages - 1}
            aria-label={t('common.next', 'Next')}
            title={t('common.next', 'Next')}
            className="px-2"
          >
            <ChevronRight className="w-4 h-4" />
          </ActionButton>
        </div>
      </div>
    </div>
  )
}
