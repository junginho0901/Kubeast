import { useCallback, useEffect, useRef, useState } from 'react'

import { uiLang } from '@/utils/uiLang'
import type { AssistAnswer, ScreenAction } from './assist'
import type { ClusterName, FactList } from './facts'
import { lookFor, lookNotices, type Looked, type NameRead, type Wanted } from './lookFor'
import type { ShownNotice } from './Notices'
import { postAssist, serverNotices } from './postAssist'
import { applyViewActions, changesOf, mergeRecord, NO_RECORD, screenWith, stillAI, undoOf, viewBody, type AiRecord, type ViewChange, type ViewScreen } from './viewActions'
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
  // the names of a cut variable's list in its store that hold a word
  // (undefined: that variable's store cannot be searched)
  search?: (name: string, word: string) => Promise<NameRead> | undefined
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
  notices: ShownNotice[]
  // what the last undo left because the person changed it since, and the filters it had no room to put back
  kept: number
  full: number
  // the last answer was not applied: the variables were still being read after the wait
  late: boolean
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

// how long an answer waits for the variables being read: 200 looks of 50 ms
const WAITS = 200
const WAIT_MS = 50

const choicesOf = (screen: ViewScreen): string => JSON.stringify(screen.targets.map((t) => [t.name, t.options]))

// the choices of a variable the request did not carry that hold the word: the screen's own first, then the store's when its list is a part
// `unread` takes the words nothing was read for.
const namesOf = (sent: { name: string; options: string[] }[], screen: ViewScreen, search: ViewActionsInput['search'], unread: Set<Wanted>) => async (w: Wanted): Promise<NameRead> => {
  const name = w.list.slice('variable:'.length)
  const target = screen.targets.find((t) => t.name === name)
  const had = new Set(sent.find((v) => v.name === name)?.options)
  const word = w.word.toLowerCase()
  const held = (target?.options ?? []).filter((o) => !had.has(o) && o.toLowerCase().includes(word))
  if (!target?.cut || !search) return { names: held }
  const read = await search(name, w.word)
  if (!read) {
    if (held.length === 0) unread.add(w)
    return { names: held }
  }
  return { ...read, names: [...held, ...read.names.filter((n) => !had.has(n))] }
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
  const [late, setLate] = useState(false)
  const [notices, setNotices] = useState<ShownNotice[]>([])
  const [record, setRecord] = useState<AiRecord>(NO_RECORD)
  const recordRef = useRef<AiRecord>(NO_RECORD)
  const latest = useRef(input)
  latest.current = input
  const running = useRef(false)
  // the person left the view: an answer that comes then writes no address, which would take them back
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => { gone.current = true }
  }, [])

  const again = useRef<(text: string, looked?: Looked) => Promise<void>>(async () => {})
  // `looked`: the names a look gave, which this press carries
  const run = useCallback(async (text: string, looked?: Looked) => {
    if (running.current || latest.current.loading) return
    running.current = true
    setBusy(true)
    setFailure('')
    setSay('')
    setRefused(0)
    setKept(0)
    setFull(0)
    setMoved(0)
    setLate(false)
    setUnreadable(false)
    setNotices([])
    try {
      const asked = latest.current
      const askedScreen = asked.screen
      const body = viewBody({ text, screen: askedScreen, dashboardId: asked.dashboardId, time: asked.time, lang: uiLang(), timeZone: asked.timeZone, cluster: asked.cluster, clusters: asked.clusters, looked })
      const data = await postAssist(body, { cluster: asked.cluster })
      setUsage(data.usage)
      setModel(data.model ?? '')
      if (data.invalid) { setUnreadable(true); return }
      setSay(data.say ?? '')
      // "only a part of the store's names was read" is said of the store's cut alone, not of the screen's own
      const cutInStore = askedScreen.targets.some((t) => t.cut)
      let said: ShownNotice[] = serverNotices(data).map((n) => (n.id === 'list_cut' && !cutInStore ? { ...n, id: 'list_part' } : n))
      setNotices(said)
      // while the variables are read again the screen holds the lists and values of before, a value the person just picked
      // not among them: the answer is applied to what is read
      for (let i = 0; latest.current.loading && i < WAITS; i++) await new Promise((r) => setTimeout(r, WAIT_MS))
      if (gone.current) return
      if (latest.current.loading) {
        // nothing of the answer goes in: its sentence may say something did
        if ((data.actions?.length ?? 0) + (data.dropped?.length ?? 0) > 0) setSay('')
        setLate(true)
        return
      }
      const now = latest.current
      // a variable the person changed while the answer was awaited is theirs: no action of this answer overwrites it
      const edited = new Set(askedScreen.targets.filter((t) => valueOf(askedScreen, t.name) !== valueOf(now.screen, t.name)).map((t) => t.name))
      const r = applyViewActions(screenWith(now.screen, looked), (data.actions ?? []) as ScreenAction[], { skip: edited, asked: askedScreen, moves: now.moves })
      const byParent = r.refused.filter((x) => x.reason === 'moved_by_parent').length
      setMoved(byParent)
      setRefused(r.refused.length - byParent + (data.dropped?.length ?? 0))
      // the sentence of an answer none of whose changes went in may say one did: it is not shown, here or by the server
      // the same of an answer only part of which went in
      if (r.refused.length - byParent + (data.dropped?.length ?? 0) > 0 || (r.changes.length === 0 && byParent > 0)) {
        setSay('')
        const id = r.changes.length === 0 ? 'nothing_changed' : 'part_dropped'
        if (!said.some((n) => n.id === id)) {
          said = [...said, { id }]
          setNotices(said)
        }
      }
      // the model asks for more names of a cut list: they are read now, and asking again is the person's press
      const offer = async () => {
        const at = latest.current.screen
        const unread = new Set<Wanted>()
        const looks = await lookFor(data.look_for, (body.facts.lists ?? []) as FactList[], namesOf(body.view.variables, at, now.search, unread))
        const found = { ...looks, wanted: looks.wanted.filter((w) => !unread.has(w)) }
        // names found among other choices than the ones on the screen at the press are not sent with it
        const choices = choicesOf(at)
        const offered = lookNotices(found).map((n): ShownNotice => (
          n.id.startsWith('names_found') ? { ...n, action: { id: 'askNames', run: () => void again.current(text, choicesOf(latest.current.screen) === choices ? found : undefined) } } : n
        ))
        // an answer that proposed nothing and asks for no names, whatever its sentence says it did or will do
        const idle = offered.length === 0 && (data.actions?.length ?? 0) + (data.dropped?.length ?? 0) === 0
        const after: ShownNotice[] = idle ? [{ id: 'nothing_done' }] : offered
        setNotices([...said, ...after.filter((n) => !said.some((s) => s.id === n.id))])
      }
      if (r.changes.length === 0) {
        await offer()
        return
      }
      // what is still the AI's before this answer: a value the person put since is what an undo goes back to
      const prior = stillAI(recordRef.current, now.screen)
      // one write for the whole answer
      now.apply({ ...(r.added.length > 0 || r.removed.length > 0 ? { filters: r.filters } : {}), ...(r.variables.length > 0 ? { variables: Object.fromEntries(r.variables.map((v) => [v.name, v.after])) } : {}) })
      recordRef.current = mergeRecord(prior, r)
      setRecord(recordRef.current)
      await offer()
    } catch (err) {
      setFailure(detailOf(err))
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [])

  again.current = run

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
  return { busy, failure, say, usage, model, refused, unreadable, notices, kept, full, late, moved, changes, run, undo }
}
