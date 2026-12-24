import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { ListPager } from '@/components/ui/TablePagination'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePagedItems } from '@/hooks/usePagedItems'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

const NO_RESOURCES: never[] = []

export default function ResourcesTab({ namespace, name }: { namespace: string; name: string }) {
  const { t } = useTranslation()
  const { open } = useResourceDetail()
  const q = useQuery({
    queryKey: ['helm-resources', namespace, name],
    queryFn: () => api.helm.getResources(namespace, name),
    enabled: !!namespace && !!name,
  })

  // a big chart makes hundreds of objects: a page at a time, fitted to the screen as the list pages
  const items = q.data ?? NO_RESOURCES
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: items.length })
  const { items: paged, page, totalPages, total, setPage } = usePagedItems(items, rowsPerPage, `${namespace}/${name}`)

  if (q.isLoading) {
    return <LoadingSection size={24} />
  }

  // a read that failed is not a release with no objects: its reason, as a list says it, and a refusal as the lists say
  // one (the tab's layer says `resources_refused`)
  if (q.isError && !q.data) {
    const refused = classifyReadFailure(q.error).refused
    return (
      <ResultSection size="small"
        tone="critical"
        data-testid={refused ? 'helm-resources-refused' : 'helm-resources-read-failed'}
        title={refused
          ? t('common.forbiddenEmpty', { defaultValue: 'You do not have permission to view {{resource}} in this cluster.', resource: forbiddenResourceFromUrl('/cluster/helm/releases') })
          : t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(q.error) })}
      />
    )
  }

  if (items.length === 0) {
    return <ResultSection size="small" title={t('helmReleaseDetail.resources.empty')} />
  }

  return (
    <Card ref={containerRef} fill padding="none" className="overflow-hidden">
      <div ref={bodyRef} className="overflow-auto flex-1 min-h-0">
        <Table>
          <TableHead ref={theadRef} className="bg-bg-layer-default text-left">
            <tr>
              <th className="px-3 py-2">{t('helmReleaseDetail.resources.col.kind', 'Kind')}</th>
              <th className="px-3 py-2">API version</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.resources.col.name', 'Name')}</th>
              <th className="px-3 py-2">{t('helmReleaseDetail.resources.col.namespace', 'Namespace')}</th>
            </tr>
          </TableHead>
          <TableBody>
            {paged.map((r, i) => (
              <tr
                key={`${r.kind}/${r.namespace ?? ''}/${r.name}/${i}`}
                ref={i === 0 ? firstRowRef : undefined}
                className="hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() =>
                  open({
                    kind: r.kind,
                    name: r.name,
                    namespace: r.namespace,
                    apiVersion: r.apiVersion,
                  })
                )}
              >
                <td className="px-3 py-2 text-fg-neutral">{r.kind}</td>
                <td className="px-3 py-2 text-fg-neutral-muted">{r.apiVersion}</td>
                <td className="px-3 py-2 text-fg-neutral">{r.name}</td>
                <td className="px-3 py-2 text-fg-neutral">{r.namespace ?? '-'}</td>
              </tr>
            ))}
          </TableBody>
        </Table>
      </div>
      <ListPager columnsId="helm/release-resources" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="helm-resources-pager" />
    </Card>
  )
}
