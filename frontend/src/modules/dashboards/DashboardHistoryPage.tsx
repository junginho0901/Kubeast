import { useId, useMemo, useState } from 'react'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Card } from '@/components/ui/Card'
import { EditorFrame } from '@/components/ui/EditorFrame'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { History, RefreshCw } from '@/components/ui/icons'

import { api } from '@/services/api'
import { Dialog } from '@/components/ui/Dialog'
import { ActionButton } from '@/components/ui/ActionButton'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { dashboardsApi } from './api'
import { changesDashboard, lockedOf, mayOnlyView } from './access'
import type { Dashboard, DashboardEnvelope, VersionDocument, VersionRow } from './model'
import { errorText } from './variableState'
import { versionDiff } from './versionDiff'
import { filesOwner } from './provisioned'
import { MAX_MESSAGE, restoreVersion, saveDashboard, type RestoreOutcome, type SaveOutcome } from './writes'
import { backToTemplate, templateIdsOf, templatesApi, type Template } from './templates'
import { historyLayer, unreadableLayer, unreadableState, versionUnreadableLayer } from './screenLayers'
import { useAIContext } from '@/hooks/useAIContext'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { Avatar } from '@/components/ui/Avatar'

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
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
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
  const mayChange = !!d && changesDashboard(me.data, envelope, d.metadata.scope.cluster)
  // one kept from files takes neither: the file is what is changed
  const provisioned = !!envelope?.provisioned
  const mayWrite = mayChange && !locked && !provisioned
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
    if (outcome.kind === 'saved') tell({ message: t('dashboards.templates.backDone', { version: outcome.envelope.dashboard.metadata.version ?? 0 }), testId: 'history-back-done' })
    if (outcome.kind === 'saved') await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
    else if (outcome.kind === 'refused' && outcome.viewOnly) await queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', id] })
  }

  const restored = async (outcome: RestoreOutcome) => {
    setDone(outcome)
    setRestoring(null)
    if (outcome.kind === 'restored') tell({ message: t('dashboards.history.restored', { from: outcome.from, version: outcome.envelope.dashboard.metadata.version ?? 0 }), testId: 'history-restored' })
    if (outcome.kind === 'restored') await queryClient.invalidateQueries({ queryKey: ['dashboards'] })
    else if (outcome.kind === 'refused' && outcome.viewOnly) await queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', id] })
  }

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-4" data-testid="dashboard-history">
      <LinkButton to={view} size="xs" className="w-fit" data-testid="history-back">
        {t('dashboards.edit.backToDashboard')}
      </LinkButton>
      <PageHead
        className="items-center"
        title={(
          <span className="flex items-center gap-3">
            <History aria-hidden className="h-7 w-7 shrink-0 text-fg-neutral-muted" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{d ? t('dashboards.history.title', { title: d.metadata.title }) : t('dashboards.history.titlePlain')}</span>
          </span>
        )}
        description={t('dashboards.history.subtitle')}
        actions={(
          <>
            {template && d && (
              <ActionButton variant="brandSolid" onClick={() => { setBackDone(null); setBacking(true) }} data-testid="history-back-to-template" aria-label={t('dashboards.templates.backTitle', { title: d.metadata.title })}>
                {t('dashboards.templates.back')}
              </ActionButton>
            )}
            <ActionButton variant="brandSolid" hcPrimary onClick={onRefresh} loading={refreshing} disabled={refreshing} prefixIcon={<RefreshCw aria-hidden className="h-4 w-4" />} data-testid="history-refresh">
              {t('dashboards.view.refresh')}
            </ActionButton>
          </>
        )}
      />

      {backDone && backDone.kind !== 'saved' && <p role="alert" className="text-sm text-fg-critical" data-testid="history-back-failed">{backDone.kind === 'refused' && backDone.viewOnly ? t('dashboards.viewOnly.ask') : t('dashboards.templates.backFailed', { reason: backDone.kind === 'invalid' ? backDone.problems.map((p) => `${p.path} ${p.message}`).join('; ') : backDone.reason })}</p>}

      {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
      {!!d && mayOnlyView(me.data, envelope, d.metadata.scope.cluster) && <p role="status" className="text-sm text-fg-warning-contrast" data-testid="history-view-only">{t('dashboards.viewOnly.ask')}</p>}
      {mayChange && locked && <p role="status" className="text-sm text-fg-warning-contrast" data-testid="history-locked">{t('dashboards.view.lockedHint', 'This dashboard is locked against changes. Anyone who may edit it can unlock it.')}</p>}
      {mayChange && envelope?.provisioned && <p role="status" className="text-sm text-fg-warning-contrast" data-testid="history-provisioned">{t('dashboards.provisioning.managedHint', { source: envelope.provisioned.source })}</p>}
      {done && done.kind !== 'restored' && <p role="alert" className="text-sm text-fg-critical" data-testid="history-restore-failed">{done.kind === 'refused' && done.viewOnly ? t('dashboards.viewOnly.ask') : done.kind === 'refused' && done.locked ? t('dashboards.view.lockedRefused', 'The dashboard is locked. Unlock it first.') : done.kind === 'missing' ? t('dashboards.history.missing', { reason: done.reason }) : t('dashboards.history.restoreFailed', { reason: done.reason })}</p>}

      {loading ? (
        <LoadingSection label={t('dashboards.history.loading')} />
      ) : error ? (
        <ResultSection
          tone="critical"
          title={status === 404 ? t('dashboards.error.notFound') : status === 403 ? t('dashboards.error.refused', { reason: errorText(error) }) : t('dashboards.error.failed', { reason: errorText(error) })}
          action={status !== 404 && status !== 403 ? <ActionButton size="small" onClick={onRefresh}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton> : undefined}
          data-testid="history-unreadable"
        />
      ) : (
        <Card padding="none" scrollX>
          <Table data-list-bounded="" data-testid="history-table">
            <caption className="sr-only">{t('dashboards.history.caption')}</caption>
            <TableHead>
              <tr>
                <Th scope="col">{t('dashboards.history.version')}</Th>
                <Th scope="col">{t('dashboards.history.saved')}</Th>
                <Th scope="col">{t('dashboards.history.by')}</Th>
                <Th scope="col">{t('dashboards.history.note')}</Th>
                <Th scope="col"><span className="sr-only">{t('dashboards.edit.actions')}</span></Th>
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {(versions ?? []).map((v) => (
                <tr key={v.version} className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="history-row" data-version={v.version}>
                  <td className="px-4 py-3 font-medium">{v.version}</td>
                  <td className="px-4 py-3 text-fg-neutral-muted" title={utcTitle(v.created_at)}>{formatTime(v.created_at)}</td>
                  <td className="px-4 py-3 text-fg-neutral-muted">
                    <span className="flex items-center gap-2">
                      {v.author_user_id && <Avatar size={20} />}
                      {v.author_user_id && v.author_user_id === me.data?.id ? t('dashboards.history.you') : filesOwner(t, v.author_user_id) ?? <span className="font-mono text-xs [overflow-wrap:anywhere]">{v.author_user_id || '-'}</span>}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-fg-neutral-muted [overflow-wrap:anywhere]">{v.message || '-'}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <ActionButton size="xsmall" pressed={viewing === v.version} onClick={() => setViewing(viewing === v.version ? null : v.version)} aria-label={t('dashboards.history.viewVersion', { version: v.version })} data-testid="history-view">
                        {t('dashboards.history.view')}
                      </ActionButton>
                      {v.version === current
                        ? <span className="text-xs text-fg-neutral-muted" data-testid="history-current">{t('dashboards.history.current')}</span>
                        : mayWrite && (
                          <ActionButton size="xsmall" onClick={() => { setDone(null); setRestoring(v.version) }} aria-label={t('dashboards.history.restoreVersion', { version: v.version })} data-testid="history-restore">
                            {t('dashboards.history.restore')}
                          </ActionButton>
                        )}
                    </div>
                  </td>
                </tr>
              ))}
              {(versions ?? []).length === 0 && <TableEmptyRow colSpan={5} resource="versions">{t('common.none', 'None')}</TableEmptyRow>}
            </TableBody>
          </Table>
        </Card>
      )}

      {viewing !== null && d && <VersionPanel key={viewing} id={id} version={viewing} current={d} onClose={() => setViewing(null)} />}

      {backing && template && d && <BackDialog id={id} template={template} current={d} onDone={(o) => void backed(o)} onClose={() => setBacking(false)} />}

      {restoring !== null && <RestoreDialog id={id} version={restoring} next={current + 1} keeps={!!envelope && envelope.owner_user_id !== me.data?.id} keepsFolder={typeof envelope?.can_manage === 'boolean'} onDone={(o) => void restored(o)} onClose={() => setRestoring(null)} />}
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
  const cell = 'px-2 py-2 align-top font-mono [overflow-wrap:anywhere]'
  return (
    <Card as="section" aria-labelledby={headingId} className="flex flex-col gap-3" data-testid="history-version" data-version={version}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-section-title text-fg-neutral">{t('dashboards.history.shown', { version })}</h2>
        <ActionButton size="xsmall" onClick={onClose} data-testid="history-version-close">{t('dashboards.history.close')}</ActionButton>
      </div>
      {loading ? (
        <LoadingSection size={24} label={t('dashboards.history.versionLoading', { version })} />
      ) : error || !answer || !diff ? (
        <p role="alert" className="text-sm text-fg-critical" data-testid={status === 403 ? 'history-version-refused' : 'history-version-failed'}>
          {status === 404 ? t('dashboards.history.versionMissing') : t(status === 403 ? 'dashboards.history.versionRefused' : 'dashboards.history.versionFailed', { reason: errorText(error) })}
        </p>
      ) : (
        <>
          <h3 className="text-subsection-title text-fg-neutral">{t('dashboards.history.diff', { current: current.metadata.version ?? 0 })}</h3>
          {diff.total === 0 ? (
            <p className="text-sm text-fg-neutral-muted" data-testid="history-diff-same">{t('dashboards.history.same')}</p>
          ) : (
            <EditorFrame className="overflow-x-auto">
              <Table size="dense" data-list-bounded="" data-testid="history-diff">
                <caption className="sr-only">{t('dashboards.history.diffCaption', { version })}</caption>
                <TableHead>
                  <tr>
                    <Th scope="col">{t('dashboards.history.change')}</Th>
                    <Th scope="col">{t('dashboards.history.path')}</Th>
                    <Th scope="col">{t('dashboards.history.inVersion', { version })}</Th>
                    <Th scope="col">{t('dashboards.history.inCurrent')}</Th>
                  </tr>
                </TableHead>
                <TableBody divided={false}>
                  {diff.rows.map((r) => (
                    <tr key={r.path} className="border-t border-stroke-neutral-subtle text-fg-neutral" data-testid="history-diff-row" data-kind={r.kind}>
                      <td className="whitespace-nowrap px-2 py-2 align-top">
                        {r.kind === 'added' ? t('dashboards.history.added') : r.kind === 'removed' ? t('dashboards.history.removed') : t('dashboards.history.changed')}
                      </td>
                      <td className={cell}>{r.path}</td>
                      <td className={cell}>{r.version ?? '-'}</td>
                      <td className={cell}>{r.current ?? '-'}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
            </EditorFrame>
          )}
          {diff.total > diff.rows.length && <p className="text-xs text-fg-neutral-muted" data-testid="history-diff-more">{t('dashboards.history.diffMore', { count: diff.total - diff.rows.length })}</p>}
          <h3 className="text-subsection-title text-fg-neutral">{json}</h3>
          <EditorFrame>
            <pre tabIndex={0} aria-label={json} className="max-h-96 overflow-auto bg-bg-layer-basement p-3 font-mono text-xs text-fg-neutral" data-testid="history-version-json">
              {JSON.stringify(answer.dashboard, null, 2)}
            </pre>
          </EditorFrame>
        </>
      )}
    </Card>
  )
}

// What the restore's window says. keeps: the person is not the dashboard's owner, so a version of its own cluster comes
// back with the name, folder and visibility the dashboard has now (the service keeps the fields only its owner changes).
export function RestoreNote({ id, version, next, keeps, keepsFolder }: { id: string; version: number; next: number; keeps: boolean; keepsFolder?: boolean }) {
  const { t } = useTranslation()
  return (
    <p id={id} className="mb-3 text-sm text-fg-neutral-muted" data-testid="history-restore-note">
      {t('dashboards.history.restoreMessage', { version, next })}
      {keeps ? ` ${t('dashboards.history.restoreKeeps')}` : keepsFolder ? ` ${t('dashboards.history.restoreKeepsFolder')}` : ''}
    </p>
  )
}

function RestoreDialog({ id, version, next, keeps, keepsFolder, onDone, onClose }: { id: string; version: number; next: number; keeps: boolean; keepsFolder?: boolean; onDone: (o: RestoreOutcome) => void; onClose: () => void }) {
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
    <Dialog
      size="sm"
      title={t('dashboards.history.restoreTitle', { version })}
      onClose={onClose}
      busy={busy}
      describedBy={messageId}
      testId="history-restore-dialog"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy} data-initial-focus="">{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          <ActionButton variant="brandSolid" size="small" onClick={() => void run()} disabled={busy} loading={busy} data-testid="history-restore-confirm">{t('dashboards.history.restore')}</ActionButton>
        </>
      )}
    >
      <RestoreNote id={messageId} version={version} next={next} keeps={keeps} keepsFolder={keepsFolder} />
      <Field label={t('dashboards.edit.message')}>
        {(ids) => <TextField {...ids} value={message} maxLength={MAX_MESSAGE} onChange={(e) => setMessage(e.target.value)} placeholder={t('dashboards.history.defaultNote', { version })} className="w-full" data-testid="history-restore-message" />}
      </Field>
    </Dialog>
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
    <Dialog
      size="sm"
      title={t('dashboards.templates.backTitle', { title: current.metadata.title })}
      onClose={onClose}
      busy={busy}
      describedBy={messageId}
      testId="history-back-dialog"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={busy} data-initial-focus="">{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          <ActionButton variant="brandSolid" size="small" onClick={() => void run()} disabled={busy} loading={busy} data-testid="history-back-confirm">{t('dashboards.templates.back')}</ActionButton>
        </>
      )}
    >
      <p id={messageId} className="mb-3 text-sm text-fg-neutral-muted" data-testid="history-back-note">{t('dashboards.templates.backMessage', { template: template.title, next })}</p>
      <Field label={t('dashboards.edit.message')}>
        {(ids) => <TextField {...ids} value={message} maxLength={MAX_MESSAGE} onChange={(e) => setMessage(e.target.value)} placeholder={t('dashboards.templates.backNote', { template: template.title })} className="w-full" data-testid="history-back-message" />}
      </Field>
    </Dialog>
  )
}
