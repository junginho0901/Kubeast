import { useId, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { History, RefreshCw } from 'lucide-react'

import { api } from '@/services/api'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { dashboardsApi } from './api'
import { changesOn, lockedOf } from './access'
import type { Dashboard, DashboardEnvelope, VersionDocument, VersionRow } from './model'
import { errorText } from './variableState'
import { versionDiff } from './versionDiff'
import { MAX_MESSAGE, restoreVersion, saveDashboard, type RestoreOutcome, type SaveOutcome } from './writes'
import { backToTemplate, templateIdsOf, templatesApi, type Template } from './templates'
import { historyLayer, unreadableLayer, unreadableState, versionUnreadableLayer } from './screenLayers'
import { useAIContext } from '@/hooks/useAIContext'

// /dashboards/:id/history: the versions the service keeps of a dashboard, newest first, each with who saved it, when
// and its note. A version can be viewed, read only: its JSON and what differs from the current one. An older one can be
// restored: it is saved again as the newest version, and the versions in between stay in the list. The service keeps
// the latest versions for a while (its retention values), so an old version may no longer be listed.
export default function DashboardHistoryPage() {
  const { id = '' } = useParams()
  const one = useQuery({ queryKey: ['dashboards', 'one', id], queryFn: () => dashboardsApi.get(id), retry: false })
  const versions = useQuery({ queryKey: ['dashboards', 'versions', id], queryFn: () => dashboardsApi.versions(id), retry: false })
  return <HistoryView id={id} envelope={one.data} oneError={one.error} versions={versions.data?.items} versionsError={versions.error} loading={one.isPending || versions.isPending} refreshing={versions.isFetching} onRefresh={() => { void one.refetch(); void versions.refetch() }} />
}

export interface HistoryViewProps {
  id: string
  envelope?: DashboardEnvelope
  oneError?: unknown
  versions?: VersionRow[]
  versionsError?: unknown
  loading: boolean
  refreshing: boolean
  onRefresh: () => void
}

export function HistoryView({ id, envelope, oneError, versions, versionsError, loading, refreshing, onRefresh }: HistoryViewProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const [restoring, setRestoring] = useState<number | null>(null)
  const [done, setDone] = useState<RestoreOutcome | null>(null)
  const [viewing, setViewing] = useState<number | null>(null)
  const [backing, setBacking] = useState(false)
  const [backDone, setBackDone] = useState<SaveOutcome | null>(null)
  const d = envelope?.dashboard
  const current = d?.metadata.version ?? 0
  // a locked dashboard takes no restore or save back to its template (the service answers 409 dashboard_locked): said here, unlocked from its page
  const locked = !!d && lockedOf(d)
  const mayChange = !!d && changesOn(me.data, d.metadata.scope.cluster)
  const mayWrite = mayChange && !locked
  const error = oneError ?? versionsError
  const status = (error as { response?: { status?: number } } | null | undefined)?.response?.status
  const view = `/dashboards/${encodeURIComponent(id)}`
  // the floating chat is told the versions on screen, or why they could not be read (nothing while they are read)
  useAIContext(
    loading ? null
      : error ? unreadableLayer('dashboard_history', id, unreadableState(status), errorText(error))
      : d ? historyLayer({
        id, title: d.metadata.title, current, rows: versions ?? [], viewing,
        ...(done ? { restored: done.kind === 'restored' ? { kind: 'restored', from: done.from } : { kind: done.kind, reason: done.reason } } : {}),
      }) : null,
    [loading, error, status, id, d, current, versions, viewing, done],
  )

  // the template this dashboard was made from (its tag template:<id>), when the person may change it and the service still ships it
  const fromId = templateIdsOf(d?.metadata.tags)[0]
  const templates = useQuery({ queryKey: ['dashboards', 'templates'], queryFn: ({ signal }) => templatesApi.list(signal), enabled: !!fromId && mayWrite, retry: false, staleTime: 600_000 })
  const template = fromId && mayWrite ? templates.data?.items.find((x) => x.id === fromId) : undefined
  const backed = async (outcome: SaveOutcome) => {
    setBackDone(outcome)
    setBacking(false)
    if (outcome.kind === 'saved') await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
  }

  const restored = async (outcome: RestoreOutcome) => {
    setDone(outcome)
    setRestoring(null)
    if (outcome.kind === 'restored') await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
  }

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-6" data-testid="dashboard-history">
      <Link to={view} className="w-fit rounded-sm text-xs text-primary-400 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400" data-testid="history-back">
        {t('dashboards.edit.backToDashboard')}
      </Link>
      <div className="page-head items-center">
        <div className="min-w-0">
          <h1 className="flex items-center gap-3 text-3xl font-medium text-ink">
            <History aria-hidden className="h-7 w-7 shrink-0 text-slate-400" />
            <span className="truncate">{d ? t('dashboards.history.title', { title: d.metadata.title }) : t('dashboards.history.titlePlain')}</span>
          </h1>
          <p className="mt-1 text-sm text-slate-400">{t('dashboards.history.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {template && d && (
            <button type="button" onClick={() => { setBackDone(null); setBacking(true) }} className="btn btn-primary" data-testid="history-back-to-template" aria-label={t('dashboards.templates.backTitle', { title: d.metadata.title })}>
              {t('dashboards.templates.back')}
            </button>
          )}
          <button type="button" onClick={onRefresh} disabled={refreshing} className="btn btn-primary flex items-center gap-2 disabled:opacity-50" data-testid="history-refresh">
            <RefreshCw aria-hidden className={`h-4 w-4 ${refreshing ? 'animate-spin motion-reduce:animate-none' : ''}`} />
            {t('dashboards.view.refresh')}
          </button>
        </div>
      </div>

      {backDone?.kind === 'saved' && <p role="status" className="text-sm text-notice-text-succeeded" data-testid="history-back-done">{t('dashboards.templates.backDone', { version: backDone.envelope.dashboard.metadata.version ?? 0 })}</p>}
      {backDone && backDone.kind !== 'saved' && <p role="alert" className="text-sm text-notice-text-failed" data-testid="history-back-failed">{t('dashboards.templates.backFailed', { reason: backDone.kind === 'invalid' ? backDone.problems.map((p) => `${p.path} ${p.message}`).join('; ') : backDone.reason })}</p>}

      {mayChange && locked && <p role="status" className="text-sm text-notice-text-warning" data-testid="history-locked">{t('dashboards.view.lockedHint', 'This dashboard is locked against changes. Anyone who may edit it can unlock it.')}</p>}
      {done?.kind === 'restored' && <p role="status" className="text-sm text-notice-text-succeeded" data-testid="history-restored">{t('dashboards.history.restored', { from: done.from, version: done.envelope.dashboard.metadata.version ?? 0 })}</p>}
      {done && done.kind !== 'restored' && <p role="alert" className="text-sm text-notice-text-failed" data-testid="history-restore-failed">{done.kind === 'refused' && done.locked ? t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.') : done.kind === 'missing' ? t('dashboards.history.missing', { reason: done.reason }) : t('dashboards.history.restoreFailed', { reason: done.reason })}</p>}

      {loading ? (
        <p className="text-sm text-notice-text-waiting">{t('dashboards.history.loading')}</p>
      ) : error ? (
        <p className="text-sm text-notice-text-failed" data-testid="history-unreadable">
          {status === 404 ? t('dashboards.error.notFound') : status === 403 ? t('dashboards.error.refused', { reason: errorText(error) }) : t('dashboards.error.failed', { reason: errorText(error) })}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-700 bg-slate-800">
          <table className="w-full text-sm" data-list-bounded="" data-testid="history-table">
            <caption className="sr-only">{t('dashboards.history.caption')}</caption>
            <thead className="text-slate-400">
              <tr className="text-left">
                <th scope="col" className="px-4 py-3">{t('dashboards.history.version')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.history.saved')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.history.by')}</th>
                <th scope="col" className="px-4 py-3">{t('dashboards.history.note')}</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">{t('dashboards.edit.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {(versions ?? []).map((v) => (
                <tr key={v.version} className="border-t border-slate-700 text-slate-100" data-testid="history-row" data-version={v.version}>
                  <td className="px-4 py-3 font-medium">{v.version}</td>
                  <td className="px-4 py-3 text-slate-400" title={utcTitle(v.created_at)}>{formatTime(v.created_at)}</td>
                  <td className="px-4 py-3 text-slate-400">
                    {v.author_user_id && v.author_user_id === me.data?.id ? t('dashboards.history.you') : <span className="font-mono text-xs [overflow-wrap:anywhere]">{v.author_user_id || '-'}</span>}
                  </td>
                  <td className="px-4 py-3 text-slate-400 [overflow-wrap:anywhere]">{v.message || '-'}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <button type="button" className="btn-row" aria-pressed={viewing === v.version} onClick={() => setViewing(viewing === v.version ? null : v.version)} aria-label={t('dashboards.history.viewVersion', { version: v.version })} data-testid="history-view">
                        {t('dashboards.history.view')}
                      </button>
                      {v.version === current
                        ? <span className="text-xs text-slate-400" data-testid="history-current">{t('dashboards.history.current')}</span>
                        : mayWrite && (
                          <button type="button" className="btn-row" onClick={() => { setDone(null); setRestoring(v.version) }} aria-label={t('dashboards.history.restoreVersion', { version: v.version })} data-testid="history-restore">
                            {t('dashboards.history.restore')}
                          </button>
                        )}
                    </div>
                  </td>
                </tr>
              ))}
              {(versions ?? []).length === 0 && <tr><td colSpan={5} className="px-4 py-4 text-center text-slate-400">{t('common.none', 'None')}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {viewing !== null && d && <VersionPanel key={viewing} id={id} version={viewing} current={d} onClose={() => setViewing(null)} />}

      {backing && template && d && <BackDialog id={id} template={template} current={d} onDone={(o) => void backed(o)} onClose={() => setBacking(false)} />}

      {restoring !== null && <RestoreDialog id={id} version={restoring} next={current + 1} keeps={!!envelope && envelope.owner_user_id !== me.data?.id} onDone={(o) => void restored(o)} onClose={() => setRestoring(null)} />}
    </div>
  )
}

function VersionPanel({ id, version, current, onClose }: { id: string; version: number; current: Dashboard; onClose: () => void }) {
  const one = useQuery({ queryKey: ['dashboards', 'version', id, version], queryFn: () => dashboardsApi.version(id, version), retry: false, staleTime: Infinity })
  const failedStatus = (one.error as { response?: { status?: number } } | null)?.response?.status
  useAIContext(one.isError ? versionUnreadableLayer(id, version, unreadableState(failedStatus), errorText(one.error)) : null, [one.isError, one.error, failedStatus, id, version])
  return <VersionView version={version} current={current} answer={one.data} error={one.error} loading={one.isPending} onClose={onClose} />
}

export interface VersionViewProps {
  version: number
  // the dashboard as it is now, which the version is held against
  current: Dashboard
  answer?: VersionDocument
  error?: unknown
  loading: boolean
  onClose: () => void
}

/** A kept version, read only: what differs from the current version, then its JSON. */
export function VersionView({ version, current, answer, error, loading, onClose }: VersionViewProps) {
  const { t } = useTranslation()
  const headingId = useId()
  const diff = useMemo(() => (answer ? versionDiff(answer.dashboard, current) : null), [answer, current])
  const status = (error as { response?: { status?: number } } | null | undefined)?.response?.status
  const json = t('dashboards.history.json', { version })
  const cell = 'px-3 py-2 align-top font-mono [overflow-wrap:anywhere]'
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-xl border border-slate-700 bg-slate-800 p-4" data-testid="history-version" data-version={version}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold text-ink">{t('dashboards.history.shown', { version })}</h2>
        <button type="button" className="btn-row" onClick={onClose} data-testid="history-version-close">{t('dashboards.history.close')}</button>
      </div>
      {loading ? (
        <p role="status" className="text-sm text-notice-text-waiting">{t('dashboards.history.versionLoading', { version })}</p>
      ) : error || !answer || !diff ? (
        <p role="alert" className="text-sm text-notice-text-failed" data-testid={status === 403 ? 'history-version-refused' : 'history-version-failed'}>
          {status === 404 ? t('dashboards.history.versionMissing') : t(status === 403 ? 'dashboards.history.versionRefused' : 'dashboards.history.versionFailed', { reason: errorText(error) })}
        </p>
      ) : (
        <>
          <h3 className="text-sm font-medium text-slate-100">{t('dashboards.history.diff', { current: current.metadata.version ?? 0 })}</h3>
          {diff.total === 0 ? (
            <p className="text-sm text-slate-400" data-testid="history-diff-same">{t('dashboards.history.same')}</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-700">
              <table className="w-full text-xs" data-list-bounded="" data-testid="history-diff">
                <caption className="sr-only">{t('dashboards.history.diffCaption', { version })}</caption>
                <thead className="text-slate-400">
                  <tr className="text-left">
                    <th scope="col" className="px-3 py-2">{t('dashboards.history.change')}</th>
                    <th scope="col" className="px-3 py-2">{t('dashboards.history.path')}</th>
                    <th scope="col" className="px-3 py-2">{t('dashboards.history.inVersion', { version })}</th>
                    <th scope="col" className="px-3 py-2">{t('dashboards.history.inCurrent')}</th>
                  </tr>
                </thead>
                <tbody>
                  {diff.rows.map((r) => (
                    <tr key={r.path} className="border-t border-slate-700 text-slate-100" data-testid="history-diff-row" data-kind={r.kind}>
                      <td className="whitespace-nowrap px-3 py-2 align-top">
                        {r.kind === 'added' ? t('dashboards.history.added') : r.kind === 'removed' ? t('dashboards.history.removed') : t('dashboards.history.changed')}
                      </td>
                      <td className={cell}>{r.path}</td>
                      <td className={cell}>{r.version ?? '-'}</td>
                      <td className={cell}>{r.current ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {diff.total > diff.rows.length && <p className="text-xs text-slate-400" data-testid="history-diff-more">{t('dashboards.history.diffMore', { count: diff.total - diff.rows.length })}</p>}
          <h3 className="text-sm font-medium text-slate-100">{json}</h3>
          <pre tabIndex={0} aria-label={json} className="max-h-96 overflow-auto rounded-lg border border-hairline bg-slate-900 p-3 font-mono text-xs text-slate-100" data-testid="history-version-json">
            {JSON.stringify(answer.dashboard, null, 2)}
          </pre>
        </>
      )}
    </section>
  )
}

// What the restore's window says. keeps: the person is not the dashboard's owner, so a version of its own cluster comes
// back with the name, folder and visibility the dashboard has now (the service keeps the fields only its owner changes).
export function RestoreNote({ id, version, next, keeps }: { id: string; version: number; next: number; keeps: boolean }) {
  const { t } = useTranslation()
  return (
    <p id={id} className="mb-3 text-sm text-slate-400" data-testid="history-restore-note">
      {t('dashboards.history.restoreMessage', { version, next })}
      {keeps && ` ${t('dashboards.history.restoreKeeps')}`}
    </p>
  )
}

function RestoreDialog({ id, version, next, keeps, onDone, onClose }: { id: string; version: number; next: number; keeps: boolean; onDone: (o: RestoreOutcome) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const messageId = useId()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    const outcome = await restoreVersion(dashboardsApi, id, version, message)
    setBusy(false)
    onDone(outcome)
  }
  return (
    <ModalFrame
      size="sm"
      title={t('dashboards.history.restoreTitle', { version })}
      onClose={onClose}
      busy={busy}
      describedBy={messageId}
      testId="history-restore-dialog"
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose} disabled={busy} data-initial-focus="">{t('common.cancel', { defaultValue: 'Cancel' })}</button>
          <button type="button" className={modalButton.primary} onClick={() => void run()} disabled={busy} data-testid="history-restore-confirm">{busy ? t('dashboards.history.restoring') : t('dashboards.history.restore')}</button>
        </>
      )}
    >
      <RestoreNote id={messageId} version={version} next={next} keeps={keeps} />
      <label className="flex flex-col gap-1 text-xs font-medium text-slate-400">
        {t('dashboards.edit.message')}
        <input
          type="text"
          value={message}
          maxLength={MAX_MESSAGE}
          onChange={(e) => setMessage(e.target.value)}
          placeholder={t('dashboards.history.defaultNote', { version })}
          className="h-8 w-full rounded-lg border border-control bg-slate-700 px-2.5 text-xs text-ink placeholder-slate-400 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-500"
          data-testid="history-restore-message"
        />
      </label>
    </ModalFrame>
  )
}

// "Back to the template": the dashboard's panels, layout, variables and time are replaced by the template's and saved once,
// as the newest version, as any edit is (the name, title, folder, cluster and tags stay; the earlier versions stay listed).
function BackDialog({ id, template, current, onDone, onClose }: { id: string; template: Template; current: Dashboard; onDone: (o: SaveOutcome) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const messageId = useId()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const next = (current.metadata.version ?? 0) + 1
  const run = async () => {
    setBusy(true)
    const outcome = await saveDashboard(dashboardsApi, { id, dashboard: backToTemplate(current, template), message: message.trim() || t('dashboards.templates.backNote', { template: template.title }) })
    setBusy(false)
    onDone(outcome)
  }
  return (
    <ModalFrame
      size="sm"
      title={t('dashboards.templates.backTitle', { title: current.metadata.title })}
      onClose={onClose}
      busy={busy}
      describedBy={messageId}
      testId="history-back-dialog"
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose} disabled={busy} data-initial-focus="">{t('common.cancel', { defaultValue: 'Cancel' })}</button>
          <button type="button" className={modalButton.primary} onClick={() => void run()} disabled={busy} data-testid="history-back-confirm">{busy ? t('dashboards.history.restoring') : t('dashboards.templates.back')}</button>
        </>
      )}
    >
      <p id={messageId} className="mb-3 text-sm text-slate-400" data-testid="history-back-note">{t('dashboards.templates.backMessage', { template: template.title, next })}</p>
      <label className="flex flex-col gap-1 text-xs font-medium text-slate-400">
        {t('dashboards.edit.message')}
        <input
          type="text"
          value={message}
          maxLength={MAX_MESSAGE}
          onChange={(e) => setMessage(e.target.value)}
          placeholder={t('dashboards.templates.backNote', { template: template.title })}
          className="h-8 w-full rounded-lg border border-control bg-slate-700 px-2.5 text-xs text-ink placeholder-slate-400 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-500"
          data-testid="history-back-message"
        />
      </label>
    </ModalFrame>
  )
}
