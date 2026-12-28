import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { isAxiosError } from 'axios'
import { Search } from '@/components/ui/icons'

import { DialogOverlay } from '@/components/ui/Dialog'
import { useCluster } from '@/contexts/ClusterContext'
import { isImeKey } from '@/utils/ime'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { flattenApiResources } from '@/components/search/apiResources'
import { api, isForbiddenError } from '@/services/api'
import { failureText } from '@/utils/failureText'
import type { ModuleGoTo } from '@/modules/contract'
import { activeAt, type Chosen, podItems, kindItems, clusterItems, moduleItems, recentItems, screenItems, advancedSearchItem, buildGroups, layerData, POD_MIN_CHARS, POD_WAIT_MS, type ScreenLine } from './sources'
import { readPods } from './podSearch'
import { readRecent, rememberRecent } from './recent'
import { fromParam } from '../detailParam'
import type { GoToAction, GoToGroup, GoToItem } from './types'
import { DialogSurface } from '@/components/ui/DialogSurface'

// The Go to window (Ctrl+K, ⌘K on a Mac): one box that finds a screen, a cluster, a kind, a dashboard or a pod and goes
// there. A choice only goes; nothing here deletes, restarts or changes. What is typed reads one thing: the pods' index (from
// two characters, once the typing has stopped), and a module's list once when the first letter is typed.

const MODULE_STALE_MS = 60_000

function useStoppedTyping(value: string, wait: number): string {
  const [stopped, setStopped] = useState(value)
  useEffect(() => {
    const id = window.setTimeout(() => setStopped(value), wait)
    return () => window.clearTimeout(id)
  }, [value, wait])
  return stopped
}

export default function GoToWindow({ screens, moduleSources, onClose }: {
  screens: ScreenLine[]
  moduleSources: (ModuleGoTo & { module: string })[]
  onClose: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { currentCluster, setCurrentCluster } = useCluster()
  const { open: openDetail } = useResourceDetail()
  const { has } = usePermission()
  const listId = useId()
  const [query, setQuery] = useState('')
  // the line chosen by the keys or the pointer is kept by its id: a group that arrives late does not move it to another line
  const [chosen, setChosen] = useState<Chosen>({ index: 0, id: null })
  const [recent] = useState(readRecent)
  const typed = query.trim()
  const stopped = useStoppedTyping(typed, POD_WAIT_MS)

  const { data: clusters } = useClusterList()
  // the API resources are read by Advanced Search; here only what has been read is used (enabled: false asks nothing)
  const { data: resources } = useQuery({ queryKey: ['search-api-resources'], queryFn: () => api.getApiResources(), enabled: false })
  const kinds = useMemo(() => (Array.isArray(resources) ? kindItems(flattenApiResources(resources), screens) : []), [resources, screens])

  const mayPods = has('resource.pod.read')
  const podsAsked = mayPods && stopped.length >= POD_MIN_CHARS
  const pods = useQuery({
    queryKey: ['goto', 'pods', currentCluster, stopped],
    queryFn: ({ signal }) => readPods(stopped, signal),
    enabled: podsAsked,
    staleTime: 15_000,
    retry: false,
  })

  const usable = moduleSources.filter((m) => !m.permission || has(m.permission))
  const modules = useQueries({
    queries: usable.map((m) => ({
      queryKey: ['goto', 'module', m.module, currentCluster],
      queryFn: () => m.load(),
      enabled: typed.length > 0,
      staleTime: MODULE_STALE_MS,
      retry: false,
    })),
  })

  const moduleGroups: GoToGroup[] = usable.map((m, i) => {
    const q = modules[i]
    if (q.isError) return { id: `module:${m.module}`, title: m.group, items: [], note: { kind: isForbiddenError(q.error) ? 'refused' : 'failed', text: isAxiosError(q.error) ? failureText(q.error) : t('goto.listFailed', { group: m.group, defaultValue: 'The {{group}} list could not be loaded. Reload the page.' }) } }
    if (typed && q.isPending) return { id: `module:${m.module}`, title: m.group, items: [], note: { kind: 'reading', text: t('goto.reading', { defaultValue: 'Reading…' }) } }
    const answer = q.data
    const lines = Array.isArray(answer) ? answer : answer?.items
    const cut = !Array.isArray(answer) && typed ? answer?.note : undefined
    return { id: `module:${m.module}`, title: m.group, items: lines ? moduleItems(lines) : [], ...(cut ? { note: { kind: 'partial' as const, text: cut } } : {}) }
  })

  let podGroup: GoToGroup | null = null
  if (typed.length >= POD_MIN_CHARS) {
    const title = 'Pods'
    if (!mayPods) podGroup = { id: 'pods', title, items: [], note: { kind: 'refused', text: t('goto.noPodRead', { defaultValue: 'You may not read pods here.' }) } }
    else if (pods.isError) podGroup = { id: 'pods', title, items: [], note: { kind: isForbiddenError(pods.error) ? 'refused' : 'failed', text: failureText(pods.error) } }
    else if (stopped !== typed || pods.isPending) podGroup = { id: 'pods', title, items: [], note: { kind: 'reading', text: t('goto.reading', { defaultValue: 'Reading…' }) } }
    else {
      const items = podItems(pods.data ?? [])
      podGroup = items.length > 0 ? { id: 'pods', title, items } : { id: 'pods', title, items: [], note: { kind: 'none', text: t('goto.noPod', { defaultValue: 'No pod with this name among those you may view.' }) } }
    }
  }

  const groups = buildGroups({
    query,
    recent: recentItems(recent, currentCluster),
    screens: screenItems(screens),
    clusters: clusterItems(clusters ?? []),
    kinds,
    modules: moduleGroups,
    pods: podGroup,
  })
  const advanced = typed ? advancedSearchItem(typed, t('goto.advanced', { q: typed })) : null
  const flat: GoToItem[] = [...groups.flatMap((g) => g.items), ...(advanced ? [advanced] : [])]
  const at = activeAt(flat, chosen)
  const setActive = (i: number) => setChosen({ index: i, id: flat[i]?.id ?? null })

  useAIContext({
    source: 'GoToWindow',
    summary: `Go to window — "${typed}"`,
    data: layerData(typed, groups),
  }, [typed, groups.map((g) => `${g.title}:${g.items.length}:${g.note?.kind ?? ''}`).join('|')])

  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [at, flat.length])

  const run = (action: GoToAction) => {
    onClose()
    if (action.type === 'navigate') navigate(action.to)
    else if (action.type === 'cluster') setCurrentCluster(action.id)
    else {
      rememberRecent({ cluster: currentCluster, kind: action.kind, namespace: action.namespace, name: action.name, ...(action.api ? { api: action.api } : {}) })
      // a custom resource instance opens by the resource that serves it, as its link does
      openDetail(action.api ? (fromParam([action.kind, action.namespace, action.name].filter(Boolean).join('/'), action.api) ?? { kind: action.kind, namespace: action.namespace, name: action.name }) : { kind: action.kind, namespace: action.namespace, name: action.name })
    }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKey(e)) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (flat.length > 0) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) % flat.length)
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      setActive(e.key === 'Home' ? 0 : Math.max(flat.length - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (flat[at]) run(flat[at].action)
    }
  }

  let index = -1
  return (
    <DialogOverlay onClose={onClose} label="Go to">
      <DialogSurface role="dialog" aria-modal="true" aria-label="Go to" data-testid="goto-window" className="flex max-h-[min(34rem,calc(100vh-2rem))] w-full max-w-xl flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-stroke-neutral-muted px-4 py-3">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-fg-neutral-muted" />
          <input
            data-initial-focus=""
            data-testid="goto-input"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={flat[at] ? `${listId}-${at}` : undefined}
            aria-autocomplete="list"
            aria-label="Go to"
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder={t('goto.placeholder')}
            onChange={(e) => { setQuery(e.target.value); setChosen({ index: 0, id: null }) }}
            onKeyDown={onKeyDown}
            className="w-full bg-transparent text-sm text-fg-neutral placeholder:text-fg-neutral-muted focus:outline-hidden"
          />
        </div>
        <div ref={listRef} id={listId} role="listbox" aria-label="Go to" data-testid="goto-list" className="min-h-0 flex-1 overflow-y-auto py-1">
          {groups.map((g) => (
            <div key={g.id} role="group" aria-label={g.title} data-testid={`goto-group-${g.id}`}>
              <div aria-hidden="true" className="px-4 pb-1 pt-2 text-t1 font-semibold text-fg-neutral-muted">{g.title}</div>
              {g.items.map((item) => {
                index += 1
                const i = index
                return <Row key={item.id} id={`${listId}-${i}`} item={item} selected={i === at} onHover={() => setActive(i)} onPick={() => run(item.action)} />
              })}
              {g.note && <p aria-hidden="true" data-testid={`goto-note-${g.id}`} className={`px-4 py-1.5 text-xs ${g.note.kind === 'failed' || g.note.kind === 'refused' || g.note.kind === 'partial' ? 'text-fg-warning-contrast' : 'text-fg-neutral-muted'}`}>{g.note.text}</p>}
            </div>
          ))}
          {advanced && (() => {
            index += 1
            const i = index
            return (
              <div role="group" aria-label="Advanced Search">
                <Row id={`${listId}-${i}`} item={advanced} selected={i === at} onHover={() => setActive(i)} onPick={() => run(advanced.action)} />
              </div>
            )
          })()}
          {groups.length === 0 && !advanced && <p aria-hidden="true" className="px-4 py-3 text-sm text-fg-neutral-muted">{t('goto.nothing', { defaultValue: 'Nothing to go to.' })}</p>}
        </div>
        {/* a listbox holds only options and groups, so what is said about the list is said beside it */}
        <p role="status" className="sr-only" data-testid="goto-said">
          {groups.length === 0 && !advanced ? t('goto.nothing', { defaultValue: 'Nothing to go to.' }) : groups.flatMap((g) => (g.note ? [`${g.title}: ${g.note.text}`] : [])).join('. ')}
        </p>
      </DialogSurface>
    </DialogOverlay>
  )
}

function Row({ id, item, selected, onHover, onPick }: { id: string; item: GoToItem; selected: boolean; onHover: () => void; onPick: () => void }) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      data-testid="goto-option"
      onMouseMove={onHover}
      onClick={onPick}
      className={`flex cursor-pointer items-baseline gap-3 px-4 py-2 text-sm ${selected ? 'bg-bg-neutral-weak text-fg-neutral' : 'text-fg-neutral'}`}
    >
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.detail && <span className="max-w-[45%] shrink-0 truncate text-xs text-fg-neutral-muted">{item.detail}</span>}
    </div>
  )
}
