import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, CircleHelp, CircleMinus, CircleX, Copy, Check, HandIcon, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { clustersApi, type CheckFix, type CheckRow, type ClusterMeta } from '@/services/api/clusters'
import { copyText } from '@/utils/clipboard'
import { failureText } from '@/utils/failureText'
import { usePermission } from '@/hooks/usePermission'
import { ASK_AGAIN_AFTER_SAVE_MS, answerAge, answerOf, canUseNames, docUrl, suggestLines, fixKind, orderedSections, rowTitle, runAgainWait, sectionTitle, stateView, summarize, TONE_CLASS, type CheckIcon } from './clusterCheckView'

const ICONS: Record<CheckIcon, typeof CircleCheck> = {
  ok: CircleCheck,
  warn: TriangleAlert,
  missing: CircleX,
  off: CircleMinus,
  unchecked: CircleHelp,
  manual: HandIcon,
}

// A line or a block of text with a button that copies it.
function CopyBox({ text, testId, block }: { text: string; testId: string; block?: boolean }) {
  const { t } = useTranslation()
  // what was pressed and how it went: the word stays until the next press or until the text it copies is another
  const [done, setDone] = useState<{ text: string; ok: boolean } | null>(null)
  const press = async () => setDone({ text, ok: await copyText(text) })
  const state = done?.text !== text ? 'idle' : done.ok ? 'copied' : 'failed'
  return (
    <div className="mt-1 flex items-start gap-2 rounded-lg border border-hairline bg-slate-900 px-3 py-2">
      {block
        ? <pre data-testid={testId} className="min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-xs text-slate-200">{text}</pre>
        : <code data-testid={testId} className="min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-xs text-slate-200">{text}</code>}
      <button type="button" data-testid={`${testId}-copy`} onClick={press} className="btn-row shrink-0">
        {state === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {state === 'copied' ? t('cluster.check.copied', { defaultValue: 'Copied' }) : state === 'failed' ? t('cluster.check.copyFailed', { defaultValue: 'Not copied' }) : t('cluster.check.copy', { defaultValue: 'Copy' })}
      </button>
    </div>
  )
}

function FixBlock({ fix, rowId, language, everyCluster }: { fix: CheckFix; rowId: string; language: string; everyCluster?: boolean }) {
  const { t } = useTranslation()
  const kind = fixKind(fix.kind)
  const link = docUrl(fix, language)
  return (
    <div className="mt-2" data-testid={`check-fix-${rowId}`}>
      <p className="text-xs font-semibold text-slate-400">
        {everyCluster && fix.kind === 'values' ? t('cluster.check.suggest.orEvery', { defaultValue: 'Or for every cluster (chart values)' }) : t(kind.key, { defaultValue: kind.label })}
      </p>
      <CopyBox text={fix.text} testId={`check-fix-text-${rowId}`} block={fix.kind !== 'command'} />
      {link && (
        <a href={link} target="_blank" rel="noreferrer" data-testid={`check-fix-doc-${rowId}`} className="mt-1 inline-block text-xs text-primary-400 underline">
          {t('cluster.check.doc', { defaultValue: 'Why this is needed' })}
        </a>
      )}
    </div>
  )
}

type UseNames = 'idle' | 'confirm' | 'saving' | 'saved' | 'failed'

// "Use for this cluster": the row's suggestion is the `label_names` of a PATCH and is sent as it came. It shows the names
// first, saves on a second press, and says what happened where the button was.
function UseNames({ row, clusterId, reasked, onSaved }: { row: CheckRow; clusterId: string; reasked: number; onSaved: () => void }) {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const [phase, setPhase] = useState<UseNames>('idle')
  const [failure, setFailure] = useState('')
  // the window has finished asking again: the row says what it finds now
  useEffect(() => { setPhase((p) => (p === 'saved' ? 'idle' : p)) }, [reasked])
  const lines = suggestLines(row.suggest)
  const save = async () => {
    setPhase('saving')
    try {
      await clustersApi.updateCluster(clusterId, { label_names: row.suggest })
      setPhase('saved')
      onSaved()
    } catch (e: unknown) {
      setFailure(failureText(e))
      setPhase('failed')
    }
  }
  return (
    <div className="mt-2" data-testid={`check-suggest-${row.id}`}>
      {phase === 'idle' && (
        <button type="button" data-testid={`check-suggest-use-${row.id}`} onClick={() => setPhase('confirm')} className="btn-row">
          {tr('cluster.check.suggest.use', 'Use for this cluster')}
        </button>
      )}
      {(phase === 'confirm' || phase === 'saving' || phase === 'failed') && (
        <div className="rounded-lg border border-hairline px-3 py-2">
          <div data-testid={`check-suggest-names-${row.id}`} className="text-xs text-slate-200 [overflow-wrap:anywhere]">
            {lines.map((l) => (
              <p key={l.signal}>
                {l.pairs === null
                  ? tr('cluster.check.suggest.clear', "Clear this cluster's names for {{signal}}", { signal: l.title })
                  : `${l.title}: ${l.pairs.join(', ')}`}
              </p>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">{tr('cluster.check.suggest.note', 'Saved for this cluster only. The other clusters keep the install’s names.')}</p>
          <div className="mt-2 flex items-center gap-2">
            <button type="button" data-testid={`check-suggest-confirm-${row.id}`} onClick={() => void save()} disabled={phase === 'saving'} aria-busy={phase === 'saving' || undefined} className="btn-row">
              {phase === 'saving' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {tr('cluster.check.suggest.confirm', 'Save these names')}
            </button>
            <button type="button" data-testid={`check-suggest-cancel-${row.id}`} onClick={() => setPhase('idle')} disabled={phase === 'saving'} className="btn-row">
              {tr('common.cancel', 'Cancel')}
            </button>
          </div>
        </div>
      )}
      {phase === 'failed' && (
        <p role="alert" data-testid={`check-suggest-status-${row.id}`} className="mt-1 text-xs text-notice-text-failed [overflow-wrap:anywhere]">
          {tr('cluster.check.suggest.failed', 'Not saved: {{reason}}', { reason: failure })}
        </p>
      )}
      {phase === 'saved' && (
        <p role="status" data-testid={`check-suggest-status-${row.id}`} className="text-xs text-notice-text-succeeded">
          {tr('cluster.check.suggest.saved', 'Saved. Checking again in 5 seconds.')}
        </p>
      )}
    </div>
  )
}

function RowView({ row, language, clusterId, reasked, canUse, onNamesSaved }: { row: CheckRow; language: string; clusterId: string; reasked: number; canUse: boolean; onNamesSaved: () => void }) {
  const { t } = useTranslation()
  const view = stateView(row.state)
  const Icon = ICONS[view.icon]
  const title = rowTitle(row)
  const label = title.key ? t(title.key, { defaultValue: title.label, ...(title.vars ?? {}) }) : title.label
  return (
    <li className="border-b border-hairline py-3 last:border-b-0" data-testid={`check-row-${row.id}`} data-state={row.state}>
      <div className="flex items-start gap-2">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${TONE_CLASS[view.tone]}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-medium text-ink">{label}</span>
            <span className={`text-xs ${TONE_CLASS[view.tone]}`} data-testid={`check-state-${row.id}`}>{t(view.key, { defaultValue: view.label })}</span>
          </div>
          {row.detail && <p className="mt-0.5 text-sm text-slate-300 [overflow-wrap:anywhere]">{row.detail}</p>}
          {row.verify && (
            <div className="mt-2">
              <p className="text-xs font-semibold text-slate-400">{t('cluster.check.verify', { defaultValue: 'Verify' })}</p>
              <CopyBox text={row.verify} testId={`check-verify-${row.id}`} />
            </div>
          )}
          {canUse && <UseNames row={row} clusterId={clusterId} reasked={reasked} onSaved={onNamesSaved} />}
          {row.fix && <FixBlock fix={row.fix} rowId={row.id} language={language} everyCluster={canUse} />}
        </div>
      </div>
    </li>
  )
}

// Admin → Clusters → Check: asks the cluster what Kubeast needs of it, as the person who pressed it, and shows each answer
// with a command to ask the same by hand and a piece to apply. It asks when the window opens and when Run again is
// pressed (after the server's 30 seconds), never on a timer.
export default function ClusterCheck({ cluster, onClose }: { cluster: ClusterMeta; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  const query = useQuery({
    queryKey: ['connection-check', cluster.id],
    queryFn: () => clustersApi.connectionCheck(cluster.id),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const answer = answerOf(query.data)
  const [now, setNow] = useState(() => Date.now())
  const wait = runAgainWait(answer?.fresh_until, now)
  useEffect(() => {
    if (!answer) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [answer?.checked_at, answer?.fresh_until]) // eslint-disable-line react-hooks/exhaustive-deps
  const { has } = usePermission()
  const queryClient = useQueryClient()
  // the names were saved: the cluster lists hold them now, and the window asks again once the other servers have them,
  // whatever Run again says (the server's kept answer is keyed by the cluster's configuration, so it is a new one)
  // The servers read a changed cluster every 5 s, so an answer that comes back unchanged (the same time, or a failure) is
  // asked for again, twice at most; the rows keep "Saved" until the asking has ended.
  const askAgain = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)
  const [reasked, setReasked] = useState(0)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; if (askAgain.current) clearTimeout(askAgain.current) }
  }, [])
  const scheduleAsk = (attempt: number, before: string | undefined) => {
    askAgain.current = setTimeout(() => {
      askAgain.current = null
      void query.refetch().then((r) => {
        if (!alive.current) return
        if ((r.isError || r.data?.checked_at === before) && attempt < 2) scheduleAsk(attempt + 1, before)
        else setReasked((n) => n + 1)
      })
    }, ASK_AGAIN_AFTER_SAVE_MS)
  }
  const onNamesSaved = () => {
    void queryClient.invalidateQueries({ queryKey: ['clusters-all'] })
    void queryClient.invalidateQueries({ queryKey: ['clusters-accessible'] })
    if (askAgain.current) clearTimeout(askAgain.current)
    scheduleAsk(0, answer?.checked_at)
  }
  const busy = query.isFetching
  const summary = summarize(answer?.sections)
  const age = answerAge(answer?.checked_at, now)

  return (
    <ModalFrame
      title={tr('cluster.check.title', 'Connection check')}
      subtitle={tr('cluster.check.subtitle', 'What Kubeast finds on {{name}}, asked as you. A command beside a row asks the same by hand.', { name: cluster.display_name })}
      size="lg"
      body="scroll"
      onClose={onClose}
      testId="cluster-check"
      footerStart={answer && (
        <span className="text-xs text-slate-400" data-testid="cluster-check-age">
          {answer.cached
            ? tr('cluster.check.cachedAge', 'Answer from {{s}} s ago', { s: age ?? 0 })
            : tr('cluster.check.freshAge', 'Asked {{s}} s ago', { s: age ?? 0 })}
        </span>
      )}
      footer={
        <>
          <button
            type="button"
            data-testid="cluster-check-again"
            onClick={() => void query.refetch()}
            disabled={busy || wait > 0}
            aria-busy={busy || undefined}
            className={modalButton.cancel}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {wait > 0 ? tr('cluster.check.againWait', 'Run again in {{s}} s', { s: wait }) : tr('cluster.check.again', 'Run again')}
          </button>
          <button type="button" onClick={onClose} className={modalButton.cancel}>{tr('common.close', 'Close')}</button>
        </>
      }
    >
      {query.isLoading && <p className="text-sm text-slate-400" data-testid="cluster-check-loading">{tr('cluster.check.loading', 'Asking the cluster...')}</p>}
      {query.isError && (
        <p role="alert" data-testid="cluster-check-error" className="text-sm text-red-400 [overflow-wrap:anywhere]">
          {tr('cluster.check.failed', 'The check did not run: {{reason}}', { reason: failureText(query.error) })}
        </p>
      )}
      {answer && (
        <>
          <p className="mb-2 text-sm text-ink" data-testid="cluster-check-summary" role="status">
            {summary.attention > 0
              ? tr('cluster.check.attention', '{{n}} to fix', { n: summary.attention })
              : tr('cluster.check.allWell', 'Nothing to fix')}
            {summary.open > 0 && <span className="text-slate-400">{` · ${tr('cluster.check.open', '{{n}} not decided', { n: summary.open })}`}</span>}
          </p>
          {orderedSections(answer.sections).map((section) => {
            const title = sectionTitle(section.id)
            return (
              <section key={section.id} className="mb-4" data-testid={`check-section-${section.id}`}>
                <h3 className="text-sm font-semibold text-ink">{title.key ? t(title.key, { defaultValue: title.label }) : title.label}</h3>
                <ul>
                  {section.rows.map((row) => (
                    <RowView
                      key={row.id}
                      row={row}
                      language={i18n.resolvedLanguage ?? i18n.language}
                      clusterId={cluster.id}
                      reasked={reasked}
                      canUse={canUseNames(has, row)}
                      onNamesSaved={onNamesSaved}
                    />
                  ))}
                </ul>
              </section>
            )
          })}
        </>
      )}
    </ModalFrame>
  )
}
