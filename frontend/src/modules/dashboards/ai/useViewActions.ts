import { useCallback, useRef, useState } from 'react'

import { uiLang } from '@/utils/uiLang'
import type { AssistAnswer, ScreenAction } from './assist'
import type { ClusterName } from './facts'
import { postAssist, serverNotices, type Notice } from './postAssist'
import { applyViewActions, changesOf, mergeRecord, NO_RECORD, stillAI, undoOf, viewBody, type AiRecord, type ViewChange, type ViewScreen } from './viewActions'
import type { ViewWrite } from './viewParams'

// The AI help on the dashboard's view that changes what the person sees: filters put on and taken off, and variables picked. One press is one
// request (never on its own); its checked actions are written to the view's address in one go, and one undo puts back what is
// still as they left it. Nothing is saved: the filters and choices live in the address.

export interface ViewActionsInput {
  cluster: string
  dashboardId: string
  time: { from: string; to: string }
  // the view as it stands now (read again when the answer comes: the person may have changed it while it was awaited)
  screen: ViewScreen
  // the one write of the address: the page makes it one navigation, so a filter and a variable (or two variables) land together
  apply: (write: ViewWrite) => void
  // the zone the view draws times in, and the clusters' names (only those the words hold are sent)
  timeZone?: string
  clusters?: readonly ClusterName[]
  // the variables a change of one moves
  moves?: (name: string) => string[]
  // the variables' lists are being read: nothing is asked from the lists of before
  loading?: boolean
}

export interface ViewActions {
  busy: boolean
  failure: string
  // the model's sentence of the last answer
  say: string
  usage: AssistAnswer['usage']
  model: string
  // what the last answer did not apply (the checks refused it, or the person changed that variable meanwhile), and whether the answer was no readable object
  refused: number
  unreadable: boolean
  // what the server's code saw of the last answer (a list it was given only a part of, an answer cut)
  notices: Notice[]
  // what the last undo left because the person changed it since, and the filters it had no room to put back
  kept: number
  full: number
  // the variables the last answer left alone, as another one it changed moves them
  moved: number
  // what the AI changed and is still as it left it
  changes: ViewChange[]
  run: (text: string) => Promise<void>
  undo: () => void
}

const detailOf = (err: unknown): string => {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail ? detail : e?.message || 'failed'
}

const valueOf = (screen: ViewScreen, name: string): string => (screen.targets.find((t) => t.name === name)?.value ?? []).join('\n')

export function useViewActions(input: ViewActionsInput): ViewActions {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [say, setSay] = useState('')
  const [usage, setUsage] = useState<AssistAnswer['usage']>(undefined)
  const [model, setModel] = useState('')
  const [refused, setRefused] = useState(0)
  const [unreadable, setUnreadable] = useState(false)
  const [kept, setKept] = useState(0)
  const [full, setFull] = useState(0)
  const [moved, setMoved] = useState(0)
  const [notices, setNotices] = useState<Notice[]>([])
  const [record, setRecord] = useState<AiRecord>(NO_RECORD)
  const recordRef = useRef<AiRecord>(NO_RECORD)
  const latest = useRef(input)
  latest.current = input
  const running = useRef(false)

  const run = useCallback(async (text: string) => {
    if (running.current || latest.current.loading) return
    running.current = true
    setBusy(true)
    setFailure('')
    setSay('')
    setRefused(0)
    setKept(0)
    setFull(0)
    setMoved(0)
    setUnreadable(false)
    setNotices([])
    try {
      const asked = latest.current
      const askedScreen = asked.screen
      const body = viewBody({ text, screen: askedScreen, dashboardId: asked.dashboardId, time: asked.time, lang: uiLang(), timeZone: asked.timeZone, cluster: asked.cluster, clusters: asked.clusters })
      const data = await postAssist(body, { cluster: asked.cluster })
      setUsage(data.usage)
      setModel(data.model ?? '')
      if (data.invalid) { setUnreadable(true); return }
      setSay(data.say ?? '')
      setNotices(serverNotices(data))
      const now = latest.current
      // a variable the person changed while the answer was awaited is theirs: no action of this answer overwrites it
      const edited = new Set(askedScreen.targets.filter((t) => valueOf(askedScreen, t.name) !== valueOf(now.screen, t.name)).map((t) => t.name))
      const r = applyViewActions(now.screen, (data.actions ?? []) as ScreenAction[], { skip: edited, asked: askedScreen, moves: now.moves })
      const byParent = r.refused.filter((x) => x.reason === 'moved_by_parent').length
      setMoved(byParent)
      setRefused(r.refused.length - byParent + (data.dropped?.length ?? 0))
      if (r.changes.length === 0) return
      // what is still the AI's before this answer: a value the person put since is what an undo goes back to
      const prior = stillAI(recordRef.current, now.screen)
      // one write for the whole answer
      now.apply({ ...(r.added.length > 0 || r.removed.length > 0 ? { filters: r.filters } : {}), ...(r.variables.length > 0 ? { variables: Object.fromEntries(r.variables.map((v) => [v.name, v.after])) } : {}) })
      recordRef.current = mergeRecord(prior, r)
      setRecord(recordRef.current)
    } catch (err) {
      setFailure(detailOf(err))
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [])

  // one undo, in one write: what is still as the AI left it goes back, what the person changed since stays and is counted
  const undo = useCallback(() => {
    const now = latest.current
    const u = undoOf(recordRef.current, now.screen)
    if (u.write) now.apply(u.write)
    setKept(u.kept)
    setFull(u.full ?? 0)
    recordRef.current = NO_RECORD
    setRecord(NO_RECORD)
  }, [])

  // what is listed is what is still the AI's: an entry the person changed by hand is dropped from the list (read at each render)
  const changes = changesOf(stillAI(record, input.screen))
  return { busy, failure, say, usage, model, refused, unreadable, notices, kept, full, moved, changes, run, undo }
}
