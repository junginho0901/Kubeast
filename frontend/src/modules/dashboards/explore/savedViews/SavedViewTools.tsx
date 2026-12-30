import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import { ChevronDown } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { ListItem } from '@/components/ui/ListItem'
import Popover from '@/components/ui/Popover'
import { TextField } from '@/components/ui/TextField'
import { Segmented } from '../../edit/controls'
import { errorText } from '../../variableState'
import type { QueryStore } from '../completion'
import type { CompletionSource } from '../source'
import { savedViewsApi } from './api'
import { READ, WRITE, defaultTitle, openSearch, signalOf, stateFrom, stateRefusal, titleToSend, viewsGate, type ViewList, type Visibility } from './savedViews'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'

interface Props {
  store: QueryStore
  source: CompletionSource
  value: string
}

type Open = '' | 'save' | 'list'

// Under Explore's query box: "Save view" keeps the query, store and range on the server under a title, and "Saved views"
// lists the views of this cluster and signal to open. Nothing is read until the list is opened, and a save is one write
// (one audit row). A person who may not read dashboards on the cluster sees neither button.
export default function SavedViewTools({ store, source, value }: Props) {
  const { t } = useTranslation()
  const [told, tell] = useState<{ message: string; testId: string } | null>(null)
  const { has, namespacesOn } = usePermission()
  const cluster = source.scope?.cluster
  const gate = viewsGate({ read: !!cluster && has(READ, cluster), write: !!cluster && has(WRITE, cluster), namespaces: cluster ? namespacesOn(cluster) : null }, cluster)
  const location = useLocation()
  const navigate = useNavigate()
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30000, enabled: gate.list })
  const [open, setOpen] = useState<Open>('')
  const [title, setTitle] = useState('')
  // a name the person typed stays when the window closes (a page scroll closes it) and is opened again
  const typed = useRef(false)
  const [visibility, setVisibility] = useState<Visibility>('private')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [list, setList] = useState<ViewList | null>(null)
  const [listFailure, setListFailure] = useState('')
  const [confirming, setConfirming] = useState('')
  const signal = signalOf(store)
  const saveRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLButtonElement>(null)

  // the list is read when it is opened (and after a save or a removal), for this cluster and signal only
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (open !== 'list' || !cluster) return
    const ctl = new AbortController()
    setListFailure('')
    savedViewsApi.list({ cluster, signal }, ctl.signal).then((l) => setList(l), (e) => { if (!ctl.signal.aborted) { setList(null); setListFailure(errorText(e)) } })
    return () => ctl.abort()
  }, [open, cluster, signal, reload])

  // an answer that comes after the screen was left does not bring the person back to it
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])

  if (!gate.list || !cluster) return null

  const toggle = (what: Open) => {
    setFailure('')
    if (open === what) return setOpen('')
    if (what === 'save' && !typed.current) setTitle(defaultTitle(value))
    setOpen(what)
  }

  const save = async () => {
    const sent = titleToSend(title)
    const state = stateFrom(store, value, source.scope?.source ?? '', new URLSearchParams(location.search))
    const refusal = stateRefusal(state)
    if (refusal) return setFailure(t(`dashboards.explore.tools.views.state_${refusal}`))
    if (!sent) return setFailure(t('dashboards.explore.tools.views.titleBad'))
    setBusy(true)
    setFailure('')
    try {
      await savedViewsApi.create({ cluster, signal, title: sent, visibility, state })
      tell({ message: t('dashboards.explore.tools.views.saved', { title: sent }), testId: 'explore-view-saved' })
      typed.current = false
      setOpen('')
    } catch (e) {
      setFailure(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const openView = async (id: string, viewCluster: string) => {
    try {
      const v = await savedViewsApi.get(id)
      if (!here.current) return
      navigate({ pathname: location.pathname, search: openSearch({ cluster: viewCluster, state: v.state }) })
      setOpen('')
    } catch (e) {
      setListFailure(errorText(e))
    }
  }

  const remove = async (id: string) => {
    setConfirming('')
    try {
      await savedViewsApi.remove(id)
      setReload((n) => n + 1)
    } catch (e) {
      setListFailure(errorText(e))
    }
  }

  return (
    <div className="contents" data-testid="explore-saved-views">
      <ActionButton ref={listRef} size="xsmall" suffixIcon={<ChevronDown aria-hidden className="h-3.5 w-3.5" />} aria-expanded={open === 'list'} aria-controls="explore-saved-list" onClick={() => toggle('list')} data-testid="explore-saved-views-toggle">
        {t('dashboards.explore.tools.views.list')}
      </ActionButton>
      {open === 'list' && (
        <Popover anchorRef={listRef} onClose={() => setOpen('')} aria-label={t('dashboards.explore.tools.views.list')} testId="explore-saved-list" className="max-h-80 w-160 max-w-full p-3">
          <div id="explore-saved-list">
            {listFailure && <p className="mb-2 text-xs text-fg-critical" role="alert">{listFailure}</p>}
            {list && list.items.length === 0 && !listFailure && <p className="text-xs text-fg-neutral-muted">{t('dashboards.explore.tools.views.empty')}</p>}
            {list && list.items.length > 0 && (
              <ul className="flex flex-col gap-1">
                {list.items.map((v) => (
                  <li key={v.id} className="flex items-center gap-2 text-xs" data-testid="explore-saved-row">
                    <ListItem className="min-w-0 flex-1" title={v.title} onPress={() => void openView(v.id, v.cluster)}><span className="block truncate text-xs">{v.title}</span></ListItem>
                    <span className="shrink-0 text-fg-neutral-muted">{t(`dashboards.explore.tools.views.${v.visibility}`)}</span>
                    {(v.can_delete ?? me?.id === v.owner_user_id) && gate.save && (
                      confirming === v.id
                        ? <ActionButton size="xsmall" className="shrink-0" onClick={() => void remove(v.id)} data-testid="explore-saved-remove-confirm">{t('dashboards.explore.tools.views.removeConfirm')}</ActionButton>
                        : <ActionButton size="xsmall" className="shrink-0" onClick={() => setConfirming(v.id)} data-testid="explore-saved-remove">{t('dashboards.explore.tools.views.remove')}</ActionButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {list?.more && <p className="mt-2 text-xs text-fg-neutral-muted">{t('dashboards.explore.tools.views.more')}</p>}
          </div>
        </Popover>
      )}
      {gate.save && <ActionButton ref={saveRef} size="xsmall" aria-expanded={open === 'save'} aria-controls="explore-save-form" onClick={() => toggle('save')} data-testid="explore-save-view">{t('dashboards.explore.tools.views.save')}</ActionButton>}
      {open === 'save' && (
        <Popover anchorRef={saveRef} onClose={() => setOpen('')} aria-label={t('dashboards.explore.tools.views.save')} testId="explore-save-form" className="max-h-80 w-160 max-w-full p-3">
          <div id="explore-save-form" className="flex flex-col gap-2">
            <TextField size="small" className="w-full" value={title} maxLength={400} aria-label={t('dashboards.explore.tools.views.title')} placeholder={t('dashboards.explore.tools.views.title')} onChange={(e) => { typed.current = true; setTitle(e.target.value) }} data-testid="explore-view-title" />
            <Segmented
              label={t('dashboards.explore.tools.views.who')}
              value={visibility}
              onChange={(v) => setVisibility(v as Visibility)}
              options={[{ value: 'private', label: t('dashboards.explore.tools.views.private'), hint: t('dashboards.explore.tools.views.privateHint') }, { value: 'shared', label: t('dashboards.explore.tools.views.shared'), hint: t('dashboards.explore.tools.views.sharedHint') }]}
              testId="explore-view-visibility"
            />
            <div className="flex items-center gap-2">
              <ActionButton size="xsmall" disabled={busy} loading={busy} onClick={() => void save()} data-testid="explore-view-save">{t('dashboards.explore.tools.views.saveNow')}</ActionButton>
              {failure && <span className="text-xs text-fg-critical" role="alert" data-testid="explore-view-failed">{failure}</span>}
            </div>
          </div>
        </Popover>
      )}
      {told && <SnackbarNotice message={told.message} tone="positive" testId={told.testId} onShown={() => tell(null)} />}
    </div>
  )
}
