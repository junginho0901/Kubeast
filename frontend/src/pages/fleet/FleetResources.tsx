import { Fragment, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { api, type PodPageParams } from '@/services/api'
import { retryAfterMs } from '@/services/queryDefaults'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { useCluster } from '@/contexts/ClusterContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useStateParam } from '@/hooks/useStateParam'
import { RefreshCw } from '@/components/ui/icons'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import CustomDropdown from '@/components/CustomDropdown'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { TextField } from '@/components/ui/TextField'
import { inboxClusterIds } from '@/utils/alertInbox'
import { connectionState } from '@/utils/clusterHealth'
import { failureText } from '@/utils/failureText'
import { isImeKey } from '@/utils/ime'
import { formatAge, getStatusColor, runningNotReady } from '../workloads/pods/podHelpers'
import { ClusterChoice } from './ClusterChoice'
import { FleetTabs } from './FleetTabs'
import {
  MAX_TABLE_CLUSTERS, READS_AT_ONCE, READ_TIMEOUT_MS, ROWS_PER_CLUSTER, SORT_KEYS, createLimiter, isBusy, mergeRows,
  notInTable, outcomeOf, parseClusters, type Outcome, type ResourceSort, type SortDir, type TableRow,
} from './resources'

// Resources: the Pods of the chosen clusters in one table. Each cluster is its own read, three at a time, so one that
// fails leaves the others' rows. The server filters, searches and sorts; read when the tab opens, a condition changes or
// Refresh is pressed, never on a timer.

const POD_STATES = ['ready', 'not_ready', 'pending', 'terminating', 'error', 'restarted', 'completed'] as const
const BUSY_WAIT_MS = 3000
const REFUSED_NAMES = 5
// enough to outlast one read ahead in line, which the server allows 8 s
const BUSY_RETRIES = 3
const FEATURES_WAIT_MS = 2000
const COLUMNS = 8

const count = (n: number) => n.toLocaleString('en-US')

/** A box whose words are sent on Enter (not on each letter): the address holds what was sent. */
function useSent(sent: string, send: (value: string) => void) {
  const [text, setText] = useState(sent)
  const [seen, setSeen] = useState(sent)
  const [mine, setMine] = useState<string | null>(null)
  if (seen !== sent) {
    setSeen(sent)
    setMine(null)
    // the address is drawn after what was typed since it was sent, so only another address takes the box over
    if (sent !== mine) setText(sent)
  }
  return {
    text,
    sending: setMine,
    // an emptied box is sent at once: the rows must not stay cut by words no longer on screen
    type: (value: string) => {
      setText(value)
      if (!value.trim() && sent) send('')
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !isImeKey(e)) send(text.trim())
    },
  }
}

export default function FleetResources() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const list = useClusterList()
  const features = useClusterFeatures()
  const { currentCluster, setCurrentCluster } = useCluster()
  const [limit] = useState(() => createLimiter(READS_AT_ONCE))
  const [pressed, setPressed] = useState(false)

  const change = (values: Record<string, string>) => setParams((prev) => {
    const next = new URLSearchParams(prev)
    for (const [k, v] of Object.entries(values)) {
      if (v) next.set(k, v)
      else next.delete(k)
    }
    return next
  }, { replace: true })

  const max = features.data?.multiCluster?.maxClustersPerPanel ?? MAX_TABLE_CLUSTERS
  const raw = params.get('clusters')
  const named = useMemo(() => parseClusters(raw), [raw])
  const known = list.data ?? []
  // The features of the selected cluster may be slow to answer, and they only say how many clusters: a choice in the
  // address is read at once, the default one after a short wait, both with MAX_TABLE_CLUSTERS until a number comes.
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const id = setTimeout(() => setWaited(true), FEATURES_WAIT_MS)
    return () => clearTimeout(id)
  }, [])
  const ready = !!list.data && (named.length > 0 || features.isFetched || waited)
  const listFailed = list.isError && !list.data
  const chosen = !ready ? [] : named.length > 0 ? named.slice(0, max) : inboxClusterIds(known.map((c) => c.id), currentCluster, max)
  const chosenText = chosen.join(',')
  // the address holds the choice, so a link opens the same table; one that names more than the most is left as it is
  const unnamed = ready && named.length === 0 && chosenText !== ''
  useEffect(() => {
    if (unnamed) change({ clusters: chosenText })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `change` is made anew each render
  }, [unnamed, chosenText])

  const namespace = params.get('namespace') ?? ''
  const search = params.get('q') ?? ''
  const [state] = useStateParam(POD_STATES)
  const sort: ResourceSort = SORT_KEYS.find((k) => k === params.get('sort')) ?? 'health'
  const dir: SortDir = params.get('dir') === 'desc' ? 'desc' : 'asc'
  const namespaceBox = useSent(namespace, (v) => send({ namespace: v }))
  const searchBox = useSent(search, (v) => send({ q: v }))
  // a changed condition takes along what the two boxes hold, so the table is cut by what is on screen
  const send = (values: Record<string, string>) => {
    const next: Record<string, string> = { namespace: namespaceBox.text.trim(), q: searchBox.text.trim(), ...values }
    namespaceBox.sending(next.namespace)
    searchBox.sending(next.q)
    change(next)
  }

  const condition: Omit<PodPageParams, 'cluster'> = {
    passive: 1,
    offset: 0,
    limit: ROWS_PER_CLUSTER,
    sort,
    ...(dir === 'desc' ? { dir } : {}),
    ...(namespace ? { namespace } : {}),
    ...(search ? { q: search } : {}),
    ...(state ? { state } : {}),
  }
  const reads = useQueries({
    queries: chosen.map((id) => ({
      queryKey: ['fleet', 'pods', id, condition],
      // banner and list status of the selected cluster are left alone: the refusal and failure are this cluster's cell
      queryFn: ({ signal }: { signal: AbortSignal }) => limit(signal, () => api.getPodPage({ ...condition, cluster: id }, true, { signal, timeout: READ_TIMEOUT_MS })),
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: (failures: number, error: unknown) => failures < BUSY_RETRIES && isBusy(error),
      retryDelay: (_: number, error: unknown) => retryAfterMs(error) ?? BUSY_WAIT_MS,
    })),
  })

  const names = new Map(known.map((c) => [c.id, c.display_name || c.id]))
  const nameOf = (id: string) => names.get(id) ?? id
  const clusters = chosen.map((id, i) => ({ id, outcome: outcomeOf(reads[i]) }))
  const viewKey = `${chosenText}|${namespace}|${search}|${state ?? ''}|${sort}|${dir}`
  const signature = `${viewKey}|${reads.map((r) => `${r.status}${r.dataUpdatedAt}.${r.errorUpdatedAt}`).join()}`
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature names everything the merge reads
  const merged = useMemo(() => mergeRows(clusters, sort, dir), [signature])
  const { rows, boundary, truncated } = merged

  const loading = !listFailed && (!ready || clusters.some((c) => c.outcome.kind === 'loading' || c.outcome.kind === 'busy'))
  const notAllChosen = known.some((c) => !chosen.includes(c.id))
  const missing = clusters.filter((c) => notInTable(c.outcome))
  const partly = clusters.some((c) => c.outcome.kind === 'ok' && !!c.outcome.page.namespaces_refused?.length)
  // the list the sidebar reads again holds the last health check; rows stay, whether read before or after it
  const stale = new Set(clusters.filter((c) => c.outcome.kind === 'ok'
    && connectionState({ serverDown: false, listed: true, listFailed: false, health: known.find((k) => k.id === c.id)?.health_status }) === 'disconnected').map((c) => c.id))
  const incomplete = missing.length > 0 || partly || stale.size > 0

  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: rows.length })
  const [page, setPage] = useState(1)
  const [seenView, setSeenView] = useState(viewKey)
  if (seenView !== viewKey) {
    setSeenView(viewKey)
    setPage(1)
  }
  const totalPages = Math.max(1, Math.ceil(rows.length / rowsPerPage))
  const current = Math.min(page, totalPages)
  const first = (current - 1) * rowsPerPage
  const shown = rows.slice(first, first + rowsPerPage)
  // the line stands before the first row whose place is not sure; past the last row it ends the last page
  const lineAt = truncated.length === 0 ? -1
    : boundary < rows.length ? (boundary < first + rowsPerPage ? Math.max(0, boundary - first) : -1)
    : current === totalPages ? shown.length : -1

  const sortOn = (key: ResourceSort) => {
    const next = sort !== key ? { sort: key, dir: '' } : dir === 'asc' ? { sort: key, dir: 'desc' } : { sort: '', dir: '' }
    // the third press is back at the default, problem pods first, which is no parameter
    send(next)
  }
  const sortHead = sortHeaderProps<ResourceSort>(sort, dir, sortOn)
  const head = (key: ResourceSort, label: string, width: number) => (
    <Th width={width} {...sortHead(key)} sort={sort === key && dir}>{label}</Th>
  )

  // the picker's own path (stored, audited), then the link goes on; a click that opens another tab leaves this one
  const choose = (id: string) => (e: MouseEvent) => {
    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) setCurrentCluster(id)
  }
  const podsScreen = (cluster: string, extra: Record<string, string>) => ({
    pathname: '/workloads/pods',
    search: `?${new URLSearchParams({ cluster, ...extra })}`,
  })

  const words = {
    forbidden: tr('fleet.forbidden', 'Permission needed'),
    unreachable: tr('fleet.unreachable', 'Unreachable'),
    busy: tr('fleet.resources.busy', 'Busy'),
    noAnswer: tr('fleet.noAnswer', 'No answer'),
    rateLimited: tr('fleet.rateLimited', 'Rate limited'),
    notFound: tr('fleet.resources.notFound', 'Cluster not found'),
    credentialsRefused: tr('fleet.refused', 'Credentials refused'),
    failed: tr('fleet.failed', 'Could not read'),
  }
  // said in words above the table: what to do is not in the cell's short words, and a hover is not for every reader
  const refusedCredentials = clusters.filter((c) => c.outcome.kind === 'failed' && c.outcome.state === 'credentialsRefused')
  // one line however many were refused, so it does not push the table away
  const refusedShown = refusedCredentials.slice(0, REFUSED_NAMES).map((c) => nameOf(c.id)).join(', ')
  const refusedNames = refusedCredentials.length > REFUSED_NAMES
    ? tr('fleet.resources.namesMore', '{{names}} and {{count}} more', { names: refusedShown, count: refusedCredentials.length - REFUSED_NAMES })
    : refusedShown
  const said = (o: Outcome): string => {
    if (o.kind === 'loading') return tr('fleet.loading', 'Loading…')
    if (o.kind === 'busy') return words.busy
    if (o.kind === 'update') return tr('fleet.resources.update', 'Update needed')
    if (o.kind === 'failed') {
      // no further try is coming: say what the person can do
      if (o.state === 'busy') return tr('fleet.resources.busyGaveUp', 'Busy, press Refresh to read it again')
      if (o.state !== 'tooMany') return words[o.state]
      return o.about
        ? tr('fleet.resources.tooManyAbout', 'Too many pods (about {{about}}). Choose a namespace.', { about: count(o.about) })
        : tr('fleet.resources.tooMany', 'Too many pods (more than {{max}}). Choose a namespace.', { max: o.max ? count(o.max) : '-' })
    }
    const { total, items, namespaces_read: read, namespaces_refused: refused } = o.page
    let text = total > items.length
      ? tr('fleet.resources.some', '{{shown}} of {{total}}', { shown: count(items.length), total: count(total) })
      : count(total)
    if (read) text = tr('fleet.resources.inNamespaces', '{{rows}} in {{count}} namespaces', { rows: text, count: read })
    if (refused?.length) text += `, ${tr('fleet.resources.notRead', '{{count}} namespaces not read', { count: refused.length })}`
    return text
  }

  const emptyWords = incomplete
    ? tr('fleet.resources.emptyPartly', 'No rows. Some clusters were unreachable at the last check or not read in full, so there may be pods.')
    : notAllChosen
    ? tr('fleet.resources.emptyChosen', 'No rows in the chosen clusters. The other clusters were not read.')
    : search || state || namespace
    ? tr('common.noSearchResults', 'No results found.')
    : tr('common.listEmpty', 'No items.')

  const refresh = () => {
    setPressed(true)
    // words typed and not sent are a new condition, which is read by itself; else the same one is read again
    const typed = namespaceBox.text.trim() !== namespace || searchBox.text.trim() !== search
    if (typed) send({})
    void Promise.all([list.refetch(), typed ? null : queryClient.invalidateQueries({ queryKey: ['fleet', 'pods'] })]).finally(() => setPressed(false))
  }

  const row = (r: TableRow, index: number) => (
    <tr ref={index === 0 ? firstRowRef : undefined} key={`${r.cluster}/${r.namespace}/${r.name}`} className="text-fg-neutral" data-testid="fleet-pod-row">
      <td className="py-3 px-4 text-xs truncate" title={nameOf(r.cluster)}>{nameOf(r.cluster)}</td>
      <td className="col-low py-3 px-4 text-xs font-mono truncate" title={r.namespace}>{r.namespace}</td>
      <td className="py-3 px-4 font-medium">
        <LinkButton className="block truncate" title={r.name} to={podsScreen(r.cluster, { detail: `Pod/${r.namespace}/${r.name}` })} onClick={choose(r.cluster)} data-testid="fleet-pod-link">
          {r.name}
        </LinkButton>
      </td>
      <td className="py-3 px-4 text-xs font-mono">{r.ready || '-'}</td>
      <td className="py-3 px-4">
        {runningNotReady(r) ? (
          <Badge tone="warning" title={tr('pods.table.notReadyHint', 'Not ready ({{ready}})', { ready: r.ready })}>{r.status || '-'}</Badge>
        ) : (
          <Badge tone={getStatusColor(r.status || '-')}>{r.status || '-'}</Badge>
        )}
      </td>
      <td className="py-3 px-4 text-xs font-mono">{r.restart_count ?? 0}</td>
      <td className="py-3 px-4 text-xs font-mono truncate" title={r.node_name}>{r.node_name || '-'}</td>
      <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(r.created_at)}</td>
    </tr>
  )
  const line = (
    <tr data-testid="fleet-order-line">
      <td colSpan={COLUMNS} className="py-2 px-4 text-center text-xs text-fg-warning-contrast border-y-2 border-stroke-neutral-muted">
        {tr('fleet.resources.line', 'Below this line, rows from {{clusters}} are missing', { clusters: truncated.map(nameOf).join(', ') })}
      </td>
    </tr>
  )

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-start shrink-0"
        title="Fleet"
        description={tr('fleet.resources.subtitle', 'Pods of the chosen clusters in one table. Read when you open the tab, change a condition or press Refresh.')}
        actions={
          <ActionButton hcPrimary loading={pressed} prefixIcon={<RefreshCw className="w-4 h-4" />} onClick={refresh}>
            {tr('fleet.refresh', 'Refresh')}
          </ActionButton>
        }
      />
      <FleetTabs value="resources" />
      {list.isError && (
        <Callout tone="critical">{tr('fleet.unreadable', 'Could not read the cluster list: {{reason}}', { reason: failureText(list.error) })}</Callout>
      )}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {/* a chosen cluster the person does not see stands there by its id, so it can be taken off */}
        {list.data && (
          <ClusterChoice
            clusters={[...known.map((c) => c.id), ...chosen.filter((id) => !names.has(id))].map((id) => ({ id, name: nameOf(id) }))}
            chosen={chosen}
            max={max}
            onChange={(ids) => send({ clusters: ids.join(',') })}
          />
        )}
        <TextField
          size="small"
          className="w-48"
          value={namespaceBox.text}
          onChange={(e) => namespaceBox.type(e.target.value)}
          onKeyDown={namespaceBox.onKeyDown}
          onClear={() => namespaceBox.type('')}
          placeholder={tr('fleet.resources.namespace', 'Namespace (Enter)')}
          aria-label="Namespace"
          data-testid="fleet-namespace"
        />
        <SearchInput
          size="small"
          className="w-64"
          value={searchBox.text}
          onValueChange={searchBox.type}
          onKeyDown={searchBox.onKeyDown}
          placeholder={tr('fleet.resources.search', 'Search pods (Enter)')}
          aria-label={tr('fleet.resources.search', 'Search pods (Enter)')}
          data-testid="fleet-search"
        />
        <CustomDropdown
          size="sm"
          className="w-44"
          testId="fleet-state"
          value={state ?? ''}
          onChange={(v) => send({ state: v })}
          options={[
            { value: '', label: tr('fleet.resources.anyState', 'Any state') },
            { value: 'ready', label: tr('pods.stats.ready', 'Ready') },
            { value: 'not_ready', label: tr('pods.stats.notReady', 'Not ready') },
            { value: 'pending', label: tr('pods.stats.pending', 'Pending') },
            { value: 'terminating', label: tr('pods.stats.terminating', 'Terminating') },
            { value: 'error', label: tr('pods.stats.error', 'Error') },
            { value: 'restarted', label: tr('pods.stats.restarted', 'Restarted') },
            { value: 'completed', label: tr('pods.stats.completed', 'Completed') },
          ]}
        />
      </div>
      {named.length > max && (
        <p role="status" className="text-sm text-fg-warning-contrast shrink-0" data-testid="fleet-clipped">
          {tr('fleet.resources.clipped', 'The address names {{total}} clusters. Only the first {{count}} are read.', { total: named.length, count: max })}
        </p>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs shrink-0" data-testid="fleet-cluster-cells">
        {clusters.map(({ id, outcome }, i) => (
          <li key={id} data-testid={`fleet-cell-${id}`} className="flex gap-1.5">
            <span className="font-medium text-fg-neutral [overflow-wrap:anywhere]">{nameOf(id)}</span>
            <span
              className="text-fg-neutral-muted"
              title={outcome.kind === 'ok' && outcome.page.namespaces_refused?.length ? outcome.page.namespaces_refused.join(', ') : undefined}
            >
              <span data-testid={`fleet-count-${id}`}>{said(outcome)}</span>
              {stale.has(id) && <span className="text-fg-warning-contrast">{` · ${tr('fleet.resources.stale', 'Unreachable at the last check, rows may be old')}`}</span>}
              {outcome.kind === 'ok' && reads[i].isFetching && ` · ${tr('fleet.loading', 'Loading…')}`}
            </span>
            {truncated.includes(id) && (
              <LinkButton to={podsScreen(id, { ...(namespace ? { namespace } : {}), ...(state ? { state } : {}) })} onClick={choose(id)}>
                {tr('fleet.resources.open', 'Open in Pods')}
              </LinkButton>
            )}
          </li>
        ))}
      </ul>
      {missing.length > 0 && (
        <p role="status" className="text-sm text-fg-warning-contrast shrink-0" data-testid="fleet-missing">
          {tr('fleet.resources.missing', '{{count}} of {{total}} clusters are not in this table', { count: missing.length, total: chosen.length })}
        </p>
      )}
      {refusedCredentials.length > 0 && (
        <p role="status" className="text-sm text-fg-warning-contrast shrink-0 [overflow-wrap:anywhere]" data-testid="fleet-refused">
          {tr('fleet.resources.credentialsRefusedNote', "Clusters {{clusters}} refused Kubeast's credentials. An administrator has to replace their kubeconfigs or tokens (Admin → Clusters).", { clusters: refusedNames, count: refusedCredentials.length })}
        </p>
      )}
      <Card ref={containerRef} fill>
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table minWidth={980} fixed data-testid="fleet-pods-table">
            <TableHead ref={theadRef}>
              <tr>
                <Th width={130}>{tr('fleet.col.cluster', 'Cluster')}</Th>
                <Th data-col="namespace" low width={130}>{tr('pods.table.namespace', 'Namespace')}</Th>
                {head('name', tr('pods.table.name', 'Name'), 260)}
                {head('ready', tr('pods.table.ready', 'Ready'), 90)}
                {head('status', tr('pods.table.status', 'Status'), 170)}
                {head('restarts', tr('pods.table.restarts', 'Restarts'), 100)}
                {head('node_name', tr('pods.table.node', 'Node'), 160)}
                {head('age', tr('pods.table.age', 'Age'), 90)}
              </tr>
            </TableHead>
            <TableBody>
              {shown.map((r, i) => (
                <Fragment key={`${r.cluster}/${r.namespace}/${r.name}`}>
                  {i === lineAt && line}
                  {row(r, i)}
                </Fragment>
              ))}
              {lineAt === shown.length && line}
              {loading && rows.length === 0 && <TableSkeletonRows columns={COLUMNS} label={tr('fleet.loading', 'Loading…')} />}
              {listFailed && <TableEmptyRow colSpan={COLUMNS} resource="clusters" error={list.error} onRetry={() => void list.refetch()} />}
              {!listFailed && !loading && rows.length === 0 && (
                <TableEmptyRow colSpan={COLUMNS} testId="fleet-empty">
                  {emptyWords}
                  {namespace && <span className="block">{tr('fleet.resources.unchecked', 'The namespace name is not checked.')}</span>}
                </TableEmptyRow>
              )}
            </TableBody>
            <TableFillerRows count={rowsPerPage - shown.length - (lineAt >= 0 ? 1 : 0)} columnCount={COLUMNS} />
          </Table>
        </div>
        <ListPager columnsId="fleet#resources" currentPage={current} totalPages={totalPages} total={rows.length} counted={(!loading && !listFailed) || rows.length > 0} rowsPerPage={rowsPerPage} onPageChange={setPage} />
      </Card>
    </div>
  )
}
