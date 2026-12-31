import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { focusManager, hashKey, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { AppPicker } from '@/components/AppPicker'
import { Callout } from '@/components/ui/Callout'
import { LinkButton } from '@/components/ui/LinkButton'
import { useCluster } from '@/contexts/ClusterContext'
import { refreshAll } from '@/hooks/useRefresh'
import { api, type AppMember, type AppMembers, type AppReading } from '@/services/api'
import { STILL_READING, untilRead } from '@/services/appReading'
import { useChangeReader } from '@/services/useWatchChanges'
import {
  answered, appOptions, appWord, ASK_NOT_READ_AFTER, askedName, identity, madeAt, MAX_NAMES, nameChunks, rowId, tallyRows, YOUNG_SECONDS,
  type FilterRow, type Known, type Tally, type Tr,
} from '@/utils/appFilter'
import { NO_GROUP, NOT_READ } from '@/utils/appNames'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'

export const GATHER_MS = 2_000
// an old one of these is answered Not read while the server reads the StatefulSet that names it
const ASKED_AT_ANY_AGE = ['persistentvolumeclaims', 'persistentvolumes']
const STALE_MS = 30_000

/** A list the browser filters: it holds every row, so the applications and their counts are its own. */
interface BrowserList<T> {
  /** the namespace the list is read by: 'all' or one */
  namespace: string
  /** the list's rows, cut to the chosen namespaces; undefined while they are read */
  rows: T[] | undefined
  /** the key of the list's read: read again (a watch resynced), the applications are read again too */
  listKey: QueryKey
}

/** A list the server filters and pages (Pods). */
interface ServerList {
  namespace: string
  /** the chosen namespaces, when two or more */
  namespaces: readonly string[]
  /** the filtered read is under way, failed, or holds an answer on screen */
  reading: boolean
  failure: unknown
  holding: boolean
  /** how many objects that answer's list holds, of every page */
  total: number | undefined
}

export interface AppFilter<T> {
  /** ?app=: an application's key, "(none)", "(not read)", or '' for no filter */
  app: string
  /** what the chat layer is told: filters goes into its filters, data beside them */
  ai: { filters: { app?: string; app_name?: string }; data: { application_not_read?: number; applications_read_failed?: true } }
  /** the rows to show: the ones given without a filter; undefined while the applications are not read */
  rows: T[] | undefined
  reading: boolean
  /** the filtered list could not be read: draw the filter's words and no table (an empty one would say there is nothing) */
  failed: boolean
  clear: () => void
  /** the pressed Refresh: reads the list and, with a filter, the applications */
  refresh: (list: () => Promise<unknown>) => Promise<void>
  /** the application choice, for the search row */
  picker: ReactNode
  /** what the filter has to say, under the search row; null when nothing */
  notes: ReactNode
}

interface Retries<T> {
  of: unknown
  times: Map<string, number>
  waiting: Map<string, { row: T; when: number }>
  timer?: ReturnType<typeof setTimeout>
}

const codeOf = (error: unknown) => (error as { response?: { data?: { code?: string } } } | null)?.response?.data?.code
// the other failures of a filtered page are the page's own (a refused list, a wrong label selector)
const FILTER_CODES = ['app_filter_busy', 'too_many_objects', STILL_READING]
export const isFilterFailure = (error: unknown): boolean => FILTER_CODES.includes(codeOf(error) ?? '')

// ?app= keeps a list to one application's objects. Nothing is asked until the picker opens or the address names one.
export function useAppFilter<T extends FilterRow>(resource: string, options: BrowserList<T>): AppFilter<T>
export function useAppFilter(resource: string, options: ServerList): AppFilter<never>
export function useAppFilter<T extends FilterRow>(resource: string, options: BrowserList<T> | ServerList): AppFilter<T> {
  const { t } = useTranslation()
  const tr: Tr = useCallback((key, fallback, values) => t(key, { defaultValue: fallback, ...values }) as string, [t])
  const [params, setParams] = useSearchParams()
  const app = params.get('app') ?? ''
  const setApp = useCallback((next: string) => setParams((prev) => {
    const out = new URLSearchParams(prev)
    if (next) out.set('app', next)
    else out.delete('app')
    return out
  }, { replace: true }), [setParams])
  const clear = useCallback(() => setApp(''), [setApp])
  const { currentCluster: cluster } = useCluster()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const server = 'listKey' in options ? undefined : options
  const listed = 'listKey' in options ? options.rows : undefined
  const listHash = 'listKey' in options ? hashKey(options.listKey) : ''
  // a list the server filters counts two or more chosen namespaces by the server
  const several = server && server.namespaces.length > 1 ? [...server.namespaces].sort().join(',') : undefined
  const namespace = several || options.namespace === 'all' ? '' : options.namespace
  const key = useMemo(() => ['app-members', cluster, resource, namespace, several ?? ''], [cluster, resource, namespace, several])

  // on the one request of a pressed Refresh, never on the ones asked by themselves
  const refreshNext = useRef(false)
  const query = useQuery({
    queryKey: key,
    enabled: !!app || open,
    staleTime: STALE_MS,
    retry: false,
    queryFn: async ({ signal }): Promise<AppMembers> => {
      const refresh = refreshNext.current
      refreshNext.current = false
      const got = await untilRead<AppMembers | AppReading>(
        (again) => api.getAppMembers({ resource, namespace, namespaces: several, refresh: refresh && !again, signal }),
        (answer) => 'reading' in answer, signal)
      return got as AppMembers
    },
  })
  const members = query.data

  // what was learned by name since the answer on hand, and what was asked: of that answer only
  const source = members?.rows
  const learned = useRef<{ of: unknown; known: Map<string, Known>; asked: Set<string>; apps: Map<string, AppMember> }>(undefined)
  if (!learned.current || learned.current.of !== source) learned.current = { of: source, known: new Map(), asked: new Set(), apps: new Map() }
  // the asks of a Not read object are counted across answers; one timer for all that wait
  const retries = useRef<Retries<T>>(undefined)
  if (!retries.current || retries.current.of !== key) retries.current = { of: key, times: new Map(), waiting: new Map() }
  const [version, setVersion] = useState(0)
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set())

  const counting = !!members && !!listed && (!!app || open)
  const tally = useMemo<Tally<T> | undefined>(
    () => (counting ? tallyRows(listed!, app, members!, learned.current!.known) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version: what was learned lives in a ref
    [counting, listed, app, members, version])
  const rows = app && !server ? tally?.rows : listed

  const reader = useChangeReader([key])
  const latest = useRef<T[]>([])
  latest.current = tally?.unknown ?? []
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const askUnknown = useRef<() => void>(() => {})
  const gather = useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined
      askUnknown.current()
    }, GATHER_MS)
  }, [])

  // one request after another, each short enough for an address
  const askNames = async (asked: T[]) => {
    const at = learned.current!
    for (const names of nameChunks(asked.map(askedName))) {
      const chunk = asked.filter((r) => names.includes(askedName(r)))
      try {
        const got = await api.getAppMembers({ resource, namespace, names })
        if (learned.current !== at) return
        if ('reading' in got) {
          // not an ask of a Not read object yet: it waits its turn again
          for (const r of chunk) {
            at.asked.delete(identity(r))
            const times = retries.current!.times.get(identity(r))
            if (times) retries.current!.times.set(identity(r), times - 1)
          }
          setVersion((v) => v + 1)
          gather()
          continue
        }
        // named and not answered: the object is gone
        for (const r of chunk) at.known.set(rowId(r), answered(got, r) ?? { app: null, made: madeAt(r) })
        for (const a of got.apps) at.apps.set(a.key, a)
        setVersion((v) => v + 1)
      } catch {
        if (learned.current === at) setUnread((before) => new Set([...before, ...chunk.map(identity)]))
      }
    }
  }

  askUnknown.current = () => {
    const at = learned.current!
    const fresh = latest.current.filter((r) => !at.asked.has(identity(r)))
    // a hidden tab asks when it is looked at again
    if (fresh.length === 0 || !focusManager.isFocused()) return
    for (const r of fresh) at.asked.add(identity(r))
    // too many to name: the whole list is read again, no more often than a list reads itself
    if (fresh.length > MAX_NAMES) {
      reader.changed()
      return
    }
    void askNames(fresh)
  }
  useEffect(() => {
    if (tally?.unknown.some((r) => !learned.current!.asked.has(identity(r)))) gather()
  }, [tally, gather])
  useEffect(() => focusManager.subscribe(() => {
    if (!focusManager.isFocused()) return
    setVersion((v) => v + 1)
    if (latest.current.length > 0) gather()
  }), [gather])
  useEffect(() => {
    const waits = retries.current!
    return () => {
      clearTimeout(timer.current)
      timer.current = undefined
      clearTimeout(waits.timer)
      waits.timer = undefined
      waits.waiting.clear()
    }
  }, [key])

  // a new object answered Not read may be of an owner the server has yet to read: asked again, a few times, those
  // due together in one request
  const askDue = useRef<() => void>(() => {})
  const arm = useCallback(() => {
    const waits = retries.current!
    clearTimeout(waits.timer)
    waits.timer = undefined
    if (waits.waiting.size === 0) return
    const next = Math.min(...[...waits.waiting.values()].map((w) => w.when))
    waits.timer = setTimeout(() => askDue.current(), Math.max(0, next - Date.now()))
  }, [])
  askDue.current = () => {
    const waits = retries.current!
    // nothing asks once the filter is off and the picker closed, or the tab hidden: they are due again on the next draw
    if ((!app && !open) || !focusManager.isFocused()) {
      waits.waiting.clear()
      return
    }
    const listedNow = new Set((tally?.notRead ?? []).map(identity))
    const due: T[] = []
    for (const [id, wait] of waits.waiting) {
      if (wait.when > Date.now() + 1_000) continue
      waits.waiting.delete(id)
      if (!listedNow.has(id)) continue
      waits.times.set(id, (waits.times.get(id) ?? 0) + 1)
      due.push(wait.row)
    }
    arm()
    if (due.length > MAX_NAMES) reader.changed()
    else if (due.length > 0) void askNames(due)
  }
  useEffect(() => {
    const waits = retries.current!
    const now = Date.now()
    let added = false
    for (const row of tally?.notRead ?? []) {
      const id = identity(row)
      const times = waits.times.get(id) ?? 0
      const old = !ASKED_AT_ANY_AGE.includes(resource) && madeAt(row) < now / 1000 - YOUNG_SECONDS
      if (times >= ASK_NOT_READ_AFTER.length || waits.waiting.has(id) || old) continue
      waits.waiting.set(id, { row, when: now + ASK_NOT_READ_AFTER[times] })
      added = true
    }
    if (added) arm()
  })

  // the list read again as a whole (a watch resynced): a label changed on an object made before is seen only so
  const hadRows = useRef(false)
  hadRows.current = listed !== undefined
  const pressed = useRef(false)
  useEffect(() => {
    if (!app || !listHash) return
    return client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual || event.query.queryHash !== listHash) return
      // a pressed Refresh reads the applications itself
      if (hadRows.current && !pressed.current) void client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false })
    })
  }, [app, listHash, client, key])

  const serverSide = !!server
  const refresh = useCallback(async (list: () => Promise<unknown>) => {
    if (!app) return refreshAll([list()])
    setUnread(new Set())
    retries.current?.times.clear()
    const members = () => client.invalidateQueries({ queryKey: key, exact: true })
    // the server's own list takes refresh=1 itself; its applications are read once it has answered
    if (serverSide) {
      await list()
      await members()
      return
    }
    refreshNext.current = true
    pressed.current = true
    try {
      await refreshAll([members(), list()])
    } finally {
      pressed.current = false
    }
  }, [app, client, key, serverSide])

  const pick = useCallback((next: boolean) => {
    // the picker of a list the server filters shows the server's counts, read again when they are old
    if (next && serverSide && Date.now() - (client.getQueryState(key)?.dataUpdatedAt ?? Date.now()) > STALE_MS) {
      void client.invalidateQueries({ queryKey: key, exact: true })
    }
    setOpen(next)
  }, [serverSide, client, key])

  const choices = useMemo(() => {
    if (!members) return []
    const later = [...learned.current!.apps.values()].filter((a) => !members.apps.some((m) => m.key === a.key))
    const apps = [...members.apps, ...later]
    if (serverSide) return appOptions({ ...members, apps }, tr, app)
    if (!tally) return []
    return appOptions({
      apps: apps.map((a) => ({ ...a, count: tally.counts.get(a.key) ?? 0 })),
      none: tally.counts.get(NO_GROUP) ?? 0,
      not_read: tally.counts.get(NOT_READ) ?? 0,
    }, tr, app)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version: what was learned lives in a ref
  }, [members, tally, serverSide, app, tr, version])
  const label = app ? choices.find((o) => o.value === app)?.label ?? appWord(app, tr) : ''

  const error = !app ? null : server ? (isFilterFailure(server.failure) ? server.failure : null) : query.error
  const reading = !!app && (server ? server.reading : !members && !query.isError)
  const failed = !!error && (server ? !server.holding : !members)
  // a page the server read says nothing of the applications' own read having failed
  const told = error ?? (app && server?.holding ? query.error : null)
  const notRead = tally ? tally.unknown.filter((r) => unread.has(identity(r))).length : 0
  // objects left out of this list because whose they are could not be told
  const notTold = !app || app === NOT_READ || !members ? 0 : server ? members.not_read : tally?.counts.get(NOT_READ) ?? 0

  // of the chosen "Not read" list itself nothing is left out, but the chat is told how many are not read
  const leftOut = app && members ? (server ? members.not_read : tally?.counts.get(NOT_READ) ?? 0) + notRead : undefined
  // the rows stay, and the screen says the applications were not read
  const stale = !!told && !failed
  // "(none)" and "(not read)" are no application's name
  const appName = app && app !== NO_GROUP && app !== NOT_READ ? label : ''
  const ai = useMemo(() => ({
    filters: { app: app || undefined, app_name: appName || undefined },
    data: {
      ...(leftOut === undefined ? {} : { application_not_read: leftOut }),
      ...(stale ? { applications_read_failed: true as const } : {}),
    },
  }), [app, appName, leftOut, stale])

  const picker = (
    <AppPicker options={choices} value={app} valueLabel={label} open={open} onOpenChange={pick} onChange={setApp}
      reading={open && !members && !query.isError} problem={query.isError ? failureWords(query.error, tr) : undefined} />
  )
  const noMark = app === NO_GROUP && (server ? server.holding && !!server.total : !!rows?.length)
  // no element when there is nothing to say: the page's gap would show under the row
  const notes = !(reading || told || noMark || notTold > 0 || notRead > 0) ? null : (
    <div className="shrink-0 space-y-2">
      {reading && <p role="status" data-testid="app-filter-reading" className="text-sm text-fg-neutral-muted">{tr('applications.filter.reading', 'Reading applications…')}</p>}
      {!!told && (
        <Callout tone="warning" role="status" data-testid="app-filter-failure">
          <p>{failureWords(told, tr)}</p>
          <LinkButton onClick={clear} data-testid="app-filter-clear">{tr('applications.filter.clear', 'Clear the application filter')}</LinkButton>
        </Callout>
      )}
      {noMark && <p data-testid="app-filter-no-mark" className="text-sm text-fg-neutral-muted">{tr('applications.filter.noMark', 'No application mark was found on these objects. They may still be in use.')}</p>}
      {notTold > 0 && <p role="status" data-testid="app-filter-not-told" className="text-sm text-fg-warning-contrast">{tr('applications.filter.notTold', 'The application of {{count}} objects could not be told. They are not in this list.', { count: notTold })}</p>}
      {notRead > 0 && <p role="status" data-testid="app-filter-unread" className="text-sm text-fg-warning-contrast">{tr('applications.filter.unread', 'Objects whose application could not be read: {{count}}. Use Refresh.', { count: notRead })}</p>}
    </div>
  )

  return { app, ai, rows, reading, failed, clear, refresh, picker, notes }
}

// each failure in its own words: none of them is an empty list
export function failureWords(error: unknown, tr: Tr): string {
  const code = codeOf(error)
  if (code === 'app_filter_busy') return tr('applications.filter.busy', 'The application filter is busy. Try again in a minute.')
  if (code === 'too_many_objects') return tr('applications.filter.tooMany', 'There are too many objects to filter by application.')
  if (code === STILL_READING) return tr('applications.filter.slow', 'Reading applications is taking too long. Use Refresh.')
  const failure = classifyReadFailure(error)
  return failure.refused
    ? tr('applications.filter.refused', 'You do not have permission to filter by application: {{reason}}', { reason: failure.reason })
    : tr('applications.filter.failed', 'Could not read the applications: {{reason}}', { reason: failure.reason })
}
