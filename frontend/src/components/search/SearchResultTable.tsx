import { useState, useRef, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, ChevronLeft, ChevronRight, Copy, Check, ArrowUpDown, X, Download } from 'lucide-react'
import { copyText } from '@/utils/clipboard'
import { saveCsv } from '@/utils/csv'
import { searchCsvFile } from './searchCsv'
import { SearchResult, SearchSortKey, compareResults } from './searchEngine'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { detailTarget } from '@/components/resource-detail/crDetail'
import { SortButton } from '@/components/SortButton'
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

const ROW_HEIGHT = 41
const HEADER_HEIGHT = 41
const PAGINATION_HEIGHT = 44
const WARNING_HEIGHT = 44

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
    if (!containerRef.current) return
    const containerH = containerRef.current.clientHeight
    const overhead = HEADER_HEIGHT + PAGINATION_HEIGHT + (results.length > maxDisplay ? WARNING_HEIGHT : 0)
    const available = containerH - overhead
    const rows = Math.max(1, Math.floor(available / ROW_HEIGHT))
    setPageSize(rows)
  }, [results.length, maxDisplay])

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
    { key: 'kind', label: t('advancedSearch.colKind', 'Kind'), className: 'w-32' },
    { key: 'name', label: t('advancedSearch.colName', 'Name'), className: 'flex-1 min-w-0' },
    { key: 'namespace', label: t('advancedSearch.colNamespace', 'Namespace'), className: 'w-40' },
    { key: 'status', label: t('advancedSearch.colStatus', 'Status'), className: 'w-28' },
    { key: 'age', label: t('advancedSearch.colAge', 'Age'), className: 'w-20' },
  ]

  const statusColor = (s: string) => {
    const lower = s.toLowerCase()
    if (['running', 'ready', 'active', 'bound', 'succeeded', 'available'].some(k => lower.includes(k)))
      return 'text-emerald-400'
    if (['pending', 'waiting', 'creating'].some(k => lower.includes(k)))
      return 'text-amber-400'
    if (['failed', 'error', 'crashloop', 'notready', 'terminating'].some(k => lower.includes(k)))
      return 'text-red-400'
    return 'text-slate-400'
  }

  if (results.length === 0) return null

  return (
    <div ref={containerRef} data-list-card="" className="flex flex-col flex-1 min-h-0">
      {results.length > maxDisplay && (
        <div className="shrink-0 mb-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 text-sm">
          {t('advancedSearch.tooManyResults', 'Found {{total}} results. Showing first {{max}}.', {
            total: results.length,
            max: maxDisplay,
          })}
        </div>
      )}

      <div className="flex-[0_1_auto] min-h-0 rounded-xl border border-hairline bg-slate-800 overflow-auto">
        <table className="w-full text-sm table-fixed">
          <thead>
            <tr className="bg-slate-800/95">
              {columns.map(col => (
                <th
                  key={col.key}
                  className={`px-4 py-2.5 text-left text-xs font-semibold text-slate-400 cursor-pointer hover:text-slate-200 transition-colors ${col.className}`}
                  {...sortHead(col.key)}
                >
                  <SortButton className="flex items-center gap-1 [text-align:inherit]">
                    {col.label}
                    <ArrowUpDown className={`w-3 h-3 ${sortKey === col.key ? 'text-primary-400' : 'text-slate-600'}`} />
                  </SortButton>
                </th>
              ))}
              <th className="px-4 py-2.5 text-right text-xs font-semibold text-slate-400 w-24">
                {t('advancedSearch.colActions', 'Actions')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {pageItems.map((item, i) => {
              const globalIdx = safePage * pageSize + i
              return (
                <tr
                  key={`${item.kind}-${item.namespace}-${item.name}-${i}`}
                  className="hover:bg-slate-700/30 transition-colors h-[41px]"
                >
                  <td className="px-4 py-2">
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-700/50 text-xs font-medium text-slate-300">
                      {item.kind}
                    </span>
                  </td>
                  <td className="px-4 py-2 font-medium text-ink truncate max-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <button
                        onClick={() => openResult(item)}
                        className="truncate text-primary-400 hover:text-primary-300 hover:underline transition-colors text-left"
                      >
                        {item.name}
                      </button>
                      <button
                        onClick={() => void copyName(item.name, globalIdx)}
                        className="shrink-0 p-0.5 text-slate-500 hover:text-ink transition-colors"
                        title={notCopiedIdx === globalIdx ? t('common.copyFailed', 'Not copied: the browser did not take it. Select the text and copy it yourself.') : t('advancedSearch.copyName', 'Copy name')}
                      >
                        {copiedIdx === globalIdx ? <Check className="w-3 h-3 text-emerald-400" /> : notCopiedIdx === globalIdx ? <X className="w-3 h-3 text-red-400" /> : <Copy className="w-3 h-3" />}
                      </button>
                      {(copiedIdx === globalIdx || notCopiedIdx === globalIdx) && (
                        <span role="status" data-testid="search-copy-result" className={`shrink-0 text-[10px] ${copiedIdx === globalIdx ? 'text-emerald-300' : 'text-red-400'}`}>
                          {copiedIdx === globalIdx ? t('common.copied', 'Copied') : t('common.notCopied', 'Not copied')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2 text-slate-400 truncate">
                    {item.namespace && item.namespace !== '-' ? (
                      <button
                        onClick={() => openDetail({ kind: 'Namespace', name: item.namespace, rawJson: undefined })}
                        className="text-slate-400 hover:text-primary-400 hover:underline transition-colors"
                      >
                        {item.namespace}
                      </button>
                    ) : '-'}
                  </td>
                  <td className={`px-4 py-2 font-medium ${statusColor(item.status ?? '-')}`}>
                    {item.status}
                  </td>
                  <td className="px-4 py-2 text-slate-500">{item.age}</td>
                  <td className="px-4 py-2 text-right">
                    <button
                      onClick={() => openResult(item)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-ink btn-secondary focus-visible:outline-2 focus-visible:outline-primary-400 transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {t('advancedSearch.detail', 'Detail')}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="shrink-0 flex flex-wrap gap-2 items-center justify-between pt-2 px-1" data-testid="search-pager">
        <span className="text-xs text-slate-500" data-testid="search-page-info">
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
            <span className="text-xs text-amber-400" data-testid="search-csv-partial">
              {t('advancedSearch.csvPartial', { defaultValue: 'Only the first {{limit}} of {{types}} are in the file.', limit: cut[0].limit.toLocaleString('en-US'), types: cut.map((c) => c.type).join(', ') })}
            </span>
          )}
          {failed.length > 0 && (
            <span className="text-xs text-amber-400" data-testid="search-csv-failed">
              {t('advancedSearch.csvFailed', { defaultValue: 'Not all of {{types}} is in the file: the read failed.', types: failed.join(', ') })}
            </span>
          )}
          <button
            type="button"
            onClick={() => { const file = searchCsvFile(sorted, cut, failed); saveCsv(file.text, file.name) }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-ink btn-secondary focus-visible:outline-2 focus-visible:outline-primary-400 transition-colors"
            data-testid="search-csv"
          >
            <Download className="w-3.5 h-3.5" />
            {t('advancedSearch.downloadCsv', 'Download CSV')}
          </button>
        </div>
        {/* list-pager-pages: the page buttons end clear of the floating chat button, as a list footer's do (index.css) */}
        <div className="list-pager-pages flex items-center gap-1">
          <button
            onClick={() => setPage(p => Math.max(0, p - 1))}
            disabled={safePage === 0}
            aria-label={t('common.prev', 'Previous')}
            title={t('common.prev', 'Previous')}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 btn-secondary focus-visible:outline-2 focus-visible:outline-primary-400 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
            disabled={safePage >= totalPages - 1}
            aria-label={t('common.next', 'Next')}
            title={t('common.next', 'Next')}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 btn-secondary focus-visible:outline-2 focus-visible:outline-primary-400 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
