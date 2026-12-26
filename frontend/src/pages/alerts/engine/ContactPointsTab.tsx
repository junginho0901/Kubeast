import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { clusterLabel, useKnownClusters } from '@/hooks/useKnownClusters'
import { alertNotifyApi, type ContactPoint } from '@/services/api/alertEngine'
import { useConfirm } from '@/services/confirm'
import { failureText } from '@/utils/failureText'
import ContactPointWindow from './ContactPointWindow'

const COLUMNS = 6

// Where the engine sends (admin.alerting.manage). A row holds the name of a Secret, never what is in it. A test is
// sent by the engine within its next turn; Refresh shows what it got.
export default function ContactPointsTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const clusters = useKnownClusters()
  const [editing, setEditing] = useState<ContactPoint | 'new' | null>(null)
  const { data, isLoading, error } = useQuery({ queryKey: ['alert-engine', 'contacts'], queryFn: alertNotifyApi.contactPoints, retry: false })
  const reread = () => queryClient.invalidateQueries({ queryKey: ['alert-engine'] })
  const test = useMutation({ mutationFn: (c: ContactPoint) => alertNotifyApi.testContactPoint(c.id), onSettled: reread })
  const remove = useMutation({ mutationFn: (c: ContactPoint) => alertNotifyApi.deleteContactPoint(c.id, c.version), onSettled: reread })
  const items = data?.items ?? []

  return (
    <>
      <p className="shrink-0 text-xs text-fg-neutral-muted">{t('alertEngine.contacts.about')}</p>
      {data && data.secret_names.length === 0 && <Callout tone="warning" className="shrink-0">{t('alertEngine.contacts.noSecrets')}</Callout>}
      {data && !items.some((c) => c.watchdog) && <p className="shrink-0 text-xs text-fg-warning-contrast">{t('alertEngine.contacts.noWatchdog')}</p>}
      <ActionButton variant="brandSolid" size="small" className="shrink-0 self-end" disabled={!data?.secret_names.length} onClick={() => setEditing('new')} data-testid="engine-contact-new">{t('alertEngine.contacts.new')}</ActionButton>
      <ActionFailure error={test.error} action="change" />
      <ActionFailure error={remove.error} action="delete" testId="engine-contact-delete-failed" />
      {test.isSuccess && <p role="status" className="shrink-0 text-xs text-fg-neutral-muted">{t('alertEngine.contacts.testAsked')}</p>}
      <Card fill data-testid="engine-contacts">
        <div className="overflow-x-auto flex-1 min-h-0">
          <Table minWidth={820}>
            <TableHead>
              <tr>
                <Th>{t('alertEngine.col.name')}</Th>
                <Th width={110}>{t('alertEngine.col.kind')}</Th>
                <Th width={160}>{t('alertEngine.col.secret')}</Th>
                <Th width={180}>{t('alertEngine.col.clusters')}</Th>
                <Th width={220}>{t('alertEngine.col.lastSend')}</Th>
                <Th width={190} />
              </tr>
            </TableHead>
            <TableBody>
              {items.map((c) => (
                <tr key={c.id} className="text-fg-neutral" data-testid={`engine-contact-${c.id}`}>
                  <td className="py-3 px-4 break-all">{c.name} {c.watchdog && <Badge tone="informative">Watchdog</Badge>}</td>
                  <td className="py-3 px-4">{c.kind}</td>
                  <td className="py-3 px-4 break-all font-mono text-xs">{c.secret_name}</td>
                  <td className="py-3 px-4 text-xs break-words">{c.all_clusters ? t('alertEngine.contacts.allClusters') : c.clusters.map((id) => clusterLabel(clusters, id)).join(', ')}</td>
                  <td className="py-3 px-4 text-xs break-words">
                    {c.test_requested_at ? t('alertEngine.contacts.testWaiting') : c.last_error ? <span className="text-fg-critical">{c.last_error}</span> : t('alertEngine.contacts.noError')}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <span className="inline-flex gap-1">
                      <ActionButton size="xsmall" loading={test.isPending && test.variables?.id === c.id} disabled={test.isPending} onClick={() => test.mutate(c)} data-testid="engine-contact-test">{t('alertEngine.contacts.test')}</ActionButton>
                      <ActionButton size="xsmall" onClick={() => setEditing(c)}>{t('alertEngine.edit.open')}</ActionButton>
                      <ActionButton
                        size="xsmall"
                        disabled={remove.isPending}
                        onClick={async () => {
                          const ok = await confirm({ title: t('alertEngine.contacts.deleteTitle'), message: t('alertEngine.contacts.deleteConfirm', { name: c.name }), confirmLabel: t('alertEngine.delete'), danger: true })
                          if (ok) remove.mutate(c)
                        }}
                      >
                        {t('alertEngine.delete')}
                      </ActionButton>
                    </span>
                  </td>
                </tr>
              ))}
              {isLoading && <TableSkeletonRows columns={COLUMNS} rows={3} label={t('common.loading', { defaultValue: 'Loading…' })} />}
              {!isLoading && items.length === 0 && (
                <tr><td colSpan={COLUMNS}>
                  <ResultSection size="small" tone={error ? 'critical' : 'neutral'} title={error ? t('alertEngine.readFailed', { reason: failureText(error) }) : t('alertEngine.contacts.empty')} />
                </td></tr>
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
      {editing && <ContactPointWindow point={editing === 'new' ? undefined : editing} secretNames={data?.secret_names ?? []} onClose={() => setEditing(null)} />}
    </>
  )
}
