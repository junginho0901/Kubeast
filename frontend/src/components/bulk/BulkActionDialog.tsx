import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import { ActionButton } from '@/components/ui/ActionButton'
import { WarningBox } from '@/components/ui/AlertDialog'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import { QuantityPicker } from '@/components/ui/QuantityPicker'
import { TextField } from '@/components/ui/TextField'
import { useAIContext } from '@/hooks/useAIContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { useCluster } from '@/contexts/ClusterContext'
import { getCurrentClusterID } from '@/services/clusterRef'
import { announceDone } from '@/services/createdNoticeStore'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import ClusterMark from '@/components/ClusterMark'
import { BULK_CONCURRENCY, failuresFirst, runBulk, tally, type BulkRow, type BulkState } from '@/utils/bulkRun'
import type { BulkAction } from './BulkBar'
import { bulkKey, type BulkTarget } from './bulkSelection'

/** What the window needs of the console's resource code, given by the screen (shared code does not import a module). */
export interface BulkHelpers {
  /** the resource type the object is read by */
  resourceType: (kind: string) => string
  /** the Argo CD Application that manages the object, or null */
  argoApp: (object: Record<string, unknown>, kind: string, cfg: unknown) => string | null
  /** whether the object is in a system namespace or is one the cluster runs on */
  isSystem: (kind: string, namespace: string, name: string) => boolean
  /** the replicas a text names, or null */
  parseReplicas: (text: string) => number | null
  /** the HPA that scales the workload, or null */
  scalingHpa: (hpas: readonly { name: string; target_ref_kind?: string; target_ref_name?: string }[], kind: string, name: string) => string | null
}

interface Props {
  helpers: BulkHelpers
  action: BulkAction
  kind: string
  targets: readonly BulkTarget[]
  /** called when the window closes: the keys of the rows that were not done (kept chosen), or null when none ran */
  onClose: (notDone: string[] | null) => void
}

interface PlanItem {
  target: BulkTarget
  system: boolean
  /** the Argo CD Application that manages it (warn) */
  argoApp?: string
  /** the object could not be read for the Argo CD check: said, not blocking */
  argoUnknown?: boolean
  /** the Argo CD guard refuses the change (block): this row is not sent */
  blocked?: string
  /** the HPA that scales it back */
  hpa?: string
}

const ACTION_EN: Record<BulkAction, string> = { delete: 'Delete', restart: 'Restart', scale: 'Scale' }
const STATE_EN: Record<BulkState, string> = { waiting: 'Waiting', running: 'Running', done: 'Done', gone: 'Already gone', failed: 'Failed', noAnswer: 'No answer: it may have been done', notSent: 'Not sent' }
const STATE_KEY: Record<BulkState, string> = { waiting: 'bulk.waiting', running: 'bulk.running', done: 'bulk.done', gone: 'bulk.gone', failed: 'bulk.failed', noAnswer: 'bulk.noAnswer', notSent: 'bulk.notSent' }
const STATE_TONE: Record<BulkState, string> = {
  waiting: 'text-fg-neutral-muted', running: 'text-fg-neutral', done: 'text-fg-positive-contrast', gone: 'text-fg-neutral-muted',
  failed: 'text-fg-critical-contrast', noAnswer: 'text-fg-warning-contrast', notSent: 'text-fg-neutral-muted',
}

function createdSeconds(t: BulkTarget): number | undefined {
  const ms = t.createdAt ? Date.parse(t.createdAt) : NaN
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined
}

/**
 * The window of an action on several rows. It names every object with its namespace and the cluster, asks for the count,
 * and sends one request per object as the person, 5 at a time, through the calls the single buttons make: each carries
 * its own rights, Argo CD guard, namespace protection and audit row. A row that fails says why and the rest go on; a
 * sign-out or a store that cannot record stops what was not yet sent.
 */
export function BulkActionDialog({ helpers, action, kind, targets, onClose }: Props) {
  const { t } = useTranslation()
  const tr = (k: string, fb: string, o?: Record<string, unknown>) => t(k, { defaultValue: fb, ...o })
  const { currentCluster } = useCluster()
  const clusters = useClusterList().data
  const featuresRead = useClusterFeatures()
  const argoCfg = featuresRead.data?.gitops?.argocd
  // the cluster the window opened on: every call names it, so a call never goes to the cluster chosen since
  const opened = useRef(currentCluster)
  const stopRequested = useRef(false)
  // the window going away (another cluster, another screen) stops what is not yet sent: nothing goes out unseen
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => { gone.current = true; stopRequested.current = true }
  }, [])
  // the features of the cluster say whether Argo CD is there to ask; until they are read, or when they could not be, that is not known
  // (the read has a placeholder, which is no answer: it is read while it is the placeholder that is held)
  const featuresPending = kind !== 'Pod' && (featuresRead.isPlaceholderData || (!featuresRead.data && !featuresRead.isError))
  const featuresFailed = kind !== 'Pod' && !featuresRead.data && !!featuresRead.isError

  // the objects are listed as they were chosen: system namespaces first, then as chosen
  const base = useMemo<PlanItem[]>(() => {
    const items = targets.map((target) => ({ target, system: helpers.isSystem(kind, target.namespace, target.name) }))
    return [...items.filter((i) => i.system), ...items.filter((i) => !i.system)]
  }, [targets, kind, helpers])

  // Argo CD (workloads and Jobs, not pods: they carry no mark) and the HPAs a scale may meet are read once as the window opens
  const [argo, setArgo] = useState<Record<string, { app?: string; unknown?: boolean }>>({})
  const [hpas, setHpas] = useState<Record<string, string>>({})
  // the HPAs could not be read: a scale cannot say which of these an autoscaler will set back
  const [hpaUnread, setHpaUnread] = useState(false)
  const checkArgo = !!argoCfg?.enabled && kind !== 'Pod'
  // the Argo CD read has ended (or none is asked): until then the count cannot be confirmed, so no row goes out before a block is known
  const [argoRead, setArgoRead] = useState(false)
  const argoReady = !featuresPending && (!checkArgo || argoRead)
  useEffect(() => {
    if (!checkArgo) return
    setArgoRead(false)
    let live = true
    const found: Record<string, { app?: string; unknown?: boolean }> = {}
    void runBulk(base, async ({ target }) => {
      const object = await api.getResourceJson(helpers.resourceType(kind), target.name, target.namespace)
      const app = helpers.argoApp(object, kind, argoCfg)
      if (app) found[bulkKey(target)] = { app }
    }, {
      concurrency: BULK_CONCURRENCY,
      // a window closed before the read ended asks no more; a read that stopped (401, 503) leaves the rows after it unread, and says so
      shouldStop: () => (live ? null : 'closed'),
      onRow: (i, row) => { if (row.state === 'failed' || row.state === 'noAnswer' || (row.state === 'notSent' && live)) found[bulkKey(base[i].target)] = { unknown: true } },
    }).then(() => { if (live) { setArgo(found); setArgoRead(true) } })
    return () => { live = false }
  }, [base, checkArgo, kind, argoCfg, helpers])
  useEffect(() => {
    if (action !== 'scale') return
    let live = true
    const namespaces = [...new Set(base.map((i) => i.target.namespace))]
    // one namespace: that one's HPAs; several: all of them once
    const read = namespaces.length === 1 ? api.getHPAs(namespaces[0]) : api.getAllHPAs()
    read.then((list) => {
      if (!live) return
      const found: Record<string, string> = {}
      for (const i of base) {
        const name = helpers.scalingHpa(list.filter((h) => (h as { namespace?: string }).namespace === undefined || (h as { namespace?: string }).namespace === i.target.namespace), kind, i.target.name)
        if (name) found[bulkKey(i.target)] = name
      }
      setHpas(found)
    }).catch(() => { if (live) setHpaUnread(true) })
    return () => { live = false }
  }, [action, base, kind, helpers])

  const plan = useMemo<PlanItem[]>(() => base.map((i) => {
    const a = argo[bulkKey(i.target)]
    const blocked = a?.app && argoCfg?.mode === 'block' ? a.app : undefined
    return { ...i, argoApp: a?.app, argoUnknown: a?.unknown || featuresFailed, blocked, hpa: hpas[bulkKey(i.target)] }
  }), [base, argo, argoCfg?.mode, hpas, featuresFailed])

  const [rows, setRows] = useState<BulkRow[]>(() => base.map(() => ({ state: 'waiting' })))
  const [phase, setPhase] = useState<'confirm' | 'running' | 'result'>('confirm')
  const [typed, setTyped] = useState('')
  const [replicasText, setReplicasText] = useState('')
  const [stoppedBecause, setStoppedBecause] = useState<string | null>(null)

  // a blocked row is decided before anything is sent: it is not sent and not counted, and says so after the run too
  const shownRows: BulkRow[] = rows.map((r, i) => (plan[i].blocked
    ? { state: 'notSent', message: tr('bulk.argoBlocked', 'Managed by Argo CD application "{{app}}". Not sent.', { app: plan[i].blocked }) }
    : r))
  const sendable = plan.map((_, i) => i).filter((i) => !plan[i].blocked)
  const count = sendable.length
  const replicas = action === 'scale' ? helpers.parseReplicas(replicasText) : null
  const valid = action !== 'scale' || replicas !== null
  const typedRight = argoReady && typed.trim() === String(count) && count > 0
  const results = tally(phase === 'confirm' ? [] : rows.filter((_, i) => !plan[i].blocked))
  const busy = phase === 'running'
  // the rows with an answer or given up on, for the bar
  const settled = rows.filter((r, i) => !plan[i].blocked && r.state !== 'waiting' && r.state !== 'running').length

  // Leaving the screen (another page, another cluster) while the run goes on stops what is not yet sent, and the window is
  // gone to say so: the page the person lands on says it, as it says a delete that ended. What was in flight may have been done.
  const progress = useRef({ phase, rows, count, action })
  useEffect(() => { progress.current = { phase, rows, count, action } })
  useEffect(() => () => {
    const p = progress.current
    if (p.phase !== 'running') return
    const done = p.rows.filter((r) => r.state === 'done' || r.state === 'gone').length
    announceDone(typeof window === 'undefined' ? '' : window.location.pathname, 'bulk.left', 'You left the screen while {{action}} was running: {{done}} of {{total}} were done. The rest was not sent, or its answer was not seen.', { action: ACTION_EN[p.action], done, total: p.count })
  }, [])

  const send = async (indexes: number[]) => {
    stopRequested.current = false
    setPhase('running')
    setStoppedBecause(null)
    setRows((prev) => prev.map((r, i) => (indexes.includes(i) ? { state: 'waiting' } : r)))
    // every call names the cluster the window opened on, so what is still to go never reaches the cluster chosen since
    const cluster = opened.current || undefined
    const why = await runBulk(indexes, async (i) => {
      const { target } = plan[i]
      if (action === 'delete') {
        if (kind === 'Pod') await api.deletePod(target.namespace, target.name, false, createdSeconds(target), cluster)
        else await api.deleteJob(target.namespace, target.name, createdSeconds(target), cluster)
      } else if (action === 'restart') await api.restartWorkload(target.namespace, target.name, kind, cluster)
      else await api.scaleWorkload(target.namespace, target.name, kind, replicas as number, cluster)
    }, {
      missingIsGone: kind === 'Pod',
      onRow: (n, row) => { if (!gone.current) setRows((prev) => prev.map((r, i) => (i === indexes[n] ? row : r))) },
      // read at the moment each request is about to go, from where the selected cluster is kept: the window need not draw again
      shouldStop: () => (stopRequested.current
        ? tr('bulk.stoppedByYou', 'Stopped.')
        : getCurrentClusterID() !== opened.current ? tr('bulk.clusterChanged', 'The cluster was changed.') : null),
    })
    if (gone.current) return
    setStoppedBecause(why)
    setPhase('result')
  }

  // the confirm button goes away as the run starts and Stop as it ends: the focus goes to the button that is there
  const stopButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (phase === 'running') stopButton.current?.focus()
    else if (phase === 'result') closeButton.current?.focus()
  }, [phase])

  const failedIndexes = rows.map((r, i) => (r.state === 'failed' && !plan[i].blocked ? i : -1)).filter((i) => i >= 0)
  const close = () => {
    if (phase === 'confirm') return onClose(null)
    onClose(plan.filter((p, i) => !p.blocked && rows[i].state !== 'done' && rows[i].state !== 'gone').map((p) => bulkKey(p.target)))
  }
  const copyList = () => {
    const text = plan.map((p, i) => [bulkKey(p.target), tr(STATE_KEY[shownRows[i].state], STATE_EN[shownRows[i].state]), shownRows[i].message ?? ''].join('\t')).join('\n')
    void navigator.clipboard?.writeText(text)
  }

  useAIContext({
    source: 'BulkActionDialog',
    summary: `${ACTION_EN[action]} ${targets.length} ${kind} — ${phase}`,
    data: {
      action, kind, cluster: opened.current, phase,
      total: count, done: results.done, failed: results.failed, not_sent: results.notSent + (plan.length - count), no_answer: results.noAnswer,
      failures: rows.map((r, i) => (r.state === 'failed' ? { name: bulkKey(plan[i].target), reason: r.message } : null)).filter(Boolean).slice(0, 10),
    },
  }, [action, kind, targets.length, phase, count, results.done, results.failed, results.notSent, rows, plan])

  const order = phase === 'confirm' ? plan.map((_, i) => i) : failuresFirst(shownRows)
  const title = phase === 'confirm'
    ? `${ACTION_EN[action]} ${targets.length} ${kind}`
    : tr('bulk.result', '{{done}} of {{total}} done', { done: results.done, total: results.total })
  // the status line moves in tenths while the run goes: a line per item, up to 50 of them, would still be read out long after a failure
  const step = Math.max(1, Math.ceil(results.total / 10))
  const saidDone = phase === 'result' ? title : tr('bulk.result', '{{done}} of {{total}} done', { done: Math.floor(results.done / step) * step, total: results.total })
  // the first failure is said at once, later ones in the same tenths, and the last line has the exact number
  const saidFailed = phase === 'result' || results.failed === 0 ? results.failed : Math.max(1, Math.floor(results.failed / step) * step)

  return (
    <Dialog
      size="md"
      title={title}
      subtitle={(
        <span className="inline-flex flex-wrap items-center gap-2" data-testid="bulk-cluster">
          {tr('bulk.cluster', 'Cluster {{cluster}}', { cluster: opened.current })}
          <ClusterMark mark={clusters?.find((c) => c.id === opened.current)?.display_mark} />
        </span>
      )}
      onClose={close}
      busy={busy}
      body="scroll"
      testId="bulk-dialog"
      footer={
        <>
          {busy && (
            <ActionButton ref={stopButton} size="small" className="hit-area-40" onClick={() => { stopRequested.current = true }} data-testid="bulk-stop">
              {tr('bulk.stop', 'Stop')}
            </ActionButton>
          )}
          {phase === 'result' && (
            <>
              <ActionButton size="small" className="hit-area-40" onClick={copyList} data-testid="bulk-copy">{tr('bulk.copyList', 'Copy the list')}</ActionButton>
              {failedIndexes.length > 0 && (
                <ActionButton size="small" variant="brandSolid" onClick={() => void send(failedIndexes)} data-testid="bulk-retry">
                  {tr('bulk.retry', 'Try the failed again')}
                </ActionButton>
              )}
            </>
          )}
          {!busy && <ActionButton ref={closeButton} size="small" className="hit-area-40" onClick={close} data-testid="bulk-close">{tr('common.close', 'Close')}</ActionButton>}
          {phase === 'confirm' && (
            <ActionButton
              size="small"
              variant={action === 'delete' ? 'criticalSolid' : 'brandSolid'}
              disabled={!typedRight || !valid}
              onClick={() => void send(sendable)}
              data-testid="bulk-confirm"
            >
              {ACTION_EN[action]}
            </ActionButton>
          )}
        </>
      }
    >
      <div className="space-y-3 text-sm">
        {/* there before the run starts, so what it says next is read out: the failures first, then how many are done */}
        <p role="status" className="sr-only" data-testid="bulk-said">
          {phase === 'confirm' ? '' : [results.failed > 0 ? tr('bulk.saidFailed', '{{failed}} failed', { failed: saidFailed }) : '', saidDone].filter(Boolean).join(', ')}
        </p>
        {phase === 'result' && stoppedBecause && (
          <WarningBox>{tr('bulk.stopped', 'Stopped: the rest was not sent. {{reason}}', { reason: stoppedBecause })}</WarningBox>
        )}
        {phase === 'confirm' && action === 'scale' && hpaUnread && (
          <WarningBox>{tr('bulk.hpaUnknown', 'Could not read the HPAs: an autoscaler may set these back.')}</WarningBox>
        )}
        {phase === 'confirm' && plan.some((p) => p.system) && (
          <WarningBox>{tr('bulk.system', 'Some of these are in a system namespace. They are listed first.')}</WarningBox>
        )}
        {phase === 'confirm' && action === 'scale' && (
          <Field label={tr('bulk.replicas', 'Replicas for each')}>
            {(ids) => <QuantityPicker {...ids} value={replicasText} onChange={setReplicasText} data-testid="bulk-replicas" />}
          </Field>
        )}
        {phase !== 'confirm' && (
          <ProgressBar aria-label={tr('bulk.result', '{{done}} of {{total}} done', { done: results.done, total: results.total })} value={settled} max={results.total} />
        )}
        <ul className="max-h-72 overflow-y-auto rounded-xl border border-stroke-neutral-muted divide-y divide-stroke-neutral-subtle/60" data-testid="bulk-list">
          {order.map((i) => {
            const p = plan[i]
            const r = shownRows[i]
            return (
              <li key={bulkKey(p.target)} className="px-3 py-2">
                <div className="flex items-start justify-between gap-3">
                  <span className="font-mono text-xs break-all text-fg-neutral">{bulkKey(p.target)}</span>
                  {phase !== 'confirm' || p.blocked ? (
                    <span className={`inline-flex shrink-0 items-center gap-1 text-xs ${STATE_TONE[r.state]}`}>
                      {r.state === 'running' && <ProgressCircle size={14} />}
                      {tr(STATE_KEY[r.state], STATE_EN[r.state])}
                    </span>
                  ) : null}
                </div>
                {r.message && phase !== 'confirm' && <p className="mt-1 text-xs text-fg-neutral [overflow-wrap:anywhere]">{r.message}</p>}
                {phase === 'confirm' && p.blocked && <p className="mt-1 text-xs text-fg-warning-contrast">{r.message}</p>}
                {phase === 'confirm' && !p.blocked && p.argoApp && (
                  <p className="mt-1 text-xs text-fg-warning-contrast">{tr('bulk.argoWarn', 'Argo CD application "{{app}}" manages it: the next sync reverts this.', { app: p.argoApp })}</p>
                )}
                {phase === 'confirm' && p.argoUnknown && <p className="mt-1 text-xs text-fg-neutral-muted">{tr('bulk.argoUnknown', 'Could not check Argo CD.')}</p>}
                {phase === 'confirm' && p.hpa && <p className="mt-1 text-xs text-fg-warning-contrast">{tr('bulk.hpa', 'HPA "{{hpa}}" scales it and may set it back.', { hpa: p.hpa })}</p>}
                {phase === 'confirm' && p.system && <p className="mt-1 text-xs text-fg-critical-contrast">{tr('bulk.systemRow', 'System namespace')}</p>}
              </li>
            )
          })}
        </ul>
        {phase === 'confirm' && (
          <Field label={tr('bulk.typeCount', 'Type {{count}} to confirm', { count })}>
            {(ids) => (
              <TextField
                {...ids}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                inputMode="numeric"
                placeholder={String(count)}
                data-testid="bulk-type-count"
                mono
                className="w-32"
              />
            )}
          </Field>
        )}
      </div>
    </Dialog>
  )
}
