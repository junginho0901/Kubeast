import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { History as HistoryIcon, Loader2 } from 'lucide-react'
import { api } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePagedItems } from '@/hooks/usePagedItems'
import { ListPager } from '@/components/ListPager'
import { formatTime, utcTitle } from '@/utils/time'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import RollbackModal from '../modals/RollbackModal'
import RevisionDetailModal from '../modals/RevisionDetailModal'
import { openOnPress } from '@/components/openOnPress'

export default function HistoryTab({
  namespace,
  name,
  currentRevision,
  releaseNotReadAgain = false,
}: {
  namespace: string
  name: string
  currentRevision: number
  /** the release shown is one held from before a read again that failed: its revision may be an old one */
  releaseNotReadAgain?: boolean
}) {
  const { t } = useTranslation()
  const { has } = usePermission()
  const [rollbackTarget, setRollbackTarget] = useState<number | null>(null)
  const [inspectTarget, setInspectTarget] = useState<number | null>(null)

  const historyQuery = useQuery({
    queryKey: ['helm-history', namespace, name],
    queryFn: () => api.helm.getHistory(namespace, name),
    enabled: !!namespace && !!name,
  })

  // newest first, whatever order the release storage returned; a release with no history limit keeps hundreds, so a
  // page at a time, fitted to the screen as the list pages
  const items = useMemo(() => [...(historyQuery.data ?? [])].sort((a, b) => b.revision - a.revision), [historyQuery.data])
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: items.length })
  const { items: paged, page, totalPages, total, setPage } = usePagedItems(items, rowsPerPage, `${namespace}/${name}`)
  // while the release could not be read again, the history's newest revision is the current one, if this history was
  // read and is not older than the release held; else it is not known, and no rollback is offered (null)
  const newest = historyQuery.isError || historyQuery.isFetching ? undefined : items[0]?.revision
  const current = !releaseNotReadAgain ? currentRevision : newest !== undefined && newest >= currentRevision ? newest : null

  if (historyQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-10 text-slate-400">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    )
  }

  // a read that failed is not a release with no history: its reason, as a list says it, and a refusal as the lists say
  // one (the tab's layer says `history_refused`)
  if (historyQuery.isError && !historyQuery.data) {
    const refused = classifyReadFailure(historyQuery.error).refused
    return (
      <p role="alert" data-testid={refused ? 'helm-history-refused' : 'helm-history-read-failed'} className="text-sm text-red-400 break-words">
        {refused
          ? t('common.forbiddenEmpty', { defaultValue: 'You do not have permission to view {{resource}} in this cluster.', resource: forbiddenResourceFromUrl('/cluster/helm/releases') })
          : t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(historyQuery.error) })}
      </p>
    )
  }

  if (items.length === 0) {
    return <div className="text-sm text-slate-400">{t('helmReleaseDetail.history.empty')}</div>
  }

  const canRollback = has('resource.helm.rollback')

  return (
    <>
      {current === null && canRollback && (
        <p role="status" data-testid="helm-rollback-off" className="shrink-0 text-sm text-amber-300 break-words">
          {t('helmReleaseDetail.history.rollbackOff')}
        </p>
      )}
      <div ref={containerRef} className="flex-1 min-h-0 flex flex-col rounded-xl border border-hairline">
        <div ref={bodyRef} className="overflow-auto flex-1 min-h-0">
        <table className="w-full text-sm">
          <thead ref={theadRef} className="bg-slate-800 text-slate-400 text-left">
            <tr>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.revision', 'Revision')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.status', 'Status')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.chart', 'Chart')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.app', 'App')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.updated', 'Updated')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.description', 'Description')}</th>
              <th className="px-3 py-2 w-px" />
            </tr>
          </thead>
          <tbody className="bg-slate-900/40 divide-y divide-hairline">
            {paged.map((h, idx) => {
              const isCurrent = h.revision === current
              return (
                <tr
                  key={h.revision}
                  ref={idx === 0 ? firstRowRef : undefined}
                  className="hover:bg-slate-800/60 cursor-pointer"
                  {...openOnPress(() => setInspectTarget(h.revision))}
                >
                  <td className="px-3 py-2 text-ink font-medium">
                    {h.revision}
                    {isCurrent && (
                      <span className="ml-2 rounded bg-slate-700/50 px-1.5 py-0.5 text-xs text-primary-300">
                        {t('helmReleaseDetail.history.current')}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-300">{h.status}</td>
                  <td className="px-3 py-2 text-slate-300">{h.chartVersion}</td>
                  <td className="px-3 py-2 text-slate-300">{h.appVersion}</td>
                  <td className="px-3 py-2 text-slate-400 whitespace-nowrap" title={utcTitle(h.updated)}>
                    {formatTime(h.updated)}
                  </td>
                  <td className="px-3 py-2 text-slate-300">{h.description}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {!isCurrent && canRollback && (
                      <button
                        type="button"
                        data-testid={`helm-rollback-${h.revision}`}
                        disabled={current === null}
                        title={current === null ? t('helmReleaseDetail.history.rollbackOff') : undefined}
                        onClick={(e) => {
                          // Stop the row's onClick from opening the
                          // inspect modal underneath the rollback one.
                          e.stopPropagation()
                          setRollbackTarget(h.revision)
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-200 hover:bg-amber-500/20 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                      >
                        <HistoryIcon className="w-3 h-3" />
                        {t('helmReleaseDetail.rollback.button')}
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        </div>
        <ListPager columnsId="helm/release-history" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="helm-history-pager" />
      </div>

      {rollbackTarget !== null && (
        <RollbackModal
          namespace={namespace}
          name={name}
          targetRevision={rollbackTarget}
          onClose={() => setRollbackTarget(null)}
        />
      )}

      {inspectTarget !== null && (
        <RevisionDetailModal
          namespace={namespace}
          name={name}
          revision={inspectTarget}
          currentRevision={current}
          onClose={() => setInspectTarget(null)}
        />
      )}
    </>
  )
}
