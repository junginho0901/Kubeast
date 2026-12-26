import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import { formatTime, utcTitle } from '@/utils/time'
import './strings'
import { provisioningApi } from './provisioned'
import { errorText } from './variableState'

const COUNTS = ['files', 'created', 'updated', 'unchanged', 'restored', 'missing', 'ignored', 'failed'] as const
const KEY = ['dashboards', 'provisioning']

// What the last scan of the mounted dashboard files found, as the pod that answers holds it. Read once when the tab
// opens and after "Read the files again"; nothing here asks on a timer.
export default function ProvisioningTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const status = useQuery({ queryKey: KEY, queryFn: ({ signal }) => provisioningApi.status(signal), retry: false, staleTime: 60_000, refetchOnWindowFocus: false })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  const reload = async () => {
    setBusy(true)
    setNote(null)
    try {
      const { answer, done } = await provisioningApi.reload()
      queryClient.setQueryData(KEY, answer)
      if (!done) setNote({ ok: true, text: t('dashboards.provisioning.stillReading') })
    } catch (err) {
      setNote({ ok: false, text: t('dashboards.library.failed', { reason: errorText(err) }) })
    } finally {
      setBusy(false)
    }
  }

  const sources = status.data?.sources ?? []
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto" data-testid="provisioning-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-fg-neutral-muted">{status.data ? t('dashboards.provisioning.pod', { pod: status.data.pod, watch: status.data.watch, minutes: status.data.reconcile_minutes }) : ''}</p>
        <ActionButton size="small" onClick={() => void reload()} loading={busy} disabled={busy || !status.data} data-testid="provisioning-reload">{t('dashboards.provisioning.readAgain')}</ActionButton>
      </div>
      {note && <p role={note.ok ? 'status' : 'alert'} className={`text-xs ${note.ok ? 'text-fg-neutral-muted' : 'text-fg-critical'}`} data-testid="provisioning-note">{note.text}</p>}
      {status.isLoading && <LoadingSection size={24} label={t('dashboards.provisioning.loading')} />}
      {status.isError && <ResultSection size="small" tone="critical" title={t('dashboards.provisioning.loadFailed', { reason: errorText(status.error) })} data-testid="provisioning-failed" />}
      {status.data && (
        <Card padding="none" scrollX>
          <Table data-list-bounded="the sources the installation's settings name" data-testid="provisioning-table">
            <TableHead>
              <tr className="text-left">
                <Th scope="col">{t('dashboards.provisioning.source')}</Th>
                <Th scope="col">{t('dashboards.list.colVisibility')}</Th>
                <Th scope="col">{t('dashboards.provisioning.lastRead')}</Th>
                {COUNTS.map((c) => <Th scope="col" key={c}>{t(`dashboards.provisioning.count.${c}`)}</Th>)}
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {sources.map((s) => (
                <tr key={s.name} className="border-t border-stroke-neutral-subtle align-top text-fg-neutral" data-testid="provisioning-row">
                  <td className="px-4 py-3 font-medium [overflow-wrap:anywhere]">
                    {s.name}
                    {!s.complete && s.last_scan_at && <p className="mt-1 text-xs font-normal text-fg-warning-contrast" data-testid="provisioning-incomplete">{t('dashboards.provisioning.incomplete')}</p>}
                    {(s.failures ?? []).length > 0 && (
                      <ul className="mt-1 text-xs font-normal text-fg-critical" data-testid="provisioning-failures">
                        {(s.failures ?? []).map((f) => <li key={f.file}><code className="text-fg-neutral">{f.file}</code> {f.reason}</li>)}
                      </ul>
                    )}
                  </td>
                  <td className="px-4 py-3 text-fg-neutral-muted">{s.visibility}</td>
                  <td className="px-4 py-3 text-fg-neutral-muted" title={s.last_scan_at ? utcTitle(s.last_scan_at) : undefined}>{s.last_scan_at ? formatTime(s.last_scan_at) : '-'}</td>
                  {COUNTS.map((c) => <td key={c} className="px-4 py-3 text-fg-neutral-muted">{s[c]}</td>)}
                </tr>
              ))}
              {sources.length === 0 && <tr><td colSpan={3 + COUNTS.length}><ResultSection size="small" title={t('common.none', 'None')} /></td></tr>}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  )
}
