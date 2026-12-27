import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Copy } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { ListItem } from '@/components/ui/ListItem'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { Card } from '@/components/ui/Card'
import { api } from '@/services/api'
import { dashboardsApi } from '../api'
import type { DashboardSummary, Panel } from '../model'
import { errorText } from '../variableState'
import { COPY_TARGETS_MAX, copyDestination, filterTargets, searchedTargets, stageCopy } from './copyToDashboard'
import { useDebounced } from './useDebounced'
import { personStorage } from '@/services/personStorage'

interface Props {
  panel: Panel
  // the dashboard the panel is on, by id and by title (the paste says where it came from)
  fromId: string
  fromTitle: string
  onClose: () => void
}

// The window of "Copy panel to another dashboard": the dashboards the person may change, listed from the first page the
// service answers (read when the window opens, once), a search that works on that list (and, when the service has more,
// reads the titles that match from it), and one pick. The copy waits in
// the browser and the target opens; saving there is the person's own. The menu line that opens this window is the
// dashboard menu's (W-70): it mounts this component.
export default function CopyToDashboardDialog({ panel, fromId, fromTitle, onClose }: Props) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const list = useQuery({ queryKey: ['dashboards', 'list', 'copy-targets'], queryFn: ({ signal }) => dashboardsApi.list({}, signal), retry: false, staleTime: 15_000 })
  const [search, setSearch] = useState('')
  // the whole row: it stays picked when the search that found it is cleared
  const [picked, setPicked] = useState<DashboardSummary | null>(null)
  const [notSaved, setNotSaved] = useState(false)
  // past the first page the service is searched by title, once the typing stops
  const q = useDebounced(search.trim(), 300)
  const more = !!list.data?.more
  const found = useQuery({ queryKey: ['dashboards', 'list', 'copy-targets', q], queryFn: ({ signal }) => dashboardsApi.list({ q, limit: COPY_TARGETS_MAX }, signal), enabled: more && q !== '', retry: false, staleTime: 15_000 })
  const targets = useMemo(() => searchedTargets(list.data?.items ?? [], (more && q !== '' && found.data?.items) || [], me.data, fromId), [list.data, found.data, more, q, me.data, fromId])
  const matching = filterTargets(targets, search)
  const shown = matching.slice(0, COPY_TARGETS_MAX)
  const cut = matching.length > shown.length || (more && q !== '' && !!found.data?.more)
  const searching = more && search.trim() !== '' && (search.trim() !== q || found.isFetching)

  const go = () => {
    if (!picked) return
    if (!stageCopy(personStorage, panel, fromTitle)) return setNotSaved(true)
    onClose()
    navigate(copyDestination(picked))
  }

  return (
    <Dialog
      title={t('dashboards.edit.copyTo.title')}
      subtitle={t('dashboards.edit.copyTo.subtitle')}
      icon={<Copy aria-hidden className="h-5 w-5 text-fg-neutral-muted" />}
      onClose={onClose}
      testId="copy-to-dialog"
      footerStart={notSaved ? <span className="text-fg-critical" role="alert">{t('dashboards.edit.clip.notSaved')}</span> : undefined}
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} data-testid="copy-to-cancel">{t('common.cancel')}</ActionButton>
          <ActionButton size="small" variant="brandSolid" onClick={go} disabled={!picked} data-testid="copy-to-go">{t('dashboards.edit.copyTo.go')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-2">
        <SearchInput value={search} onValueChange={setSearch} placeholder={t('dashboards.edit.copyTo.filter')} aria-label={t('dashboards.edit.copyTo.filter')} className="w-full" data-initial-focus data-testid="copy-to-filter" />
        {(list.isPending || me.isPending) && <LoadingSection size={24} label={t('dashboards.edit.copyTo.loading')} testId="copy-to-loading" />}
        {list.isError && <ResultSection size="small" tone="critical" title={t('dashboards.edit.copyTo.failed', { reason: errorText(list.error) })} data-testid="copy-to-failed" />}
        {found.isError && <ResultSection size="small" tone="critical" title={t('dashboards.edit.copyTo.failed', { reason: errorText(found.error) })} data-testid="copy-to-search-failed" />}
        {list.data && !me.isPending && (
          <Card as="ul" padding="sm" className="max-h-60 overflow-y-auto" data-list-bounded="the first page of the dashboards the service lists, kept to the ones the person may change, at most 200" data-testid="copy-to-targets">
            {shown.map((d) => (
              <li key={d.id}>
                <ListItem selected={picked?.id === d.id} onPress={() => setPicked(d)} data-testid={`copy-to-${d.id}`} suffix={<span className="text-xs text-fg-neutral-muted">{[d.folder, d.scope.cluster === '*' ? t('dashboards.list.anyCluster') : d.scope.cluster].filter(Boolean).join(' · ')}</span>}>
                  <span className="block truncate">{d.title}</span>
                </ListItem>
              </li>
            ))}
            {shown.length === 0 && searching && <li><LoadingSection size={24} label={t('dashboards.edit.copyTo.loading')} testId="copy-to-searching" /></li>}
            {shown.length === 0 && !searching && <li><ResultSection size="small" title={targets.length === 0 ? t('dashboards.edit.copyTo.none') : t('dashboards.edit.copyTo.noMatch')} data-testid="copy-to-none" /></li>}
          </Card>
        )}
        {list.data?.more && <p className="text-xs text-fg-neutral-muted" data-testid="copy-to-more">{t('dashboards.edit.copyTo.more', { rows: list.data.items.length.toLocaleString() })}</p>}
        {cut && <p className="text-xs text-fg-neutral-muted" data-testid="copy-to-cut">{t('dashboards.edit.copyTo.cut', { rows: shown.length.toLocaleString() })}</p>}
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.edit.copyTo.hint')}</p>
      </div>
    </Dialog>
  )
}
