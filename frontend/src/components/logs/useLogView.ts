import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/services/api'
import { getCurrentClusterID } from '@/services/clusterRef'
import { refusalInTheirLanguage, refusedInTheirLanguage } from '@/utils/clusterRefused'
import { SESSION_ENDED_EVENT } from '@/services/auth'
import { liveSessionEndText } from '@/utils/liveSessionEnd'
import { STREAM_LIMIT_EVENT, followLimitText } from '@/utils/serverShutdown'
import { failureText } from '@/utils/failureText'
import { formatTime } from '@/utils/time'
import { resumeSeconds, resumeTail, startOver, timesOf, unsettled, type LogKeep } from './logKeep'
import { LOG_BATCH_MS, LineDedup, addRows, clearRows, emptyStore, resumeRows, type LogRow, type RowStore } from './logRows'
import { parseMerged, parsePodEnd, parsePods, parseRefusal, parseSingle, streamUrl, type PodEnd } from './logStream'

export type LogMode = 'follow' | 'once'

export interface LogViewInput {
  namespace: string
  pod?: string
  workload?: { kind: string; name: string }
  container: string
  mode: LogMode
  /** The container before its last restart (a one-time read). */
  previous: boolean
  tailLines: number
  sinceSeconds: number
  /** The pods of a workload the person chose; none = the server's choice. */
  pods?: string[]
  /** Nothing is read or opened while false. */
  enabled: boolean
  /** Counts up to read a one-time log again, or open a followed one again. */
  again: number
  /** Words for the view's own notes. */
  tr: (key: string, fallback: string, opts?: Record<string, unknown>) => string
  /** The cluster of the window the view is in; without one, the cluster on screen. */
  clusterId?: string
  /** Where a Dock window holds the lines while the view is not drawn. The same object for the window's life. */
  keep?: LogKeep
}

export type LogPhase = 'idle' | 'reading' | 'open' | 'ended' | 'failed' | 'refused'

export interface LogView {
  store: RowStore
  phase: LogPhase
  /** Why a read failed, or what the server refused (its own words). */
  reason: string | null
  /** The pods of a merged log by index, and how many pods the workload has. */
  podNames: string[]
  total: number
  /** Every pod of the workload by name (as far as the server lists them), to choose from. */
  allPods: string[]
  /** How each pod's reading ended, by its name (a pod that failed says why). */
  podEnds: Record<string, PodEnd>
  /** The pods among them that the server looks for again for some minutes. */
  looking: string[]
  /** Why the stream stopped on its own (session ended, a cap), told under the lines. */
  stopped: string | null
  /** What the log says of its end when it ended on its own (the container finished): a fact, not a failure. */
  note: string | null
  /** A followed log that has not opened for a while, where the browser's six connections to the address may be why. */
  waiting: boolean
  paused: boolean
  pause: () => void
  resume: () => void
  clear: () => void
}

const CUT = 'The connection was cut and picked up again. Lines of a pod that was more than 5 seconds behind may be missing here.'
// under the 30 s a resumed read reaches back past the last line
const LATE_OPEN_MS = 20_000
const OPEN_WAIT_MS = 10_000

// over HTTP/1.1 a browser holds six connections to one address, and each followed log keeps one
const fewConnections = () => (globalThis.performance?.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.nextHopProtocol === 'http/1.1'

/**
 * One log view's lines: a followed log (one EventSource of one pod's, or of a workload's pods merged) or a one-time read.
 * It opens only while `enabled`, closes on a change of anything it reads or when the screen goes, and holds the lines
 * apart while paused. Lines are put on the screen once in LOG_BATCH_MS. Nothing here asks again by itself: a dropped
 * connection is the browser's EventSource to open again, which the view says.
 */
export function useLogView(input: LogViewInput): LogView {
  const { keep } = input
  const [store, setStore] = useState<RowStore>(() => keep?.store ?? emptyStore())
  // with a keep its store is the one: an update made after the view has gone would not run, and the line would be lost
  // while the dedup counts it as had
  const update = useCallback(
    (fn: (s: RowStore) => RowStore) => {
      if (!keep) {
        setStore(fn)
        return
      }
      keep.store = fn(keep.store)
      setStore(keep.store)
    },
    [keep],
  )
  const [phase, setPhase] = useState<LogPhase>('idle')
  const [reason, setReason] = useState<string | null>(null)
  const [podNames, setPodNames] = useState<string[]>([])
  const [total, setTotal] = useState(0)
  const [allPods, setAllPods] = useState<string[]>([])
  const [podEnds, setPodEnds] = useState<Record<string, PodEnd>>({})
  const [looking, setLooking] = useState<string[]>([])
  const [stopped, setStopped] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [paused, setPausedState] = useState(false)
  const pausedRef = useRef(false)
  const trRef = useRef(input.tr)
  useEffect(() => {
    trRef.current = input.tr
  })

  const setPaused = useCallback((v: boolean) => {
    pausedRef.current = v
    setPausedState(v)
  }, [])
  const pause = useCallback(() => setPaused(true), [setPaused])
  const resume = useCallback(() => {
    setPaused(false)
    update((s) => resumeRows(s))
  }, [setPaused, update])
  const clear = useCallback(() => update((s) => clearRows(s)), [update])

  const { namespace, pod, workload, container, mode, previous, tailLines, sinceSeconds, enabled, again, clusterId } = input
  const podsKey = (input.pods ?? []).join(',')
  const workloadKey = workload ? `${workload.kind}/${workload.name}` : ''
  // a kept log opened too long after its address was made is asked for once more, with the range worked out again
  const [reopen, setReopen] = useState(0)
  const reopened = useRef(false)
  // what that second asking has still to say: a connection cut since is not the window having been away
  const carried = useRef<{ from: number | null; note: string | null } | null>(null)

  useEffect(() => {
    setStore(emptyStore())
    setPodEnds({})
    setLooking([])
    setStopped(null)
    setNote(null)
    setWaiting(false)
    setReason(null)
    setPodNames(pod ? [pod] : [])
    setTotal(pod ? 1 : 0)
    if (!podsKey) setAllPods([])
    setPaused(false)
    if (!enabled || !container || (!pod && !workload)) {
      setPhase('idle')
      return
    }
    // the same read as the lines kept were made with goes on from them, anything else starts over
    let since: number | null = null
    if (keep) {
      // `again` reads a one-time log again (Refresh); a followed one keeps its lines and goes on (Follow again)
      const key = JSON.stringify([namespace, pod ?? '', workloadKey, container, mode, previous, tailLines, sinceSeconds, mode === 'once' ? again : 0])
      // Follow again may drop chosen pods that are gone, and their lines stay; choosing other pods starts over
      const same = keep.key === key && (keep.podsKey === podsKey || keep.podsAgain !== again)
      if (same && mode === 'once' && keep.read) {
        setStore(keep.store)
        setPhase('ended')
        return
      }
      since = same && mode === 'follow' ? resumeSeconds(keep, Date.now()) : null
      if (since === null) startOver(keep, key)
      keep.podsKey = podsKey
      keep.podsAgain = again
      setStore(keep.store)
    }
    setPhase('reading')

    let timer: ReturnType<typeof setTimeout> | null = null
    let buffered: Array<Omit<LogRow, 'key'>> = []
    // `clearReason` is false at the end: what the stream said of why it stopped (a line over 1 MiB) is what the screen keeps
    const flush = (clearReason = true) => {
      timer = null
      if (buffered.length === 0) return
      const add = buffered
      buffered = []
      update((s) => addRows(s, add, pausedRef.current))
      // the log has lines now: what it said of a start that failed is no longer what the screen is about
      if (clearReason) setReason(null)
    }
    const hold = (line: Omit<LogRow, 'key'>) => {
      buffered.push(line)
      if (!timer) timer = setTimeout(flush, LOG_BATCH_MS)
    }

    if (mode === 'once' && pod) {
      let cancelled = false
      void api
        .getPodLogs(namespace, pod, container, tailLines, previous, { sinceSeconds: sinceSeconds || undefined, timestamps: true, ...(clusterId ? { cluster: clusterId } : {}) })
        .then((text) => {
          if (cancelled) return
          const lines = text.split('\n')
          if (lines[lines.length - 1] === '') lines.pop()
          update((s) => addRows(s, lines.map((l) => ({ ...parseSingle(l), name: pod })), false))
          if (keep) keep.read = true
          setPhase('ended')
        })
        .catch((err: unknown) => {
          if (cancelled) return
          setReason(failureText(err))
          setPhase('failed')
        })
      return () => {
        cancelled = true
      }
    }

    const names: string[] = pod ? [pod] : []
    const dedup = keep?.dedup ?? new LineDedup()
    const merged = !!workload
    if (since !== null) dedup.resumed()
    // said before the first new line of a window drawn again; Follow again was never away
    const carry = carried.current
    carried.current = null
    let awaySince = since !== null && keep?.again === again ? (carry ? carry.from : keep.closedAt) : null
    let resumeNote = since !== null ? carry?.note ?? null : null
    // the times to go back to if this connection closes while it may still be sending what was missed
    let before = since !== null && keep ? timesOf(keep) : null
    const madeAt = Date.now()
    // the server has said the log is over: nothing is left to send; or that it could not be read: what was missed was not sent
    let done = false
    let notRead = false
    // this EventSource has had a line: opened again by the browser it goes on after it, else from its address's range
    let got = false
    const perPod = since !== null ? resumeTail(merged, tailLines, keep?.pods ?? 0) : tailLines
    let opened = false
    const url = streamUrl({
      namespace,
      pod,
      workload,
      container,
      tailLines: perPod,
      // the period chosen is what a first read covers, not what was missed since
      sinceSeconds: since ?? sinceSeconds,
      pods: podsKey ? podsKey.split(',') : undefined,
      clusterId: clusterId ?? (getCurrentClusterID() || undefined),
    })
    const es = new EventSource(url, { withCredentials: true })
    let dropped = false
    // A merged stream was cut and came back: the note goes in before the first new line, never for one that brings none.
    // One pod's stream goes on right after its last line, so nothing is missing and nothing is said.
    let cutPending = false
    const unopened = fewConnections() ? setTimeout(() => setWaiting(true), OPEN_WAIT_MS) : null
    const heard = () => {
      if (unopened) clearTimeout(unopened)
      setWaiting(false)
    }
    // The server numbers its pods again on each connection: the first list after one starts the names over.
    let renumber = false

    es.onopen = () => {
      heard()
      if (since !== null && !got && !reopened.current && Date.now() - madeAt > LATE_OPEN_MS) {
        reopened.current = true
        carried.current = { from: awaySince, note: resumeNote }
        es.close()
        setReopen((n) => n + 1)
        return
      }
      reopened.current = false
      setPhase('open')
      if (keep) {
        opened = true
        keep.openedAt = Date.now()
      }
      if (awaySince !== null) {
        const values = { from: formatTime(awaySince), to: formatTime(Date.now()), max: perPod.toLocaleString() }
        awaySince = null
        resumeNote = `» ${trRef.current('dock.logResumed', 'Not shown {{from}} – {{to}}. Lines from that time are read again, up to {{max}} for each pod. Lines of a container that restarted are in Previous container.', values)}`
      }
      if (dropped) {
        dropped = false
        cutPending = merged
        renumber = true
        dedup.reconnected()
      }
    }
    es.onmessage = (e) => {
      const line = merged ? parseMerged(e.data) : parseSingle(e.data)
      if (!line) return
      got = true
      if (keep) {
        keep.again = again
        keep.lastLineAt = Date.now()
      }
      const name = names[line.pod] ?? `#${line.pod}`
      if (!dedup.accept(name, line.stamp, line.text)) return
      if (resumeNote) {
        hold({ pod: -1, name: '', stamp: '-', text: resumeNote })
        resumeNote = null
      }
      if (cutPending) {
        cutPending = false
        hold({ pod: -1, name: '', stamp: '-', text: `» ${trRef.current('logs.cut', CUT)}` })
      }
      hold({ ...line, name })
    }
    es.addEventListener('pods', (e) => {
      const p = parsePods((e as MessageEvent).data)
      if (!p) return
      if (renumber) {
        renumber = false
        names.length = 0
        if (pod) names[0] = pod
        // what was told of a pod that is listed again is told again by the server if it still holds; the others stay
        const listed = new Set(p.pods.map((x) => x.name))
        setPodEnds((prev) => Object.fromEntries(Object.entries(prev).filter(([n]) => !listed.has(n))))
      }
      for (const x of p.pods) names[x.i] = x.name
      if (keep) keep.pods = new Set(p.pods.map((x) => x.name)).size
      // a pod listed again under a later number came back under its name: what was told of its run that ended is not told
      // of the new one. Its earlier numbers stay in the list, and say nothing new of it
      setPodEnds((prev) => Object.fromEntries(Object.entries(prev).filter(([n, e]) => !p.pods.some((x) => x.name === n && x.i > e.i))))
      setPodNames(names.slice())
      setTotal(p.total)
      setLooking(p.looking ?? [])
      if (p.all) setAllPods(p.all)
    })
    es.addEventListener('pod', (e) => {
      const end = parsePodEnd((e as MessageEvent).data)
      if (!end) return
      const name = names[end.i] ?? `#${end.i}`
      setPodEnds((prev) => (end.state === 'open' ? Object.fromEntries(Object.entries(prev).filter(([n]) => n !== name)) : { ...prev, [name]: end }))
    })
    es.addEventListener('refused', (e) => {
      es.close()
      const r = parseRefusal((e as MessageEvent).data)
      setReason(r ? refusedInTheirLanguage(r, clusterId ?? getCurrentClusterID()) : trRef.current('logs.refusedUnknown', 'The pods could not be listed.'))
      setPhase('refused')
    })
    // The server says the log ended on its own (the container finished, or no pod is followed any more): said once, and
    // the stream is not opened again, which a browser does by itself with a stream that closes with no word.
    es.addEventListener('finish', (e) => {
      es.close()
      flush(false)
      // a log that stopped at a line over 1 MiB, or could not be read, said why in an error event: the container did not
      // stop writing
      const why = String((e as MessageEvent).data ?? '')
      notRead = why.includes('not_read')
      done = !notRead
      if (!why.includes('line_too_long') && !why.includes('not_read')) setNote(merged ? trRef.current('logs.endedAll', 'No pod is followed any more.') : trRef.current('logs.ended', 'The log ended: this run of the container is over. If it starts again, press Follow again.'))
      setPhase((p) => (p === 'open' || p === 'reading' ? 'ended' : p))
    })
    // A dropped connection is the browser's to open again; a closed one is a permanent failure.
    es.addEventListener('error', (e) => {
      heard()
      const data = (e as MessageEvent).data
      if (data) {
        // a named error event the server wrote when it could not start
        setReason(refusalInTheirLanguage(String(data), clusterId ?? getCurrentClusterID()))
        return
      }
      if (es.readyState === EventSource.CLOSED) {
        setPhase('failed')
        setReason((r) => r ?? trRef.current('clusterView.logs.streamError', 'Could not stream the logs. Open them again.'))
      } else {
        if (keep && opened && !dropped) {
          keep.closedAt = Date.now()
          if (!unsettled(keep)) before = timesOf(keep)
        }
        dropped = true
      }
    })
    es.addEventListener(SESSION_ENDED_EVENT, (e) => {
      es.close()
      setStopped(liveSessionEndText(trRef.current, (e as MessageEvent).data))
      setPhase('ended')
    })
    es.addEventListener(STREAM_LIMIT_EVENT, (e) => {
      es.close()
      setStopped(followLimitText(trRef.current, (e as MessageEvent).data))
      setPhase('ended')
    })

    return () => {
      es.close()
      if (timer) clearTimeout(timer)
      if (unopened) clearTimeout(unopened)
      if (keep) {
        // the lines on their way and those held apart while paused stay with the window: the dedup has them as had
        keep.store = resumeRows(addRows(keep.store, buffered, pausedRef.current))
        if (done || (notRead && !before)) keep.openedAt = null
        if (opened && !dropped) keep.closedAt = Date.now()
        if (before && (notRead || unsettled(keep))) Object.assign(keep, before)
      }
      buffered = []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `input.tr` is read through a ref, so a language change does not reopen the stream
  }, [enabled, namespace, pod, workloadKey, container, mode, previous, tailLines, sinceSeconds, podsKey, again, clusterId, keep, setPaused, update, reopen])

  return { store, phase, reason, podNames, total, allPods, podEnds, looking, stopped, note, waiting, paused, pause, resume, clear }
}
