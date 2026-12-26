import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { SnackbarContext } from '@/components/ui/snackbarContext'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { onSessionChange, holdsUnsaved } from '@/services/auth'
import { getCurrentClusterID } from '@/services/clusterRef'
import { DockContext, DockStoreContext, type DockApi, type DockStore } from './DockContext'
import * as model from './dockModel'

// one message of the Dock at a time, taken away by the next thing done in it
const SAID = 'dock'

// registered once: onSessionChange has no way to take a listener back
let clearMounted: (() => void) | null = null
let listening = false

/** The Dock's windows. It lives above the pages, so a window stays while the person moves between them. */
export function DockProvider({ personId, kiosk = false, children }: { personId: string | undefined; kiosk?: boolean; children: ReactNode }) {
  const { t } = useTranslation()
  const snackbar = useContext(SnackbarContext)
  const [state, setState] = useState(model.emptyDock)
  const [opened, setOpened] = useState<DockStore['opened']>(null)
  const say = useCallback((message: string, tone?: 'critical') => { snackbar?.show({ key: SAID, message, tone, testId: 'dock-notice' }) }, [snackbar])
  const unsay = useCallback(() => snackbar?.clear(SAID), [snackbar])
  // the state as last changed, so that two presses before a render count against each other
  const stateRef = useRef(state)
  // what is being edited in each detail window: memory only, as it may hold a Secret's values
  const drafts = useRef(new Map<number, model.YamlDraft>())
  useEffect(() => holdsUnsaved(() => drafts.current.size > 0), [])
  const change = useCallback((next: (s: model.DockState) => model.DockState) => {
    stateRef.current = next(stateRef.current)
    // a window that goes takes its draft with it
    for (const instance of drafts.current.keys()) {
      if (!stateRef.current.windows.some((w) => w.instance === instance)) drafts.current.delete(instance)
    }
    setState(stateRef.current)
  }, [])
  // the browser asks before a reload or a closed tab takes a draft away; a session's end has emptied them first
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (drafts.current.size === 0) return
      e.preventDefault()
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [])
  const setDraft = useCallback((instance: number, draft: model.YamlDraft | null) => {
    if (!stateRef.current.windows.some((w) => w.instance === instance)) return
    if (draft) drafts.current.set(instance, draft)
    else drafts.current.delete(instance)
    change((s) => model.setDirty(s, instance, !!draft))
  }, [change])
  const clear = useCallback(() => {
    // numbers are not used again: a late answer for a dropped window finds none of its own
    change((s) => ({ ...model.emptyDock(), nextInstance: s.nextInstance }))
    unsay()
  }, [change, unsay])
  // a refusal stays until closed: it goes with the view it was said in
  useEffect(() => () => unsay(), [kiosk, unsay])

  useEffect(() => {
    clearMounted = clear
    if (!listening) {
      listening = true
      onSessionChange(() => clearMounted?.())
    }
    return () => { clearMounted = null }
  }, [clear])

  const lastPerson = useRef(personId)
  useEffect(() => {
    if (!personId) return
    if (lastPerson.current && lastPerson.current !== personId) clear()
    lastPerson.current = personId
  }, [personId, clear])

  // a cluster the person can no longer reach takes its windows with it; a list that could not be read closes nothing
  const { data: clusters } = useClusterList()
  // the names as last listed: a cluster that left the list is still called by its name
  const names = useRef(new Map<string, string>())
  useEffect(() => {
    if (!clusters) return
    for (const c of clusters) names.current.set(c.id, c.display_name)
    const lost = stateRef.current.windows.find((w) => !clusters.some((c) => c.id === w.cluster))
    if (!lost) return
    change((s) => model.closeWindows(s, (w) => !clusters.some((c) => c.id === w.cluster)))
    say(t('dock.lostAccess', { defaultValue: 'You no longer have access to {{cluster}}. Its windows were closed.', cluster: names.current.get(lost.cluster) ?? lost.cluster }), 'critical')
  }, [clusters, change, say, t])

  const { target, close: closeDrawer } = useResourceDetail()
  const why = useCallback((refused: model.Refusal) => {
    if (refused === 'clusterChanged') return t('bulk.clusterChanged', { defaultValue: 'The cluster was changed.' })
    if (refused === 'noCluster') return t('dock.noCluster', { defaultValue: 'No cluster is selected, so nothing was opened. Choose a cluster first.' })
    if (refused === 'tooMany') return t('dock.tooMany', { defaultValue: '{{max}} windows are open. Close one first.', max: model.MAX_WINDOWS })
    return t('dock.tooManyTerminals', { defaultValue: '{{max}} terminals are open. Close one first.', max: model.MAX_TERMINALS })
  }, [t])
  // what a window was opened with, or why not
  const take = useCallback(({ state: next, refused }: { state: model.DockState; refused?: model.Refusal }, keepDrawer = false) => {
    if (refused) {
      say(why(refused), 'critical')
      return false
    }
    change(() => next)
    setOpened({ instance: next.active! })
    unsay()
    if (target && !keepDrawer) closeDrawer()
    return true
  }, [change, target, closeDrawer, say, unsay, why])
  const openTerminal = useCallback<DockApi['openTerminal']>((cluster, spec, options) => {
    // the kiosk view draws no Dock: a shell, a node's pod or a debug container would be made with nothing to show it
    if (kiosk) {
      say(t('dock.kiosk', { defaultValue: 'The kiosk view shows no terminal, so nothing was opened.' }), 'critical')
      return false
    }
    return take(model.openWindow(stateRef.current, spec, cluster, getCurrentClusterID()), options?.keepDrawer)
  }, [kiosk, take, say, t])
  const openLogs = useCallback<DockApi['openLogs']>((cluster, spec, settings) => {
    if (kiosk) {
      say(t('dock.kioskLogs', { defaultValue: 'The kiosk view shows no Dock, so nothing was opened.' }), 'critical')
      return false
    }
    return take(model.openLogsWindow(stateRef.current, spec, settings, cluster, getCurrentClusterID()))
  }, [kiosk, take, say, t])

  const openDetail = useCallback<DockApi['openDetail']>((cluster, spec, tab, draft) => {
    if (kiosk) {
      say(t('dock.kioskLogs', { defaultValue: 'The kiosk view shows no Dock, so nothing was opened.' }), 'critical')
      return false
    }
    let from = stateRef.current
    const same = from.windows.find((w) => w.id === model.detailWindowId(cluster, spec))
    if (same && draft) {
      // two drafts of one object: neither is dropped, the drawer stays as it is
      if (drafts.current.has(same.instance)) {
        say(t('dock.alreadyUnsaved', { defaultValue: 'This object is already in the Dock with unsaved YAML, so nothing was pinned. Save or cancel the edit in this drawer, or close the drawer and finish the one in the Dock first.' }), 'critical')
        return false
      }
      // drawn anew, so that its editor starts from this draft
      from = model.closeWindows(from, (w) => w === same)
    }
    const opening = model.openDetailWindow(from, spec, draft ? 'yaml' : tab, cluster, getCurrentClusterID())
    if (!take(opening)) return false
    if (draft) setDraft(opening.state.active!, draft)
    return true
  }, [kiosk, take, say, t, setDraft])

  const api = useMemo(() => ({ openTerminal, openLogs, openDetail }), [openTerminal, openLogs, openDetail])
  const store = useMemo<DockStore>(() => ({
    state,
    opened,
    sayOpenedBehind: () => say(t('dock.openedBehind', { defaultValue: 'Opened in Dock. Close this window to see it.' })),
    restore: (instance) => change((s) => model.restore(s, instance)),
    minimize: (instance) => change((s) => model.minimize(s, instance)),
    close: (instance) => {
      unsay()
      change((s) => model.closeWindows(s, (w) => w.instance === instance))
    },
    move: (instance, place) => change((s) => model.move(s, instance, place)),
    maximize: (instance) => change((s) => model.toggleMaximized(s, instance)),
    setStatus: (instance, status) => change((s) => model.setStatus(s, instance, status)),
    setTab: (instance, tab) => change((s) => model.setTab(s, instance, tab)),
    draftOf: (instance) => drafts.current.get(instance),
    setDraft,
  }), [state, opened, change, say, unsay, t, setDraft])

  return (
    <DockContext.Provider value={api}>
      <DockStoreContext.Provider value={store}>{children}</DockStoreContext.Provider>
    </DockContext.Provider>
  )
}
