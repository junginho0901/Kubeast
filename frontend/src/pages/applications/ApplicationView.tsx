import { useCallback, useMemo, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { RefreshFailure } from '@/components/RefreshFailure'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { argoAppUrl } from '@/components/resource-detail/gitops'
import { Accordion } from '@/components/ui/Accordion'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { RefreshCw } from '@/components/ui/icons'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { useFittedTable } from '@/hooks/useAdaptiveTable'
import { useNamespaceParam } from '@/hooks/useNamespaceParam'
import { usePermission } from '@/hooks/usePermission'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { failureOf, refreshList, useRefresh } from '@/hooks/useRefresh'
import { api, type AppKindNotRead, type AppObject } from '@/services/api'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'
import { absoluteTitle, formatAge, formatTime } from '@/utils/time'

import { AppStatusCell } from './AppStatusCell'
import { STATUS_KINDS, dashWord, graphAddress, listAddress, listName, podsAddress, groupObjects, kindsNotReadLines, reasonWords, sourceText, statusHelp, stoppedWord, type Tr } from './applicationRows'

// The drawer reads a Rollout as the custom resource it is.
function target(o: AppObject) {
  if (o.group === 'argoproj.io' && o.kind === 'Rollout') {
    return {
      kind: 'CustomResourceInstance',
      name: o.name,
      namespace: o.namespace,
      rawJson: { kind: o.kind, group: o.group, version: 'v1alpha1', crd_name: 'rollouts.argoproj.io', scope: 'Namespaced' },
    }
  }
  return { kind: o.kind, name: o.name, namespace: o.namespace }
}

// A CronJob's line: the running Job that is stuck, when it was last scheduled and last succeeded, and the failed Job
// still kept, with its age so an old failure reads as old.
function runsText(o: AppObject, tr: Tr): string {
  const failed = () => {
    if (!o.failed_job) return ''
    return o.failed_at
      ? tr('applications.cronjob.lastFailed', 'Last failed Job kept: {{name}}, failed {{time}} ({{age}} ago)', { name: o.failed_job, time: formatTime(o.failed_at), age: formatAge(o.failed_at) })
      : tr('applications.cronjob.lastFailedNoTime', 'Last failed Job kept: {{name}}, time not known', { name: o.failed_job })
  }
  return [
    o.stuck_job && tr('applications.cronjob.stuckJob', 'Stuck Job: {{name}}', { name: o.stuck_job }),
    o.last_scheduled && tr('applications.cronjob.lastScheduled', 'Last scheduled: {{time}}', { time: formatTime(o.last_scheduled) }),
    o.last_success
      ? tr('applications.cronjob.lastSuccess', 'Last success: {{time}}', { time: formatTime(o.last_success) })
      : o.last_scheduled && tr('applications.cronjob.noSuccess', 'No success recorded'),
    failed(),
  ].filter(Boolean).join(' · ')
}

// What a status is told from stays in sight; the other kinds are counted, and named on a press.
function KindsNotRead({ kinds, tr }: { kinds: readonly AppKindNotRead[]; tr: Tr }) {
  const told = kinds.filter((k) => STATUS_KINDS.includes(k.kind))
  const rest = kinds.filter((k) => !STATUS_KINDS.includes(k.kind))
  return (
    <>
      {kindsNotReadLines(told, tr).map((line) => <p key={line}>{line}</p>)}
      {/* one kind takes one line either way, so it is named */}
      {rest.length === 1 && <p>{kindsNotReadLines(rest, tr)[0]}</p>}
      {rest.length > 1 && (
        <Accordion
          variant="inline"
          data-testid="application-other-not-read"
          title={told.length
            ? tr('applications.notRead.otherCount', 'Other kinds not fully read: {{count}}', { count: rest.length })
            : tr('applications.notRead.count', 'Kinds not fully read: {{count}}', { count: rest.length })}
        >
          {kindsNotReadLines(rest, tr).map((line) => <p key={line}>{line}</p>)}
        </Accordion>
      )}
    </>
  )
}

// The name takes what the others leave. Where that is too little, Namespace and Age fold first and then Kind, so that
// the name and the status stay on a phone (useAdaptiveTable).
function ObjectTable({ children }: { children: ReactNode }) {
  const fit = useFittedTable()
  return (
    // the box between keeps the card's padding (index.css drops it where a table stands right in it)
    <Card className="max-sm:p-0">
      <div>
        <div ref={fit} className="relative overflow-x-auto">
          {children}
        </div>
      </div>
    </Card>
  )
}

// One application's objects by kind, read-only; each opens its own window. The address holds the application's key and
// the namespaces searched.
export default function ApplicationView() {
  const { t } = useTranslation()
  const tr: Tr = useCallback((key, fallback, options) => t(key, { defaultValue: fallback, ...options }) as string, [t])
  const [params] = useSearchParams()
  const app = params.get('app') ?? ''
  const [, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const { currentCluster: cluster } = useCluster()
  const queryClient = useQueryClient()
  const { open: openDetail } = useResourceDetail()
  const { has } = usePermission()
  const argoCfg = useClusterFeatures().data?.gitops?.argocd

  const chosen = selectedNamespaces.join(',')
  const queryKey = useMemo(() => ['application', cluster, app, chosen], [cluster, app, chosen])
  const query = useQuery({ queryKey, queryFn: () => api.getApplicationObjects(app, selectedNamespaces), retry: false, enabled: !!app })
  const failure = query.isError ? classifyReadFailure(query.error) : undefined
  const data = failure?.refused ? undefined : query.data
  const refetchFailure = query.isError && data ? failureOf(query.error, query.errorUpdatedAt) : null
  const { refresh, refreshing, failure: refreshFailure } = useRefresh(() => refreshList(queryClient, queryKey, () => api.getApplicationObjects(app, selectedNamespaces, true)))

  const groups = useMemo(() => groupObjects(data?.objects ?? [], data?.counts), [data])
  const help = data ? [...statusHelp(data, data.kinds_not_read, tr)] : []
  const name = data?.name ?? app
  const at = cluster ? `cluster=${encodeURIComponent(cluster)}` : ''
  const withCluster = (to: string) => (at ? `${to}${to.includes('?') ? '&' : '?'}${at}` : to)
  const backAddress = withCluster('/applications')
  const argoUrl = data?.source === 'argocd' && argoCfg?.enabled ? argoAppUrl(argoCfg, name) : null
  const searched = data?.searched_namespaces ?? []
  const podsShown = data?.objects.filter((o) => o.kind === 'Pod').length ?? 0

  const searchAll = <LinkButton onClick={() => setSelectedNamespace('all')} data-testid="application-search-all">{tr('applications.searchAll', 'Search all namespaces')}</LinkButton>

  useAIContext(
    data
      ? {
          source: 'base',
          summary: `Application ${name}: ${data.total} objects, status ${data.status ?? 'not found'}`,
          data: {
            application: app,
            status: data.status,
            reason: data.reason,
            stopped: data.stopped,
            counts_by_kind: data.counts,
            application_not_read: data.not_told,
            kinds_not_read: data.kinds_not_read,
            limited_to_namespaces: data.limited_to_namespaces,
            cluster_scoped_read: data.cluster_scoped_read ? undefined : false,
            searched_namespaces: searched,
          },
        }
      : query.isError
        ? { source: 'base', summary: 'Application: not read', data: failureFields('application', query.error) }
        : null,
    [data, query.isError, app],
  )

  return (
    <PageShell data-testid="application-view">
      <div><LinkButton to={backAddress} size="sm">← Applications</LinkButton></div>
      <PageHead
        className="items-center"
        title={name}
        actions={
          <ActionButton onClick={refresh} loading={refreshing} disabled={refreshing || !app} prefixIcon={<RefreshCw className="h-4 w-4" />}>
            {tr('applications.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <RefreshFailure failure={refreshFailure ?? refetchFailure} />

      {query.isLoading && <p role="status" className="text-sm text-fg-neutral-muted">{tr('common.loading', 'Loading…')}</p>}
      {failure?.refused && (
        <Callout tone="warning" role="status" data-testid="application-refused">
          <p>{tr('applications.objectsRefused', 'You do not have permission to view this application: {{reason}}', { reason: failure.reason })}</p>
          {/* a link may name a namespace this person has no grant in */}
          {chosen && searchAll}
        </Callout>
      )}
      {failure && !failure.refused && !data && <Callout tone="warning" role="status" data-testid="application-failed-read">{tr('applications.objectsFailed', 'Could not read the application: {{reason}}', { reason: failureText(query.error) })}</Callout>}

      {data && (
        <>
          <Card className="space-y-2 text-sm" data-testid="application-head">
            <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {data.source && <span data-testid="application-source">{tr('applications.col.source', 'Source')}: {sourceText({ source: data.source, namespace: data.namespace, installation: data.installation }, tr)}</span>}
              {data.status && <span className="flex items-center gap-2">{tr('applications.col.status', 'Status')}: <AppStatusCell status={data.status} help={help} word={dashWord(data, tr)} tr={tr} /></span>}
              {data.namespaces.length > 0 && <span>Namespace: <span className="font-mono text-xs">{data.namespaces.join(', ')}</span></span>}
              <span data-testid="application-total">{tr('applications.objects', 'Objects: {{count}}', { count: data.total })}</span>
            </p>
            {/* the words of the status, on the screen too: a title is not reached with the keyboard */}
            {help.length > 0 && <ul data-testid="application-help" aria-hidden className="text-fg-neutral-muted">{help.map((line) => <li key={line}>{line}</li>)}</ul>}
            {searched.length > 0 && (
              <p className="flex flex-wrap items-center gap-3">
                <span data-testid="application-searched">{tr('applications.searched', 'Searched in: {{namespaces}}. The status is of these namespaces.', { namespaces: searched.join(', ') })}</span>
                {chosen && searchAll}
              </p>
            )}
            {data.total > 0 && (
              <p className="flex flex-wrap gap-4">
                <LinkButton to={withCluster(graphAddress(data.namespaces))} data-testid="application-graph-link">Resource Graph</LinkButton>
                {data.source === 'helm' && has('resource.helm.read') && data.namespace && (
                  <LinkButton to={withCluster(`/helm/releases/${encodeURIComponent(data.namespace)}/${encodeURIComponent(name)}`)} data-testid="application-helm-link">{tr('applications.helmRelease', 'Helm release')}</LinkButton>
                )}
                {data.source === 'argocd' && <LinkButton to={withCluster('/gitops/argocd')} data-testid="application-gitops-link">GitOps: Argo CD</LinkButton>}
                {argoUrl && <LinkButton href={argoUrl} target="_blank" rel="noopener noreferrer" data-testid="application-argo-link">{tr('applications.openInArgo', 'Open in Argo CD')}</LinkButton>}
              </p>
            )}
          </Card>

          {(data.kinds_not_read.length > 0 || data.not_told > 0 || !data.cluster_scoped_read) && (
            <Callout tone="warning" role="status" data-testid="application-notice" className="space-y-1">
              <KindsNotRead kinds={data.kinds_not_read} tr={tr} />
              {data.not_told > 0 && <p data-testid="application-not-told">{tr('applications.notTold', 'Objects that could not be told apart and may belong here: {{count}}.', { count: data.not_told })}</p>}
              {!data.cluster_scoped_read && <p data-testid="application-no-cluster-scoped">{tr('applications.noClusterScoped', 'Cluster-scoped kinds were not read.')}</p>}
            </Callout>
          )}

          {data.total === 0 && <p data-testid="application-empty" className="text-sm text-fg-neutral-muted">{tr('applications.noObjects', 'No objects of this application in the namespaces read.')}</p>}

          {groups.map((g) => (
            <section key={g.id} data-testid={`application-group-${g.id}`} aria-labelledby={`application-group-${g.id}`} className="space-y-2">
              <h2 id={`application-group-${g.id}`} className="text-base font-medium text-fg-neutral">{g.label}</h2>
              {g.id === 'pods' && <div className="flex flex-wrap gap-x-3"><LinkButton size="sm" to={withCluster(podsAddress(data.key || app, data.namespaces))} data-testid="application-pods-link">{tr('applications.openPods', 'Open in Pods')}</LinkButton></div>}
              {g.id !== 'pods' && (
                <div className="flex flex-wrap gap-x-3">
                  {[...new Set(g.objects.map((o) => o.kind))].filter(listName).map((kind) => (
                    <LinkButton key={kind} size="sm" to={withCluster(listAddress(kind, data.key || app, data.namespaces)!)} data-testid={`application-list-link-${kind}`}>
                      {tr('applications.openIn', 'Open in {{list}}', { list: listName(kind) })}
                    </LinkButton>
                  ))}
                </div>
              )}
              {g.id === 'pods' && data.pods_total > podsShown && (
                <p data-testid="application-pods-cut" className="text-sm text-fg-neutral-muted">{tr('applications.podsShown', '{{shown}} of {{total}} Pods shown.', { shown: podsShown, total: data.pods_total })}</p>
              )}
              {g.id !== 'pods' && [...new Set(g.objects.map((o) => o.kind))].map((kind) => {
                const shown = g.objects.filter((o) => o.kind === kind).length
                const total = data.counts[kind] ?? shown
                return total > shown && (
                  <p key={kind} data-testid="application-kind-cut" className="text-sm text-fg-neutral-muted">{tr('applications.kindShown', '{{kind}}: {{shown}} of {{total}} shown.', { kind, shown, total })}</p>
                )
              })}
              <ObjectTable>
                <Table size="dense" fixed minWidth={560} data-list-bounded="the objects of one application; at most 200 of a kind">
                  <TableHead>
                    <tr>
                      <Th low width={170}>{tr('applications.col.kind', 'Kind')}</Th>
                      <Th>{tr('applications.col.name', 'Name')}</Th>
                      <Th className="col-optional" width={128}>Namespace</Th>
                      <Th width={152}>{tr('applications.col.status', 'Status')}</Th>
                      <Th className="col-optional" width={64}>{tr('applications.col.age', 'Age')}</Th>
                    </tr>
                  </TableHead>
                  <TableBody>
                    {g.objects.map((o) => (
                      <tr
                        key={`${o.group ?? ''}/${o.kind}/${o.namespace ?? ''}/${o.name}`}
                        data-testid="application-object"
                        data-kind={o.kind}
                        data-name={o.name}
                        className="cursor-pointer text-fg-neutral hover:bg-bg-layer-default/60"
                        {...openOnPress(() => openDetail(target(o)))}
                      >
                        <td className="col-low px-2 py-2 text-xs" title={o.kind}>{o.kind}</td>
                        <td className="break-all px-2 py-2 font-medium">
                          {o.name}
                          {/* the Kind column folds on a phone, and a Service and an Ingress may share a name */}
                          <span data-testid="application-object-kind" className="hidden text-xs font-normal text-fg-neutral-muted in-data-[fold=low]:block">{o.kind}</span>
                          {runsText(o, tr) && <span data-testid="application-cronjob-runs" className="block text-xs font-normal text-fg-neutral-muted">{runsText(o, tr)}</span>}
                        </td>
                        <td className="col-optional break-all px-2 py-2 font-mono text-xs">{o.namespace ?? ''}</td>
                        <td className="px-2 py-2 text-xs">
                          {o.stopped
                            ? <Badge tone="neutral">{stoppedWord(o.stopped, tr)}</Badge>
                            : o.state && o.state !== 'none' && (
                              <span className="flex flex-wrap items-center gap-2">
                                <AppStatusCell status={o.state} help={o.state === 'unknown' ? [tr('applications.help.unknownPlain', 'Status not known.')] : []} tr={tr} />
                                {o.status && <span className="min-w-0 break-words text-fg-neutral-muted">{reasonWords(o.status, tr)}</span>}
                              </span>
                            )}
                        </td>
                        <td className="col-optional px-2 py-2 font-mono text-xs" title={o.created ? absoluteTitle(o.created) : undefined}>{o.created ? formatAge(o.created) : ''}</td>
                      </tr>
                    ))}
                  </TableBody>
                </Table>
              </ObjectTable>
            </section>
          ))}

          <p className="text-sm text-fg-neutral-muted">
            {tr('applications.notCollected', 'ReplicaSets, EndpointSlices and custom resources other than Rollouts and the Gateway API are not listed here.')}
            {' '}{tr('applications.readAt', 'Read at {{time}}.', { time: formatTime(data.read_at) })}
          </p>
        </>
      )}
    </PageShell>
  )
}
