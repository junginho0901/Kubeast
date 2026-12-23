import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Copy } from 'lucide-react'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { api } from '@/services/api'
import { dashboardsApi } from '../api'
import type { Panel } from '../model'
import { errorText } from '../variableState'
import { copyDestination, copyTargets, filterTargets, stageCopy } from './copyToDashboard'
import { personStorage } from '@/services/personStorage'

interface Props {
  panel: Panel
  // the dashboard the panel is on, by id and by title (the paste says where it came from)
  fromId: string
  fromTitle: string
  onClose: () => void
}

// The window of "Copy panel to another dashboard": the dashboards the person may change, listed from the first page the
// service answers (read when the window opens, once), a search that works on that list, and one pick. The copy waits in
// the browser and the target opens; saving there is the person's own. The menu line that opens this window is the
// dashboard menu's (W-70): it mounts this component.
export default function CopyToDashboardDialog({ panel, fromId, fromTitle, onClose }: Props) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const list = useQuery({ queryKey: ['dashboards', 'list', 'copy-targets'], queryFn: ({ signal }) => dashboardsApi.list({}, signal), retry: false, staleTime: 15_000 })
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState('')
  const [notSaved, setNotSaved] = useState(false)
  const targets = useMemo(() => copyTargets(list.data?.items ?? [], me.data, fromId), [list.data, me.data, fromId])
  const shown = filterTargets(targets, search)

  const go = () => {
    const target = targets.find((d) => d.id === picked)
    if (!target) return
    if (!stageCopy(personStorage, panel, fromTitle)) return setNotSaved(true)
    onClose()
    navigate(copyDestination(target))
  }

  const input = 'h-10 w-full rounded-lg border border-control bg-slate-700 px-3 text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500'
  return (
    <ModalFrame
      title={t('dashboards.edit.copyTo.title')}
      subtitle={t('dashboards.edit.copyTo.subtitle')}
      icon={<Copy aria-hidden className="h-5 w-5 text-slate-400" />}
      onClose={onClose}
      testId="copy-to-dialog"
      footerStart={notSaved ? <span className="text-notice-text-failed" role="alert">{t('dashboards.edit.clip.notSaved')}</span> : undefined}
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={onClose} data-testid="copy-to-cancel">{t('common.cancel')}</button>
          <button type="button" className={modalButton.primary} onClick={go} disabled={!picked} data-testid="copy-to-go">{t('dashboards.edit.copyTo.go')}</button>
        </>
      )}
    >
      <div className="flex flex-col gap-2">
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('dashboards.edit.copyTo.filter')} aria-label={t('dashboards.edit.copyTo.filter')} className={input} data-initial-focus data-testid="copy-to-filter" />
        {(list.isPending || me.isPending) && <p className="text-xs text-slate-400" data-testid="copy-to-loading">{t('dashboards.edit.copyTo.loading')}</p>}
        {list.isError && <p className="text-xs text-notice-text-failed" data-testid="copy-to-failed">{t('dashboards.edit.copyTo.failed', { reason: errorText(list.error) })}</p>}
        {list.data && !me.isPending && (
          <ul className="max-h-60 overflow-y-auto rounded-lg border border-control p-1" data-list-bounded="the first page of the dashboards the service lists, kept to the ones the person may change, at most 200" data-testid="copy-to-targets">
            {shown.map((d) => (
              <li key={d.id}>
                <button type="button" aria-pressed={picked === d.id} onClick={() => setPicked(d.id)} className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-ink hover:bg-slate-700 aria-pressed:bg-slate-700 aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary-400 focus-visible:outline-2 focus-visible:outline-primary-400" data-testid={`copy-to-${d.id}`}>
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  <span className="shrink-0 text-xs text-slate-400">{[d.folder, d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="px-2 py-1 text-xs text-slate-400" data-testid="copy-to-none">{targets.length === 0 ? t('dashboards.edit.copyTo.none') : t('dashboards.edit.copyTo.noMatch')}</li>}
          </ul>
        )}
        {list.data?.more && <p className="text-xs text-slate-400" data-testid="copy-to-more">{t('dashboards.edit.copyTo.more', { rows: list.data.items.length.toLocaleString() })}</p>}
        <p className="text-xs text-slate-400">{t('dashboards.edit.copyTo.hint')}</p>
      </div>
    </ModalFrame>
  )
}
