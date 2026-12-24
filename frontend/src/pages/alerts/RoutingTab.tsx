import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { TextField, Textarea } from '@/components/ui/TextField'
import { ValueChip } from '@/components/ui/ValueChip'

import { api } from '@/services/api'
import type { RoutingExplain, RoutingMatch } from '@/services/api/alertInbox'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { formatTime, utcTitle } from '@/utils/time'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { RouteIntervals } from './RouteIntervals'
import { useRereadOnce, useStoreNow } from './useStoreNow'
import { routeRows, routingTest, type RoutingTest } from './routingView'

// The Routing tab: how the alert store (Alertmanager) sends alerts, read from its configuration and shown as it is, with
// no way to change it. The route tree, the receivers by name and kind (a receiver's settings are never sent to the
// screen), the inhibit rules, and "Test labels": the routes, the store's own decision, the inhibit rules and silences
// an alert with those labels meets, the answer the AI's alerts_list gives with routing on. It is read when the tab
// opens and again on Refresh, never on a timer (the server keeps the configuration 30 s), and once more when a time
// interval it shows changes.
// The server keeps no cap on receivers: the screen lists the first of them and says how many there are
const MAX_RECEIVERS = 200
const SECTION = 'text-sm font-medium text-fg-neutral'
const TH = 'text-left py-2 px-3 font-normal'
const CHIP = 'text-fg-neutral break-all'

export default function RoutingTab() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const { currentCluster } = useCluster()
  // per cluster: another cluster's routing is never shown while this one loads; no timer, no read on focus
  const { data, isLoading, error, errorUpdatedAt, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['alert-inbox', 'routing', currentCluster],
    queryFn: () => api.getAlertRouting(),
    retry: false,
    // as long as the server keeps the configuration: opening the tab again within it asks nothing
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const [alertname, setAlertname] = useState('')
  const [pairs, setPairs] = useState('')
  const [asked, setAsked] = useState<RoutingTest | null>(null)
  const [inputError, setInputError] = useState<string | null>(null)
  const testKey = ['alert-inbox', 'routing', currentCluster, 'test', asked]
  const test = useQuery({
    queryKey: testKey,
    queryFn: async () => (await api.getAlertRouting(asked ?? undefined)).explain ?? null,
    enabled: !!asked && !!data,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const explain = asked ? test.data ?? null : null

  const submit = () => {
    const r = routingTest(alertname, pairs)
    if ('error' in r) {
      setInputError(r.error.why === 'twice'
        ? tr('alertInbox.routing.test.twice', 'Label {{line}} is given twice.', { line: r.error.line })
        : tr('alertInbox.routing.test.pair', '"{{line}}" is not a name=value pair.', { line: r.error.line }))
      return
    }
    setInputError(null)
    const next = 'empty' in r ? null : r.test
    // the same input again reads again: Test is a press, and a failed test has no other way to be asked once more
    if (next && asked && JSON.stringify(next) === JSON.stringify(asked)) void test.refetch()
    setAsked(next)
  }

  const storeNow = useStoreNow(data?.evaluated_at, dataUpdatedAt)
  const rows = data ? routeRows(data.route) : []
  // once a change the server foresaw is past, the answer is read again, once; the screen works nothing out itself
  useRereadOnce(data?.intervals, rows.flatMap((r) => (r.node.time_hold ? [...(r.node.mute_time_intervals ?? []), ...(r.node.active_time_intervals ?? [])] : [])), data?.evaluated_at, storeNow, () => void refetch({ cancelRefetch: false }))
  const testNow = useStoreNow(explain?.evaluated_at, test.dataUpdatedAt)
  useRereadOnce(explain?.intervals, (explain?.matches ?? []).flatMap((m) => (m.time_hold ? [...(m.mute_time_intervals ?? []), ...(m.active_time_intervals ?? [])] : [])), explain?.evaluated_at, testNow, () => void test.refetch({ cancelRefetch: false }))
  const refreshAt = error && data ? formatTime(new Date(errorUpdatedAt || Date.now()).toISOString()) : null
  // Kubeast's own refusal (a missing permission, a grant limited to namespaces) is not the store failing
  const refused = !!error && !!classifyReadFailure(error).refused
  useAIContext(data ? {
    source: 'RoutingTab', part: true,
    summary: `alert store routing: ${data.nodes} routes, ${data.receivers.length} receivers, ${data.inhibit_rules} inhibit rules${error ? ` — refresh failed: ${failureText(error)}` : ''}${asked ? ` — tested labels: ${explain ? `${explain.matches.length} routes taken` : test.error ? `failed: ${failureText(test.error)}` : 'reading'}` : ''}`,
    data: {
      config_hash: data.config_hash, read_at: data.read_at,
      receivers: data.receivers.slice(0, MAX_RECEIVERS).map((r) => ({ name: r.name, kinds: r.kinds, routes: r.routes })),
      receivers_total: data.receivers.length,
      inhibit_rules: data.inhibit_rules,
      ...(data.intervals?.length ? { time_intervals: data.intervals.map((s) => ({ name: s.name, now: s.now })), evaluated_at: data.evaluated_at } : {}),
      ...(explain?.matches.some((m) => m.time_hold) ? { tested_time_holds: explain.matches.map((m) => ({ receiver: m.receiver, time_hold: m.time_hold })), tested_evaluated_at: explain.evaluated_at } : {}),
      ...(asked ? { tested: { alertname: asked.alertname, labels: Object.fromEntries(asked.labels), ...(explain ? { receivers: explain.matches.map((m) => m.receiver), store: explain.store?.map((s) => s.state), notes: explain.notes, store_time_note: explain.store_time_note } : test.error ? failureFields('', test.error) : {}) } } : {}),
      ...(error ? failureFields('refresh', error) : {}),
    },
  } : error ? {
    source: 'RoutingTab', part: true,
    summary: refused
      ? `alert store routing: Kubeast refused the read (${failureText(error)})`
      : `alert store routing: the alert store did not give its configuration (${failureText(error)})`,
    data: { cluster: currentCluster, ...failureFields('', error) },
  } : null, [data, error, currentCluster, asked, explain, test.error])

  const { names, matchersOf, groupText } = textHelpers(tr)

  return (
    <Card className="flex-1 min-h-0 overflow-y-auto space-y-6" data-testid="routing-tab">
      {refreshAt && <p role="alert" className="text-sm text-fg-critical break-words" data-testid="routing-refresh-failed">{tr('common.refreshFailed', 'Refresh failed at {{time}}: {{reason}}', { time: refreshAt, reason: failureText(error) })}</p>}
      {isLoading && <LoadingSection size={24} />}
      {!isLoading && !data && error && (
        <ResultSection size="small" tone="critical" data-testid={refused ? 'routing-refused' : 'routing-failed'} title={refused
          ? tr('alertInbox.routing.refused', 'Kubeast does not show this configuration to you: {{reason}}', { reason: failureText(error) })
          : tr('alertInbox.routing.failed', 'The alert store did not give its configuration: {{reason}}', { reason: failureText(error) })} />
      )}
      {data && (
        <>
          <p className="text-xs text-fg-neutral-muted" data-testid="routing-read" title={utcTitle(data.read_at)}>
            {tr('alertInbox.routing.read', 'Configuration read {{time}}: {{nodes}} routes, {{receivers}} receivers, {{rules}} inhibit rules.', { time: formatTime(data.read_at), nodes: data.nodes, receivers: data.receivers.length, rules: data.inhibit_rules })}
            {data.config_hash ? <span className="ml-2 font-mono">{data.config_hash.slice(0, 12)}</span> : null}
          </p>
          {data.truncated && <p className="text-sm text-fg-warning-contrast" data-testid="routing-truncated">{tr('alertInbox.routing.truncated', 'The tree is cut: only the first routes are shown.')}</p>}

          <section>
            <h2 className={SECTION}>{tr('alertInbox.routing.tree', 'Route tree')}</h2>
            <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label={tr('alertInbox.routing.tree', 'Route tree')}>
              <Table minWidth="48rem" data-testid="routing-tree" data-list-bounded="the routes of one configuration: the server keeps at most 500">
                <TableHead>
                  <tr>
                    <th className={TH}>{tr('alertInbox.routing.col.matchers', 'Matchers')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.receiver', 'Receiver')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.continue', 'Continue')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.groupBy', 'Group by')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.timings', 'Wait / interval / repeat')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.intervals', 'Time intervals')}</th>
                  </tr>
                </TableHead>
                <TableBody>
                  {rows.map((row) => (
                    <tr key={row.key} className="text-fg-neutral align-top" data-testid="routing-route">
                      <td className="py-2 px-3" style={{ paddingLeft: `${0.75 + row.depth * 1.25}rem` }}>{matchersOf(row.node.matchers)}</td>
                      <td className="py-2 px-3 text-xs break-all">
                        {row.node.receiver}
                        {row.node.inherited && <span className="ml-1 text-fg-neutral-muted">({tr('alertInbox.routing.inherited', 'from parent')})</span>}
                      </td>
                      <td className="py-2 px-3 text-xs">{row.node.continue ? tr('alertInbox.routing.yes', 'yes') : '-'}</td>
                      <td className="py-2 px-3 text-xs break-all">{groupText(row.groupBy)}{row.groupByUnknown && <UnknownGroup tr={tr} />}</td>
                      <td className="py-2 px-3 text-xs whitespace-nowrap">
                        {(['group_wait', 'group_interval', 'repeat_interval'] as const).map((k, i) => (
                          <span key={k} className={row.timings[k].from === 'own' ? '' : 'text-fg-neutral-muted'} title={row.timings[k].from === 'default' ? tr('alertInbox.routing.default', 'Alertmanager default') : row.timings[k].from === 'parent' ? tr('alertInbox.routing.fromParent', 'from a parent route') : undefined}>
                            {i > 0 ? ' / ' : ''}{row.timings[k].value}
                          </span>
                        ))}
                      </td>
                      <td className="py-2 px-3 text-xs break-all">
                        <RouteIntervals mute={row.node.mute_time_intervals} active={row.node.active_time_intervals} hold={row.node.time_hold} intervals={data.intervals} evaluatedAt={data.evaluated_at} storeNow={storeNow} />
                      </td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>

          <section>
            <h2 className={SECTION}>{tr('alertInbox.routing.receivers', 'Receivers')}</h2>
            <div className="mt-2 overflow-x-auto">
              <Table data-testid="routing-receivers" data-list-bounded={`the receivers of one configuration, the first ${MAX_RECEIVERS} shown with their count`}>
                <TableHead>
                  <tr>
                    <th className={TH}>{tr('alertInbox.routing.col.name', 'Name')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.kind', 'Kind')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.routes', 'Routes')}</th>
                  </tr>
                </TableHead>
                <TableBody>
                  {data.receivers.slice(0, MAX_RECEIVERS).map((r) => (
                    <tr key={r.name} className="text-fg-neutral" data-testid="routing-receiver">
                      <td className="py-2 px-3 text-xs break-all">{r.name}</td>
                      <td className="py-2 px-3 text-xs">{names(r.kinds)}</td>
                      <td className="py-2 px-3 text-xs">{r.routes}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </div>
            {data.receivers.length > MAX_RECEIVERS && <p className="mt-1 text-xs text-fg-neutral-muted" data-testid="routing-receivers-cut">{tr('alertInbox.routing.receiversCut', '{{shown}} of {{total}} receivers are listed.', { shown: MAX_RECEIVERS, total: data.receivers.length })}</p>}
          </section>

          <section>
            <h2 className={SECTION}>{tr('alertInbox.routing.inhibit', 'Inhibit rules')}</h2>
            {(data.inhibit ?? []).length === 0
              ? <p className="mt-2 text-sm text-fg-neutral-muted" data-testid="routing-no-inhibit">{tr('alertInbox.routing.noInhibit', 'The store has no inhibit rule.')}</p>
              : (
                <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label={tr('alertInbox.routing.inhibit', 'Inhibit rules')}>
                  <Table minWidth="32rem" data-testid="routing-inhibit" data-list-bounded="the inhibit rules of one configuration: the server keeps at most 200">
                    <TableHead>
                      <tr>
                        <th className={TH}>{tr('alertInbox.routing.col.name', 'Name')}</th>
                        <th className={TH}>{tr('alertInbox.routing.col.source', 'Source')}</th>
                        <th className={TH}>{tr('alertInbox.routing.col.target', 'Target')}</th>
                        <th className={TH}>{tr('alertInbox.routing.col.equal', 'Equal')}</th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {(data.inhibit ?? []).map((r, i) => (
                        <tr key={`${r.name}:${i}`} className="text-fg-neutral align-top" data-testid="routing-inhibit-rule">
                          <td className="py-2 px-3 text-xs break-all">
                            {r.name}
                            {r.unreadable && <span className="block text-fg-warning-contrast">{tr('alertInbox.routing.unreadable', 'a condition could not be read')}</span>}
                          </td>
                          <td className="py-2 px-3">{matchersOf(r.source)}</td>
                          <td className="py-2 px-3">{matchersOf(r.target)}</td>
                          <td className="py-2 px-3 text-xs break-all">{names(r.equal)}</td>
                        </tr>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            {data.inhibit_rules > (data.inhibit ?? []).length && <p className="mt-1 text-xs text-fg-neutral-muted">{tr('alertInbox.routing.inhibitCut', '{{shown}} of {{total}} rules are listed.', { shown: (data.inhibit ?? []).length, total: data.inhibit_rules })}</p>}
          </section>

          <section>
            <h2 className={SECTION}>{tr('alertInbox.routing.test.title', 'Test labels')}</h2>
            <p className="mt-1 text-xs text-fg-neutral-muted">{tr('alertInbox.routing.test.hint', 'Give an alert name and labels, one name=value per line, to see where an alert like that goes. Nothing is sent or changed.')}</p>
            <form className="mt-2 grid gap-2 max-w-xl" onSubmit={(e) => { e.preventDefault(); submit() }}>
              <TextField value={alertname} onChange={(e) => setAlertname(e.target.value)} maxLength={200} placeholder={tr('alertInbox.routing.test.alertname', 'Alert name')} aria-label={tr('alertInbox.routing.test.alertname', 'Alert name')} className="w-full" data-testid="routing-test-alertname" />
              <Textarea mono value={pairs} onChange={(e) => setPairs(e.target.value)} rows={3} maxLength={2000} placeholder={'namespace=payments\nseverity=critical'} aria-label={tr('alertInbox.routing.test.labels', 'Labels')} className="w-full" data-testid="routing-test-labels" />
              <div className="flex items-center gap-3">
                <ActionButton type="submit" variant="brandSolid" loading={test.isFetching} disabled={test.isFetching} data-testid="routing-test-run">{tr('alertInbox.routing.test.run', 'Test')}</ActionButton>
                {inputError && <p role="alert" className="text-sm text-fg-critical break-words" data-testid="routing-test-input-error">{inputError}</p>}
              </div>
            </form>
            {asked && test.isFetching && <LoadingSection size={24} className="mt-3" />}
            {asked && !test.isFetching && test.error && (
              <p role="alert" className="mt-3 text-sm text-fg-critical break-words" data-testid="routing-test-failed">
                {tr('alertInbox.routing.test.failed', 'The test could not be read: {{reason}}', { reason: failureText(test.error) })}
              </p>
            )}
            {/* the same test read again keeps its answer, and the focus in it, while it reads and under a failure line */}
            {asked && explain && <ExplainView explain={explain} receivedAt={test.dataUpdatedAt} />}
          </section>
        </>
      )}
    </Card>
  )
}

type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

// The status gives the configuration rewritten, which drops a route's `group_by: []`: a route that shows none under one
// that groups inherits it or groups nothing, and the page cannot tell which.
function UnknownGroup({ tr }: { tr: Tr }) {
  return <span className="ml-1 text-fg-neutral-muted" data-testid="routing-group-unknown" title={tr('alertInbox.routing.groupUnknownHint', 'The store gives its configuration rewritten, where a route\'s group_by: [] is dropped. This route inherits the grouping shown or has group_by: [] (one group).')}>({tr('alertInbox.routing.groupUnknown', 'inherited, or all in one group')})</span>
}

function textHelpers(tr: Tr) {
  const names = (list?: string[]) => (list && list.length ? list.join(', ') : '-')
  const matchersOf = (m?: string[]): ReactNode => (m && m.length
    ? <span className="flex flex-wrap gap-1">{m.map((x) => <ValueChip key={x} mono className={CHIP}>{x}</ValueChip>)}</span>
    : <span className="text-fg-neutral-muted">{tr('alertInbox.routing.allAlerts', 'every alert')}</span>)
  // "..." is Alertmanager's way to say the alerts are not grouped: said the same in the tree and in a test's routes
  // an empty group_by is Alertmanager's `[]`: every alert of the route in one group
  const groupText = (list?: string[]) => (list?.[0] === '...' ? tr('alertInbox.routing.ungrouped', 'not grouped') : list && list.length ? names(list) : tr('alertInbox.routing.oneGroup', 'all in one group'))
  return { names, matchersOf, groupText }
}

// What a test of labels answered, drawn from the server's explain as it is.
export function ExplainView({ explain, receivedAt }: { explain: RoutingExplain; receivedAt?: number }) {
  const { t } = useTranslation()
  const storeNow = useStoreNow(explain.evaluated_at, receivedAt)
  const tr: Tr = (key, fallback, opts) => t(key, { defaultValue: fallback, ...opts })
  const { names, matchersOf, groupText } = textHelpers(tr)
  const timing = (m: RoutingMatch, k: 'group_wait' | 'group_interval' | 'repeat_interval') => `${m[k]}${m.timing_defaults?.includes(k) ? ` (${tr('alertInbox.routing.defaultShort', 'default')})` : ''}`
  return (
    <div className="mt-4 space-y-4" data-testid="routing-explain">
      <div>
        <h3 className="text-label-title text-fg-neutral-muted">{tr('alertInbox.routing.test.labelsUsed', 'Labels used')}</h3>
        <span className="mt-1 flex flex-wrap gap-1">{Object.entries(explain.labels).map(([k, v]) => <ValueChip key={k} mono className={CHIP}>{k}={v}</ValueChip>)}</span>
      </div>

      <div>
        <h3 className="text-label-title text-fg-neutral-muted">{tr('alertInbox.routing.test.routes', 'Routes taken')}</h3>
        {explain.matches.length === 0
          ? <p className="mt-1 text-sm text-fg-neutral-muted" data-testid="routing-explain-nomatch">{tr('alertInbox.routing.test.noRoute', 'No route takes an alert with these labels.')}</p>
          : (
            <div className="mt-1 overflow-x-auto" tabIndex={0} role="region" aria-label={tr('alertInbox.routing.test.routes', 'Routes taken')}>
              <Table minWidth="40rem" data-testid="routing-explain-matches" data-list-bounded="the routes one alert takes, a path through one tree">
                <TableHead>
                  <tr>
                    <th className={TH}>{tr('alertInbox.routing.col.path', 'Path')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.receiver', 'Receiver')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.groupBy', 'Group by')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.timings', 'Wait / interval / repeat')}</th>
                    <th className={TH}>{tr('alertInbox.routing.col.intervals', 'Time intervals')}</th>
                  </tr>
                </TableHead>
                <TableBody>
                  {explain.matches.map((m, i) => (
                    <tr key={i} className="text-fg-neutral align-top" data-testid="routing-explain-match">
                      <td className="py-2 px-3 text-xs break-all">{m.path.join(' › ')}{m.continue ? ` (${tr('alertInbox.routing.col.continue', 'Continue').toLowerCase()})` : ''}</td>
                      <td className="py-2 px-3 text-xs break-all">{m.receiver}</td>
                      <td className="py-2 px-3 text-xs break-all">{groupText(m.group_by)}{m.group_by_unknown && <UnknownGroup tr={tr} />}</td>
                      <td className="py-2 px-3 text-xs whitespace-nowrap">{timing(m, 'group_wait')} / {timing(m, 'group_interval')} / {timing(m, 'repeat_interval')}</td>
                      <td className="py-2 px-3 text-xs break-all">
                        <RouteIntervals mute={m.mute_time_intervals} active={m.active_time_intervals} hold={m.time_hold} intervals={explain.intervals} evaluatedAt={explain.evaluated_at} storeNow={storeNow} />
                      </td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
      </div>

      <div>
        <h3 className="text-label-title text-fg-neutral-muted">{tr('alertInbox.routing.test.store', 'What the store decided')}</h3>
        {explain.store_time_note ? <p className="mt-1 text-xs text-fg-neutral-muted" data-testid="routing-explain-store-time">{tr('alertInbox.routing.test.storeNoTime', 'The store\'s state of an alert says nothing of time intervals: an alert it holds as firing can be held by one.')}</p> : null}
        {(explain.store_total ?? 0) > (explain.store?.length ?? 0) ? (
          <p className="mt-1 text-xs text-fg-neutral-muted" data-testid="routing-explain-store-count">
            {tr('alertInbox.routing.test.storeCount', '{{total}} alerts: {{states}}. {{shown}} shown.', { total: explain.store_total, shown: explain.store?.length ?? 0, states: Object.entries(explain.store_states ?? {}).map(([state, n]) => `${n} ${state}`).join(', ') })}
          </p>
        ) : null}
        {(explain.store ?? []).length === 0
          ? <p className="mt-1 text-sm text-fg-neutral-muted" data-testid="routing-explain-nostore">{tr('alertInbox.routing.test.noStore', 'The store holds no alert with these labels now.')}</p>
          : (
            <ul className="mt-1 text-sm text-fg-neutral space-y-1" data-testid="routing-explain-store">
              {(explain.store ?? []).map((s) => (
                <li key={s.fingerprint} className="text-xs break-all" data-testid="routing-explain-store-alert">
                  {s.state}
                  {s.receivers?.length ? ` · ${tr('alertInbox.routing.col.receiver', 'Receiver')}: ${names(s.receivers)}` : ''}
                  {s.silenced_by?.length ? ` · ${tr('alertInbox.routing.test.silencedBy', 'silenced by')} ${names(s.silenced_by)}` : ''}
                  {s.inhibited_by?.length ? ` · ${tr('alertInbox.routing.test.inhibitedBy', 'inhibited by')} ${s.inhibited_by.map((i) => i.alertname || i.fingerprint).join(', ')}` : ''}
                </li>
              ))}
            </ul>
          )}
      </div>

      <div>
        <h3 className="text-label-title text-fg-neutral-muted">{tr('alertInbox.routing.inhibit', 'Inhibit rules')}</h3>
        {(explain.inhibit ?? []).length === 0
          ? <p className="mt-1 text-sm text-fg-neutral-muted" data-testid="routing-explain-noinhibit">{tr('alertInbox.routing.test.noInhibit', 'No inhibit rule has target conditions these labels meet.')}</p>
          : (
            <ul className="mt-1 space-y-2" data-testid="routing-explain-inhibit">
              {(explain.inhibit ?? []).map((h, i) => (
                <li key={`${h.name}:${i}`} className="text-xs text-fg-neutral break-words" data-testid="routing-explain-inhibit-rule">
                  <span className="font-medium">{h.name}</span>
                  {' · '}{h.predicted ? tr('alertInbox.routing.test.wouldInhibit', 'would inhibit it now') : tr('alertInbox.routing.test.wouldNot', 'no source alert now')}
                  {h.source_alerts?.length ? ` · ${tr('alertInbox.routing.test.sources', 'sources')}: ${h.source_alerts.map((s) => `${s.alertname} (${s.state})`).join(', ')}` : ''}
                  {h.equal_labels_not_given?.length ? ` · ${tr('alertInbox.routing.test.notGiven', 'equal labels not given')}: ${names(h.equal_labels_not_given)}` : ''}
                  <span className="mt-1 flex flex-wrap gap-1">{h.source?.map((x) => <ValueChip key={`s${x}`} mono className={CHIP}>{x}</ValueChip>)}</span>
                  {h.note && <span className="mt-1 block text-fg-neutral-muted">{h.note}</span>}
                </li>
              ))}
            </ul>
          )}
        {explain.inhibit_note && <p className="mt-1 text-xs text-fg-neutral-muted">{explain.inhibit_note}</p>}
      </div>

      <div>
        <h3 className="text-label-title text-fg-neutral-muted">{tr('alertInbox.routing.test.silences', 'Silences')}</h3>
        {(explain.silences_total ?? 0) > (explain.silences?.length ?? 0) ? (
          <p className="mt-1 text-xs text-fg-neutral-muted" data-testid="routing-explain-silence-count">
            {tr('alertInbox.routing.test.silenceCount', '{{total}} silences: {{blocking}} muting these labels now. {{shown}} shown.', { total: explain.silences_total, blocking: explain.silences_blocking ?? 0, shown: explain.silences?.length ?? 0 })}
          </p>
        ) : null}
        {(explain.silences ?? []).length === 0
          ? <p className="mt-1 text-sm text-fg-neutral-muted" data-testid="routing-explain-nosilence">{tr('alertInbox.routing.test.noSilence', 'No silence covers these labels.')}</p>
          : (
            <ul className="mt-1 space-y-2" data-testid="routing-explain-silences">
              {(explain.silences ?? []).map((s) => (
                <li key={s.id} className="text-xs text-fg-neutral break-words" data-testid="routing-explain-silence">
                  {s.state} · {s.scope ?? 'cluster'} · <span title={utcTitle(s.endsAt)}>{formatTime(s.endsAt)}</span>
                  <span className="mt-1 flex flex-wrap gap-1">{matchersOf(s.matchers)}</span>
                  {s.depends_on_labels_not_given?.length ? <span className="block text-fg-neutral-muted">{tr('alertInbox.routing.test.dependsOn', 'covers it only if these labels hold')}: {names(s.depends_on_labels_not_given)}</span> : null}
                  {s.comment && <span className="block text-fg-neutral-muted">{s.comment}</span>}
                </li>
              ))}
            </ul>
          )}
      </div>

      {(explain.notes ?? []).length > 0 && (
        <ul className="list-disc pl-5 text-xs text-fg-neutral-muted space-y-1" data-testid="routing-explain-notes">
          {(explain.notes ?? []).map((n, i) => <li key={i} className="break-words">{n}</li>)}
        </ul>
      )}
    </div>
  )
}
