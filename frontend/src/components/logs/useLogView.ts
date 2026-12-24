import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/services/api'
import { getCurrentClusterID } from '@/services/clusterRef'
import { SESSION_ENDED_EVENT } from '@/services/auth'
import { liveSessionEndText } from '@/utils/liveSessionEnd'
import { STREAM_LIMIT_EVENT, followLimitText } from '@/utils/serverShutdown'
import { failureText } from '@/utils/failureText'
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
  tr: (key: string, fallback: string) => string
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
  paused: boolean
  pause: () => void
  resume: () => void
  clear: () => void
}

const CUT = 'The connection was cut and picked up again. Lines of a pod that was more than 5 seconds behind may be missing here.'

/**
 * One log view's lines: a followed log (one EventSource of one pod's, or of a workload's pods merged) or a one-time read.
 * It opens only while `enabled`, closes on a change of anything it reads or when the screen goes, and holds the lines
 * apart while paused. Lines are put on the screen once in LOG_BATCH_MS. Nothing here asks again by itself: a dropped
 * connection is the browser's EventSource to open again, which the view says.
 */
export function useLogView(input: LogViewInput): LogView {
  const [store, setStore] = useState<RowStore>(emptyStore)
  const [phase, setPhase] = useState<LogPhase>('idle')
  const [reason, setReason] = useState<string | null>(null)
  const [podNames, setPodNames] = useState<string[]>([])
  const [total, setTotal] = useState(0)
  const [allPods, setAllPods] = useState<string[]>([])
  const [podEnds, setPodEnds] = useState<Record<string, PodEnd>>({})
  const [looking, setLooking] = useState<string[]>([])
  const [stopped, setStopped] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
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
    setStore((s) => resumeRows(s))
  }, [setPaused])
  const clear = useCallback(() => setStore((s) => clearRows(s)), [])

  const { namespace, pod, workload, container, mode, previous, tailLines, sinceSeconds, enabled, again } = input
  const podsKey = (input.pods ?? []).join(',')
  const workloadKey = workload ? `${workload.kind}/${workload.name}` : ''

  useEffect(() => {
    setStore(emptyStore())
    setPodEnds({})
    setLooking([])
    setStopped(null)
    setNote(null)
    setReason(null)
    setPodNames(pod ? [pod] : [])
    setTotal(pod ? 1 : 0)
    if (!podsKey) setAllPods([])
    setPaused(false)
    if (!enabled || !container || (!pod && !workload)) {
      setPhase('idle')
      return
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
      setStore((s) => addRows(s, add, pausedRef.current))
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
        .getPodLogs(namespace, pod, container, tailLines, previous, { sinceSeconds: sinceSeconds || undefined, timestamps: true })
        .then((text) => {
          if (cancelled) return
          const lines = text.split('\n')
          if (lines[lines.length - 1] === '') lines.pop()
          setStore((s) => addRows(s, lines.map((l) => ({ ...parseSingle(l), name: pod })), false))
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
    const dedup = new LineDedup()
    const merged = !!workload
    const url = streamUrl({
      namespace,
      pod,
      workload,
      container,
      tailLines,
      sinceSeconds,
      pods: podsKey ? podsKey.split(',') : undefined,
      clusterId: getCurrentClusterID() || undefined,
    })
    const es = new EventSource(url, { withCredentials: true })
    let dropped = false
    // A merged stream was cut and came back: the note goes in before the first new line, never for one that brings none.
    // One pod's stream goes on right after its last line, so nothing is missing and nothing is said.
    let cutPending = false
    // The server numbers its pods again on each connection: the first list after one starts the names over.
    let renumber = false

    es.onopen = () => {
      setPhase('open')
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
      const name = names[line.pod] ?? `#${line.pod}`
      if (!dedup.accept(name, line.stamp, line.text)) return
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
      setReason(r ? r.reason : trRef.current('logs.refusedUnknown', 'The pods could not be listed.'))
      setPhase('refused')
    })
    // The server says the log ended on its own (the container finished, or no pod is followed any more): said once, and
    // the stream is not opened again, which a browser does by itself with a stream that closes with no word.
    es.addEventListener('finish', (e) => {
      es.close()
      flush(false)
      // a log that stopped at a line over 1 MiB said why in an error event: the container did not stop writing
      const tooLong = String((e as MessageEvent).data ?? '').includes('line_too_long')
      if (!tooLong) setNote(merged ? trRef.current('logs.endedAll', 'No pod is followed any more.') : trRef.current('logs.ended', 'The log ended: the container writes no more.'))
      setPhase((p) => (p === 'open' || p === 'reading' ? 'ended' : p))
    })
    // A dropped connection is the browser's to open again; a closed one is a permanent failure.
    es.addEventListener('error', (e) => {
      const data = (e as MessageEvent).data
      if (data) {
        // a named error event the server wrote when it could not start
        setReason(String(data))
        return
      }
      if (es.readyState === EventSource.CLOSED) {
        setPhase('failed')
        setReason((r) => r ?? trRef.current('clusterView.logs.streamError', 'Could not stream the logs. Open them again.'))
      } else {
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
      buffered = []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `input.tr` is read through a ref, so a language change does not reopen the stream
  }, [enabled, namespace, pod, workloadKey, container, mode, previous, tailLines, sinceSeconds, podsKey, again, setPaused])

  return { store, phase, reason, podNames, total, allPods, podEnds, looking, stopped, note, paused, pause, resume, clear }
}
