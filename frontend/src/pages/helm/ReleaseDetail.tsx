import { isClusterGone } from '@/utils/clusterGone'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, FlaskConical, Trash2 } from '@/components/ui/icons'
import { api } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import { useAIContext } from '@/hooks/useAIContext'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { formatTime } from '@/utils/time'
import { useHelmWatchList, type HelmWatchEvent } from '@/services/useHelmWatchList'
import { useCluster } from '@/contexts/ClusterContext'
import OverviewTab from './tabs/OverviewTab'
import ValuesTab from './tabs/ValuesTab'
import ManifestTab from './tabs/ManifestTab'
import NotesTab from './tabs/NotesTab'
import HistoryTab from './tabs/HistoryTab'
import ResourcesTab from './tabs/ResourcesTab'
import UninstallModal from './modals/UninstallModal'
import TestResultModal from './modals/TestResultModal'
import { isProtectedNamespaceError } from '@/utils/protectedNamespace'
import { failureFields } from '@/utils/aiContext/readFailure'
import { releaseEventReads, shownRelease, type ReleaseEventReads } from './releaseDetailEvents'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Tabs } from '@/components/ui/Tabs'

type TabKey = 'overview' | 'values' | 'manifest' | 'notes' | 'history' | 'resources'

// One page per release: the route keeps its element when only the address's namespace or name changes (a drawer's Helm
// badge, back, forward) or the cluster does, so the page is keyed by all three and the next release opens on its own
// tab with none of the windows or edits of the one before.
export default function HelmReleaseDetailPage() {
  const { namespace = '', name = '' } = useParams<{ namespace: string; name: string }>()
  const { currentCluster } = useCluster()
  return <HelmReleaseDetail key={JSON.stringify([currentCluster, namespace, name])} />
}

function HelmReleaseDetail() {
  const { t } = useTranslation()
  const { has } = usePermission()
  const { namespace = '', name = '' } = useParams<{ namespace: string; name: string }>()
  const [tab, setTab] = useState<TabKey>('overview')
  const [uninstallOpen, setUninstallOpen] = useState(false)
  const [testOpen, setTestOpen] = useState(false)

  const queryClient = useQueryClient()
  const { currentCluster } = useCluster()

  const detailQuery = useQuery({
    queryKey: ['helm-release', namespace, name],
    queryFn: () => api.helm.getRelease(namespace, name),
    enabled: !!namespace && !!name,
    // The watch below invalidates this query on a release event that
    // changes what the page shows, so we don't need a polling fallback.
    // staleTime keeps the data warm until invalidate fires.
    staleTime: Infinity,
  })

  // Watch the namespace's Helm releases and invalidate dependent queries
  // when this specific release changes (rollback / upgrade / uninstall).
  // We don't patch a list cache here — pass queryKey: null and rely on
  // onEvent to drive react-query invalidation instead (releaseDetailEvents).
  const tabRef = useRef(tab)
  useEffect(() => {
    tabRef.current = tab
  }, [tab])
  const eventReads = useRef<ReleaseEventReads | undefined>(undefined)
  useEffect(() => {
    const reads = releaseEventReads(queryClient, {
      namespace,
      name,
      shown: () => shownRelease(queryClient, namespace, name, tabRef.current === 'history'),
    })
    eventReads.current = reads
    return () => reads.stop()
  }, [namespace, name, queryClient])
  const handleHelmEvent = useCallback((event: HelmWatchEvent) => eventReads.current?.onEvent(event), [])
  const handleHelmResync = useCallback(() => eventReads.current?.onResync(), [])

  useHelmWatchList({
    cluster: currentCluster || 'default',
    namespace: namespace || undefined,
    enabled: !!namespace && !!name,
    queryKey: null,
    onEvent: handleHelmEvent,
    onResync: handleHelmResync,
  })

  // 활성 탭 별로 상세 데이터를 함께 fetch — TanStack Query 가 자식 탭 컴포넌트와
  // 같은 queryKey 를 공유하므로 중복 호출 없음. LLM overlay 에 넘기는 용도.
  const sectionQuery = useQuery({
    queryKey: ['helm-section', namespace, name, tab as 'values' | 'manifest' | 'notes'],
    queryFn: () => api.helm.getSection(namespace, name, tab as 'values' | 'manifest' | 'notes'),
    enabled: !!namespace && !!name && (tab === 'values' || tab === 'manifest' || tab === 'notes'),
  })
  const historyQuery = useQuery({
    queryKey: ['helm-history', namespace, name],
    queryFn: () => api.helm.getHistory(namespace, name),
    enabled: !!namespace && !!name && tab === 'history',
  })
  const resourcesQuery = useQuery({
    queryKey: ['helm-resources', namespace, name],
    queryFn: () => api.helm.getResources(namespace, name),
    enabled: !!namespace && !!name && tab === 'resources',
  })
  const detailCode = (detailQuery.error as { response?: { status?: number } } | null)?.response?.status
  const releaseGone = !detailQuery.data || (detailQuery.isError && (detailCode === 404 || detailCode === 403))
  // a release kept after a read again that failed was read at this time: it may be an old one, and the page and the chat say so
  const shownFrom = detailQuery.isError && !releaseGone ? new Date(detailQuery.dataUpdatedAt).toISOString() : null
  const historyError = historyQuery.isError ? historyQuery.error : null
  const resourcesError = resourcesQuery.isError ? resourcesQuery.error : null

  // 플로팅 AI 위젯용 스냅샷 (현재 활성 탭 기준)
  // active_tab 에 따라 추가 데이터 (manifest/values/notes/history/resources) 를
  // 8KB cap 으로 자른 뒤 함께 전달.
  const aiSnapshot = useMemo(() => {
    const rel = detailQuery.data
    if (releaseGone && !detailQuery.isLoading) {
      // the release did not come, or was found gone or refused on a read again: told as the page tells them (below); another failure on a read again keeps the release and RefreshFailure says it
      const code = detailCode
      const where = `Helm Release ${name} (${namespace})`
      if (!isClusterGone(detailQuery.error) && (code === 404 || !detailQuery.isError)) return { source: 'base' as const, summary: `${where} · not found in this cluster`, data: { kind: 'HelmRelease', name, namespace, not_found: true } }
      return { source: 'base' as const, summary: `${where} · ${code === 403 ? 'not allowed' : 'could not be read'}`, data: { kind: 'HelmRelease', name, namespace, ...failureFields('', detailQuery.error) } }
    }
    if (!rel) return null
    const status = String(rel.status ?? '')
    const prefix = /fail|error/i.test(status) ? '⚠️ ' : ''

    const TAB_CAP = 8 * 1024
    const truncate = (s: unknown): string | undefined => {
      if (typeof s !== 'string' || !s) return undefined
      return s.length > TAB_CAP ? s.slice(0, TAB_CAP) + '\n... (truncated)' : s
    }

    let tabContent: Record<string, unknown> | undefined
    if (tab === 'values' || tab === 'manifest' || tab === 'notes') {
      const text = (sectionQuery.data as any)?.content
      const yaml = truncate(text)
      if (yaml) tabContent = { [`${tab}_text`]: yaml }
      // a read that failed or was refused says so as the tab does, never an empty text
      else if (sectionQuery.isError && !sectionQuery.data) tabContent = failureFields(tab, sectionQuery.error)
    } else if (tab === 'history' && Array.isArray(historyQuery.data)) {
      // the newest first, as the History tab lists them, with the history answer's own fields (chartVersion, appVersion)
      const items = [...historyQuery.data].sort((a, b) => b.revision - a.revision)
      tabContent = {
        history: items.slice(0, 20).map((h) => ({
          revision: h.revision,
          updated: h.updated,
          status: h.status,
          chart_version: h.chartVersion,
          app_version: h.appVersion,
          description: h.description,
        })),
        history_total: items.length,
      }
    } else if (tab === 'resources' && Array.isArray(resourcesQuery.data)) {
      const items = resourcesQuery.data
      tabContent = {
        resources: items.slice(0, 30).map((r) => ({
          kind: r.kind,
          api_version: r.apiVersion,
          name: r.name,
          namespace: r.namespace,
        })),
        resources_total: items.length,
      }
    } else if (tab === 'history' || tab === 'resources') {
      // a tab still reading tells no count, and one whose read failed says why, as the tab does — never 0 of them
      const err = tab === 'history' ? historyError : resourcesError
      if (err) tabContent = failureFields(tab, err)
    }

    return {
      source: 'base' as const,
      summary: `${prefix}Helm Release ${rel.name} (${rel.namespace}) · rev ${rel.revision} · ${status} · tab: ${tab}${shownFrom ? ` · the release's own fields are old, read at ${shownFrom}: the read again failed` : ''}`,
      data: {
        ...(shownFrom ? { shown_from: { read_at: shownFrom, revision: rel.revision, read_again_failed: true } } : {}),
        kind: 'HelmRelease',
        name: rel.name,
        namespace: rel.namespace,
        revision: rel.revision,
        status,
        chart: rel.chart,
        chart_version: rel.chartVersion,
        app_version: rel.appVersion,
        active_tab: tab,
        ...(tabContent ?? {}),
      },
    }
  }, [detailQuery.data, detailQuery.isError, detailQuery.isLoading, detailQuery.error, releaseGone, detailCode, shownFrom, name, namespace, tab, sectionQuery.data, sectionQuery.isError, sectionQuery.error, historyQuery.data, historyError, resourcesQuery.data, resourcesError])

  useAIContext(aiSnapshot, [aiSnapshot])

  if (detailQuery.isLoading) {
    return <LoadingSection size={24} />
  }

  const backToReleases = (
    <div className="flex items-center gap-3 shrink-0">
      <Link
        to="/helm/releases"
        className="-my-[2px] inline-flex min-h-[24px] items-center gap-1 rounded-sm text-sm text-fg-neutral-muted hover:text-fg-neutral"
      >
        <ArrowLeft className="w-4 h-4" />
        {t('helmReleases.title', 'Helm Releases')}
      </Link>
    </div>
  )

  if (releaseGone) {
    // Not found, no permission and a failed request read differently (re-QA #44).
    // Switching clusters keeps this page, so "not found" names the cluster and offers its list.
    const status = detailCode
    const key = status === 403 ? 'forbidden' : !detailQuery.isError || (status === 404 && !isClusterGone(detailQuery.error)) ? 'notFound' : 'loadFailed'
    return (
      <PageShell className="gap-4">
        {backToReleases}
        <Callout tone="critical" data-testid={`helm-release-${key}`}>
          <p>
            {key === 'forbidden'
              ? t(isProtectedNamespaceError(detailQuery.error) ? 'helmReleaseDetail.error.protected' : 'helmReleaseDetail.error.forbidden')
              : key === 'notFound'
                ? t('helmReleaseDetail.error.notFound', { namespace, name, cluster: currentCluster || 'default' })
                : status === 429
                  ? t('common.loadErrorEmpty_429', { resource: `${namespace}/${name}`, defaultValue: 'Could not load {{resource}}: too many requests for now (429). Try again shortly.' })
                  : t('helmReleaseDetail.error.loadFailed', { code: status ?? '-', defaultValue: 'Could not load the release (server error {{code}}).' })}
          </p>
          {key === 'notFound' && (
            <LinkActionButton to="/helm/releases" className="mt-3" data-testid="helm-release-notFound-list">
              {t('helmReleaseDetail.error.openList', { cluster: currentCluster || 'default' })}
            </LinkActionButton>
          )}
        </Callout>
      </PageShell>
    )
  }

  const rel = detailQuery.data
  // the list tabs fit their table and its footer to the screen, as the list pages do; the others keep the page's flow
  const listTab = tab === 'history' || tab === 'resources'

  return (
    <PageShell className={listTab ? 'h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4' : 'gap-4'}>
      {backToReleases}
      <RefreshFailure
        failure={detailQuery.isError ? failureOf(detailQuery.error, detailQuery.errorUpdatedAt) : null}
        note={shownFrom ? t('helmReleaseDetail.shownFrom', { revision: rel.revision, time: formatTime(shownFrom), defaultValue: 'The header and Overview show rev {{revision}} as read at {{time}}; the other tabs are read on their own.' }) : undefined}
        onRetry={handleHelmResync}
        retrying={detailQuery.isFetching}
      />

      <PageHead
        className="items-start gap-4 shrink-0"
        title={<span className="break-words">{rel.name}</span>}
        description={<span className="break-words">{rel.namespace} · {rel.chart}@{rel.chartVersion} · rev {rel.revision}</span>}
        actions={<>
          {has('resource.helm.test') && (
            <ActionButton
              variant="brandSolid"
              data-testid="helm-test"
              onClick={() => setTestOpen(true)}
              prefixIcon={<FlaskConical className="w-4 h-4" />}
            >
              {t('helmReleaseDetail.test.button')}
            </ActionButton>
          )}
          {has('resource.helm.uninstall') && (
            <ActionButton
              variant="criticalSolid"
              data-testid="helm-uninstall"
              onClick={() => setUninstallOpen(true)}
              prefixIcon={<Trash2 className="w-4 h-4" />}
            >
              {t('helmReleaseDetail.uninstall.button')}
            </ActionButton>
          )}
        </>}
      />

      {rel.status === 'pending-rollback' && (
        <Callout tone="warning" data-testid="helm-pending-rollback">{t('helmReleaseDetail.pendingRollback')}</Callout>
      )}

      <Tabs
        activation="manual"
        aria-label={rel.name}
        semantics="pressed"
        className="flex-wrap shrink-0"
        value={tab}
        onValueChange={setTab}
        tabs={(['overview', 'values', 'manifest', 'notes', 'history', 'resources'] as TabKey[]).map((k) => ({ value: k, label: t(`helmReleaseDetail.tabs.${k}`) }))}
      />

      {tab === 'overview' && <OverviewTab detail={rel} />}
      {tab === 'values' && <ValuesTab namespace={namespace} name={name} subcharts={rel.subcharts} status={rel.status} />}
      {tab === 'manifest' && <ManifestTab namespace={namespace} name={name} />}
      {tab === 'notes' && <NotesTab namespace={namespace} name={name} />}
      {tab === 'history' && <HistoryTab namespace={namespace} name={name} currentRevision={rel.revision} releaseNotReadAgain={detailQuery.isError} />}
      {tab === 'resources' && <ResourcesTab namespace={namespace} name={name} />}

      {uninstallOpen && (
        <UninstallModal
          namespace={namespace}
          name={name}
          onClose={() => setUninstallOpen(false)}
        />
      )}

      {testOpen && (
        <TestResultModal
          namespace={namespace}
          name={name}
          onClose={() => setTestOpen(false)}
        />
      )}
    </PageShell>
  )
}
