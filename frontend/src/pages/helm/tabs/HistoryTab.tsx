import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { History as HistoryIcon } from '@/components/ui/icons'
import { api } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePagedItems } from '@/hooks/usePagedItems'
import { ListPager } from '@/components/ui/TablePagination'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { formatTime, utcTitle } from '@/utils/time'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import RollbackModal from '../modals/RollbackModal'
import RevisionDetailModal from '../modals/RevisionDetailModal'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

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
    return <LoadingSection size={24} />
  }

  // a read that failed is not a release with no history: its reason, as a list says it, and a refusal as the lists say
  // one (the tab's layer says `history_refused`)
  if (historyQuery.isError && !historyQuery.data) {
    const refused = classifyReadFailure(historyQuery.error).refused
    return (
      <ResultSection size="small"
        tone="critical"
        data-testid={refused ? 'helm-history-refused' : 'helm-history-read-failed'}
        title={refused
          ? t('common.forbiddenEmpty', { defaultValue: 'You do not have permission to view {{resource}} in this cluster.', resource: forbiddenResourceFromUrl('/cluster/helm/releases') })
          : t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(historyQuery.error) })}
      />
    )
  }

  if (items.length === 0) {
    return <ResultSection size="small" title={t('helmReleaseDetail.history.empty')} />
  }

  const canRollback = has('resource.helm.rollback')

  return (
    <>
      {current === null && canRollback && (
        <p role="status" data-testid="helm-rollback-off" className="shrink-0 text-sm text-fg-warning-contrast break-words">
          {t('helmReleaseDetail.history.rollbackOff')}
        </p>
      )}
      <Card ref={containerRef} fill padding="none" className="overflow-hidden">
        <div ref={bodyRef} className="overflow-auto flex-1 min-h-0">
        <Table>
          <TableHead ref={theadRef} className="bg-bg-layer-default text-left">
            <tr>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.revision', 'Revision')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.status', 'Status')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.chart', 'Chart')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.app', 'App')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.updated', 'Updated')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.history.col.description', 'Description')}</th>
              <th className="px-3 py-2 w-px" />
            </tr>
          </TableHead>
          <TableBody>
            {paged.map((h, idx) => {
              const isCurrent = h.revision === current
              return (
                <tr
                  key={h.revision}
                  ref={idx === 0 ? firstRowRef : undefined}
                  className="hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => setInspectTarget(h.revision))}
                >
                  <td className="px-3 py-2 text-fg-neutral font-medium">
                    {h.revision}
                    {isCurrent && (
                      <Badge tone="informative" className="ml-2">
                        {t('helmReleaseDetail.history.current')}
                      </Badge>
                    )}
                  </td>
                  <td className="px-3 py-2 text-fg-neutral">{h.status}</td>
                  <td className="px-3 py-2 text-fg-neutral">{h.chartVersion}</td>
                  <td className="px-3 py-2 text-fg-neutral">{h.appVersion}</td>
                  <td className="px-3 py-2 text-fg-neutral-muted whitespace-nowrap" title={utcTitle(h.updated)}>
                    {formatTime(h.updated)}
                  </td>
                  <td className="px-3 py-2 text-fg-neutral">{h.description}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {!isCurrent && canRollback && (
                      <ActionButton
                        size="xsmall"
                        data-testid={`helm-rollback-${h.revision}`}
                        disabled={current === null}
                        title={current === null ? t('helmReleaseDetail.history.rollbackOff') : undefined}
                        onClick={(e) => {
                          // Stop the row's onClick from opening the
                          // inspect modal underneath the rollback one.
                          e.stopPropagation()
                          setRollbackTarget(h.revision)
                        }}
                        prefixIcon={<HistoryIcon className="w-3 h-3" />}
                      >
                        {t('helmReleaseDetail.rollback.button')}
                      </ActionButton>
                    )}
                  </td>
                </tr>
              )
            })}
          </TableBody>
        </Table>
        </div>
        <ListPager columnsId="helm/release-history" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="helm-history-pager" />
      </Card>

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
