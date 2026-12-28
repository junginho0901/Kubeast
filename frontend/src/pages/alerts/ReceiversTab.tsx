import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { alertingReceiverApi, type AlertingListedReceiver, type AlertingReceiverRow } from '@/services/api/alerting'
import { useConfirm } from '@/services/confirm'
import { refusal } from '@/utils/alertingAnswer'
import { failureText } from '@/utils/failureText'
import { lastTabPerson, samePerson } from '@/services/personStorage'
import { failureFields } from '@/utils/aiContext/readFailure'
import ReceiverEditDialog from './ReceiverEditDialog'
import { readLeft, sameLeft, withLeft, writeLeft, type LeftSecret } from './receiverLeft'
import { refusedText, warningText, whyText } from './receiverWords'
import { whyRow } from './receiverForm'

const TOLD = 50

// The Receivers & routes tab (alerting.mode b): the cluster's AlertmanagerConfig objects, which say what is to be written;
// the Routing tab shows what the store runs. It reads once when the tab is opened, again on Refresh and after a write; it
// has no timer. No value of a receiver is in an answer, so none is on screen.
export default function ReceiversTab() {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const { currentCluster: cluster } = useCluster()
  const { has } = usePermission()
  const canWrite = has('resource.alertreceiver.write')
  // the window: null is shut, a null row a new object
  const [open, setOpen] = useState<{ row: AlertingReceiverRow | null } | null>(null)
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
  const [status, setStatus] = useState('')
  // a delete that left the Secret, or got no answer: the object may be gone from the list, so it is sent again from here
  // made: a new object's save got no answer, and the button shows only where a list read since lacks the object
  const [left, setLeft] = useState(readLeft)
  // the one whose delete is on its way
  const [sending, setSending] = useState<LeftSecret | null>(null)
  const read = useQuery({
    queryKey: ['alert-receivers', cluster],
    queryFn: ({ signal }) => alertingReceiverApi.list(cluster, signal),
    enabled: !!cluster,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // a kept list read before a create without an answer cannot say whether it arrived
    refetchOnMount: (q) => (readLeft().some((x) => x.cluster === cluster && !!x.made && x.made > q.state.dataUpdatedAt) ? 'always' : true),
  })
  const list = read.data
  const warnings = list?.warnings ?? []
  const holds = (object: LeftSecret) => !!list?.receivers.some((r) => r.namespace === object.namespace && r.name === object.name)
  const since = (object: LeftSecret) => !!object.made && !read.isFetching && read.dataUpdatedAt >= object.made
  const here = left.filter((x) => x.cluster === cluster)
  const again = here.filter((x) => !x.made || (since(x) && !holds(x)))
  // written to the store first: an answer that comes after the tab was left is kept too, unless the tab is another
  // person's by then
  const who = lastTabPerson()
  const change = (next: (was: LeftSecret[]) => LeftSecret[]) => {
    if (lastTabPerson() !== who) return
    writeLeft(next(readLeft()))
    setLeft(next)
  }
  const keep = (object: Omit<LeftSecret, 'cluster'>) => change((was) => withLeft(was, { ...object, cluster }))
  const drop = (namespace: string, name: string) => change((was) => was.filter((x) => !sameLeft(x, { cluster, namespace, name })))
  // over: a new object a later list holds has arrived; a name the list holds in another version is another object
  const replaced = (x: LeftSecret) => !read.isFetching && !!list?.receivers.some((r) => r.namespace === x.namespace && r.name === x.name && !!r.resourceVersion && r.resourceVersion !== x.resourceVersion)
  const over = here.find((x) => (x.made ? since(x) && holds(x) : replaced(x)))
  useEffect(() => { if (over) drop(over.namespace, over.name) })
  const written = list?.amTarget === 'alertmanagerconfig'
  // no new object where the cluster says it has no such kind; a list that could not be read says nothing of that, and the save answers
  const mayMake = list ? written && !warnings.includes('no_alertmanagerconfig_crd') : read.isError
  // names, kinds and whether it may be edited: no address, mail server, user name or typed value goes to the chat
  useAIContext(list ? {
    source: 'ReceiversTab', part: true,
    summary: `AlertmanagerConfig objects (receivers as they are to be written): ${list.receivers.length}${list.truncated ? ' (the list is cut)' : ''}${read.error ? ` — refresh failed: ${failureText(read.error)}` : ''}`,
    data: {
      cluster,
      objects: list.receivers.slice(0, TOLD).map((r) => ({
        name: `${r.namespace}/${r.name}`, source: r.source, editable: r.editable, ...(r.editable ? {} : { why: whyRow(r), unsupported: r.unsupported }),
        receivers: r.receivers.map((x) => ({ name: x.name, kinds: x.kinds })),
      })),
      warnings,
      ...(read.error ? failureFields('refresh', read.error) : {}),
    },
  } : read.error ? {
    source: 'ReceiversTab', part: true,
    summary: `AlertmanagerConfig objects: the list could not be read (${failureText(read.error)})`,
    data: { cluster, ...failureFields('', read.error) },
  } : null, [list, read.error, cluster])

  const remove = async (row: AlertingReceiverRow) => {
    const id = `${row.namespace}/${row.name}`
    const same = samePerson()
    const ok = await confirm({ title: t('alertReceivers.deleteTitle'), message: t('alertReceivers.deleteMessage', { name: id }), confirmLabel: t('alertReceivers.delete'), danger: true })
    if (!ok) return
    setStatus('')
    // read once more first, as a save does; an object that is gone goes on, for the Secret it may have left
    let gone: boolean
    try {
      const now = await alertingReceiverApi.list(cluster)
      const got = now.receivers.find((r) => r.namespace === row.namespace && r.name === row.name)
      gone = !got
      if (got && (!got.editable || got.resourceVersion !== row.resourceVersion)) {
        setStatus(!got.editable ? t('alertReceivers.deleteBlocked', { why: whyText(t, got) }) : t('alertReceivers.deleteConflict'))
        await read.refetch()
        return
      }
    } catch (e) {
      setStatus(t('alertReceivers.deleteUnchecked', { reason: failureText(e) }))
      await read.refetch()
      return
    }
    // the delete would go with the session of whoever is signed in now
    if (!same()) return setStatus(t('alertReceivers.personChanged'))
    await send({ namespace: row.namespace, name: row.name, resourceVersion: row.resourceVersion! }, gone)
  }
  // from the button: where the list does not say the object is gone, the delete takes the object too, so it is asked first
  const sendAgain = async (x: LeftSecret) => {
    const { namespace, name, resourceVersion, made } = x
    const gone = !!list && !list.truncated && !read.isError && !holds(x)
    const same = samePerson()
    if (!made && !gone && !(await confirm({ title: t('alertReceivers.deleteTitle'), message: t('alertReceivers.deleteMessage', { name: `${namespace}/${name}` }), confirmLabel: t('alertReceivers.delete'), danger: true }))) return
    if (!same()) return setStatus(t('alertReceivers.personChanged'))
    await send({ namespace, name, resourceVersion, made }, true)
  }
  // again: the object is gone and the delete is for its Secret, so only "there is none" ends it
  const send = async (object: Omit<LeftSecret, 'cluster'>, again: boolean) => {
    // another object's delete leaves its button where it is
    const settled = () => drop(object.namespace, object.name)
    setStatus('')
    setSending({ ...object, cluster })
    try {
      const answer = await alertingReceiverApi.remove(object.namespace, object.name, object.resourceVersion, cluster)
      tell({ message: t('alertReceivers.deleted'), testId: 'receivers-deleted' })
      setStatus((answer.warnings ?? []).map((w) => warningText(t, w)).join(' '))
      if (answer.warnings?.includes('secret_left')) keep(object)
      else settled()
    } catch (e) {
      const said = refusal(e)
      setStatus(said.kind === 'unknown' ? t('alertReceivers.deleteUnknown')
        : said.reason === 'conflict' ? t('alertReceivers.deleteConflict')
          : said.reason === 'not_found' ? t('alertReceivers.deleteGone') : refusedText(t, said))
      if (said.kind === 'unknown' || (again && said.reason !== 'not_found' && said.reason !== 'conflict')) keep(object)
      else settled()
    } finally {
      setSending(null)
    }
    await read.refetch()
  }

  const destination = (r: AlertingListedReceiver): string => [
    r.type === 'email' ? [r.to, r.from && `${t('alertReceivers.field.from')} ${r.from}`, r.smarthost].filter(Boolean).join(', ') : r.channel,
    r.secrets?.length ? t('alertReceivers.storedShort') : '',
  ].filter(Boolean).join(' · ')

  return (
    <Card className="flex-1 min-h-0 overflow-y-auto" data-testid="alert-receivers">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-fg-neutral-muted" data-testid="alert-receivers-about">{t('alertReceivers.about')}</p>
          <div className="ml-auto flex flex-wrap gap-2">
            {canWrite && mayMake && <ActionButton size="small" variant="brandSolid" onClick={() => setOpen({ row: null })} data-testid="alert-receivers-new">{t('alertReceivers.new')}</ActionButton>}
            <ActionButton size="small" loading={read.isFetching} onClick={() => void read.refetch()} disabled={read.isFetching} data-testid="alert-receivers-refresh" prefixIcon={<RefreshCw size={14} aria-hidden />}>
              {t('alertReceivers.refresh')}
            </ActionButton>
          </div>
        </div>
        {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
        {!canWrite && <p className="text-xs text-fg-neutral-muted" data-testid="alert-receivers-nowrite">{t('alertReceivers.noWrite')}</p>}
        {status && <p role="status" className="text-sm text-fg-warning-contrast" data-testid="alert-receivers-status">{status}</p>}
        {canWrite && again.map((x) => {
          const name = `${x.namespace}/${x.name}`
          return (
            <div key={name} className="flex flex-col gap-1">
              <p className="text-xs text-fg-warning-contrast" data-testid={x.made ? 'alert-receivers-made' : 'alert-receivers-left'}>{t(!x.made ? 'alertReceivers.deleteUndone' : list?.truncated ? 'alertReceivers.madeCut' : 'alertReceivers.madeLeft', { name })}</p>
              <ActionButton size="small" className="self-start" loading={!!sending && sameLeft(x, sending)} disabled={!!sending} onClick={() => void sendAgain(x)} data-testid="alert-receivers-again">{t('alertReceivers.deleteAgain', { name })}</ActionButton>
            </div>
          )
        })}
        {read.isPending && <LoadingSection size={24} label={t('alertReceivers.reading')} testId="alert-receivers-reading" />}
        {read.isError && <ResultSection size="small" tone="critical" title={t('alertReceivers.failed', { reason: failureText(read.error) })} data-testid="alert-receivers-failed" />}
        {read.isError && refusal(read.error).detail.includes('may not list AlertmanagerConfigs') && <p className="text-xs text-fg-neutral-muted" data-testid="alert-receivers-role">{t('alertReceivers.role')}</p>}
        {list && (
          <>
            {!written && <p className="text-xs text-fg-warning-contrast" data-testid="alert-receivers-target">{t('alertReceivers.otherTarget', { target: list.amTarget })}</p>}
            {warnings.map((w) => <p key={w} className="text-xs text-fg-warning-contrast" data-testid={`alert-receivers-warning-${w}`}>{warningText(t, w)}</p>)}
            {list.truncated && <p className="text-xs text-fg-neutral-muted" data-testid="alert-receivers-truncated">{t('alertReceivers.truncated')}</p>}
            {list.receivers.length === 0 ? (
              !warnings.includes('no_alertmanagerconfig_crd') && <ResultSection size="small" title={t('alertReceivers.empty')} data-testid="alert-receivers-empty" />
            ) : (
              <div className="overflow-x-auto">
                <Table className="text-left" data-testid="alert-receivers-table">
                  <TableHead className="text-xs">
                    <tr>
                      {[t('alertReceivers.col.object'), t('alertReceivers.col.source'), t('alertReceivers.col.scope'), t('alertReceivers.col.receivers'), t('alertReceivers.col.route'), t('alertReceivers.col.actions')].map((head) => <th key={head} className="px-3 py-2">{head}</th>)}
                    </tr>
                  </TableHead>
                  <TableBody divided={false}>
                    {list.receivers.map((row) => {
                      const name = `${row.namespace}/${row.name}`
                      return (
                        <tr key={name} className="border-t border-stroke-neutral-faint align-top" data-testid="alert-receivers-row">
                          <td className="px-3 py-2 break-all text-fg-neutral">{name}</td>
                          <td className="px-3 py-2"><Badge tone="neutral">{t(`alertReceivers.from.${row.source}`)}</Badge></td>
                          <td className="px-3 py-2 text-fg-neutral">{t(`alertReceivers.scope.${row.scope}`)}</td>
                          <td className="px-3 py-2 text-fg-neutral">
                            {row.receivers.map((r, i) => (
                              <div key={i} className="break-all">
                                {r.name} <span className="text-fg-neutral-muted">({r.kinds.join(', ')})</span>
                                {destination(r) && <div className="text-xs text-fg-neutral-muted">{destination(r)}</div>}
                              </div>
                            ))}
                          </td>
                          <td className="px-3 py-2 text-fg-neutral">
                            {row.route?.receiver || '-'}
                            {(row.route?.matchers ?? []).map((m, i) => <code key={i} className="block break-all text-xs text-fg-neutral-muted">{`${m.name}${m.matchType || '='}"${m.value}"`}</code>)}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-col items-start gap-1">
                              {canWrite && row.editable && <ActionButton size="xsmall" aria-label={t('alertReceivers.editNamed', { name })} onClick={() => setOpen({ row })} data-testid="alert-receivers-edit">{t('alertReceivers.edit')}</ActionButton>}
                              {canWrite && row.editable && <ActionButton size="xsmall" aria-label={t('alertReceivers.deleteNamed', { name })} onClick={() => void remove(row)} data-testid="alert-receivers-delete">{t('alertReceivers.delete')}</ActionButton>}
                              {!row.editable && <span className="max-w-56 text-xs text-fg-neutral-muted" data-testid="alert-receivers-why">{whyText(t, row)}</span>}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </>
        )}
      </div>
      {open && (
        <ReceiverEditDialog
          cluster={cluster}
          row={open.row}
          defaults={list?.defaults ?? { namespace: '', labels: {} }}
          strategy={list?.strategy ?? 'unknown'}
          // no object to read a version of: a delete of an object that is gone takes any, one that arrived late refuses it
          onUnansweredCreate={(made) => keep({ ...made, resourceVersion: '0', made: Date.now() })}
          onClose={(unanswered) => {
            setOpen(null)
            if (unanswered) void read.refetch()
          }}
          onSaved={(saved, removed) => {
            setOpen(null)
            drop(saved.namespace, saved.name)
            tell({ message: t('alertReceivers.saved'), testId: 'receivers-saved' })
            const kept = removed.length ? t('alertReceivers.removedKept', { keys: removed.join(', ') }) : ''
            setStatus([kept, ...(saved.warnings ?? []).map((w) => warningText(t, w))].filter(Boolean).join(' '))
            void read.refetch()
          }}
        />
      )}
    </Card>
  )
}
