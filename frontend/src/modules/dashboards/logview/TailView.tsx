import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LinkButton } from '@/components/ui/LinkButton'
import type { LogSearchLine } from '@/services/api/types'
import { SESSION_ENDED_EVENT } from '@/services/auth'
import { getCurrentClusterID } from '@/services/clusterRef'
import { liveSessionEndText } from '@/utils/liveSessionEnd'
import { STREAM_LIMIT_EVENT, followLimitText } from '@/utils/serverShutdown'
import { resumeSeconds, timesOf } from '@/components/logs/logKeep'
import { takeLogLine, type ShownLine } from '@/components/podLogLines'
import { atEnd, mergeTail, pausesFollow, pushTail, resumesFollow, tailUrl, TAIL_KEPT, type TailInput, type TailState } from './tail'

// A live tail of one pod: the console's followed log (the same stream, caps and ending reasons as the Pod drawer's Logs
// tab). It opens when this is mounted by the person's press and closes when they stop it, close the panel or leave; it
// keeps the last TAIL_KEPT lines.
export default function TailView({ line, cluster, onStop }: { line: LogSearchLine; cluster?: string; onStop: () => void }) {
  const { t } = useTranslation()
  const [view, setView] = useState<TailState>({ lines: [], pending: [], dropped: 0 })
  const { lines, pending, dropped } = view
  const [note, setNote] = useState<string | null>(null)
  // a log that ended on its own is followed again by a press: `run` counts the streams opened
  const [over, setOver] = useState(false)
  const [run, setRun] = useState(0)
  // what a later stream goes on from: the last line shown and the times of the connection, as a Dock log window keeps them
  const last = useRef<ShownLine | null>(null)
  const times = useRef<ReturnType<typeof timesOf>>({ openedAt: null, lastLineAt: null, closedAt: null })
  // a person's scroll up, key, touch or press on the bar stops the follow (a scroll event alone never does: the box
  // scrolls itself as lines come); while it is stopped the shown lines stay as they are and new ones are held back, so
  // what is being read does not move at the 500-line cap; the button (or scrolling back to the end) shows them
  const paused = useRef(false)
  const [stopped, setStopped] = useState(false)
  // scrolling back to the end starts the follow again only after a person pushed the box down
  const down = useRef(false)
  const stop = (e: TailInput) => {
    if (pausesFollow(e)) down.current = false
    else if (resumesFollow(e)) down.current = true
    if (paused.current || !pausesFollow(e)) return
    paused.current = true
    setStopped(true)
  }
  const resume = () => {
    paused.current = false
    setStopped(false)
    setView((v) => ({ lines: mergeTail(v.lines, v.pending), pending: [], dropped: 0 }))
  }
  const end = useRef<HTMLDivElement>(null)
  const tr = useRef(t)
  tr.current = t
  useEffect(() => {
    const url = tailUrl(line, cluster || getCurrentClusterID(), resumeSeconds(times.current, Date.now()))
    if (!url) return
    const es = new EventSource(url, { withCredentials: true })
    // there are lines above and this stream has sent none of them again: some between may not be read
    let unjoined = last.current !== null
    // why the server said it stopped
    let failure: string | null = null
    es.onopen = () => {
      // a connection that opened: what an earlier one failed on is over, and it is no longer a closed one
      failure = null
      setNote(null)
      times.current.openedAt = Date.now()
      times.current.closedAt = null
    }
    es.onmessage = (e) => {
      const next = takeLogLine(last.current, e.lastEventId, e.data)
      if (!next) {
        unjoined = false
        return
      }
      const held = paused.current
      if (unjoined) {
        unjoined = false
        const gap = `» ${tr.current('dashboards.logView.tailGap', { max: TAIL_KEPT, defaultValue: 'Followed again. Lines between the one above and the next may be missing: at most {{max}} of the newest are read, from the run of the container that is current.' })}`
        setView((prev) => pushTail(prev, gap, held))
      }
      last.current = next
      times.current.lastLineAt = Date.now()
      setView((prev) => pushTail(prev, e.data, held))
    }
    es.addEventListener('error', (e) => {
      const data = (e as MessageEvent).data
      if (data) {
        failure = String(data)
        setNote(failure)
        return
      }
      // a dropped connection is the browser's to open again; a closed one is over
      if (es.readyState !== EventSource.CLOSED) return
      times.current.closedAt = Date.now()
      setNote(failure ?? tr.current('dashboards.logView.tailEnded'))
      setOver(true)
    })
    // the server ends a log whose run is over; a stream that closes with no word would be opened again every few seconds
    es.addEventListener('finish', (e) => {
      es.close()
      // all it had is sent
      times.current.openedAt = null
      const why = String((e as MessageEvent).data ?? '')
      // a line over 1 MiB or a log that could not be read: the container did not stop writing
      setNote(why.includes('line_too_long') || why.includes('not_read') ? failure ?? tr.current('dashboards.logView.tailEnded') : tr.current('logs.ended', { defaultValue: 'The log ended: this run of the container is over. If it starts again, press Follow again.' }))
      setOver(true)
    })
    es.addEventListener(SESSION_ENDED_EVENT, (e) => {
      es.close()
      setNote(liveSessionEndText((key, fallback) => tr.current(key, { defaultValue: fallback }), (e as MessageEvent).data))
    })
    es.addEventListener(STREAM_LIMIT_EVENT, (e) => {
      es.close()
      setNote(followLimitText((key, fallback) => tr.current(key, { defaultValue: fallback }), (e as MessageEvent).data))
      setOver(true)
    })
    return () => es.close()
    // one stream per press: the line it was pressed on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run])
  // goes on under the lines shown: one request
  const followAgain = () => {
    paused.current = false
    setStopped(false)
    setView((v) => ({ lines: mergeTail(v.lines, v.pending), pending: [], dropped: 0 }))
    setNote(null)
    setOver(false)
    setRun((n) => n + 1)
  }
  useEffect(() => {
    if (!paused.current) end.current?.scrollIntoView?.({ block: 'end' })
  }, [lines, stopped])
  return (
    <section className="flex min-h-0 flex-1 flex-col text-xs" data-testid="logs-tail" aria-label={t('dashboards.logView.tail')}>
      <div className="mb-1 flex items-center justify-between">
        <h4 className="font-bold">{t('dashboards.logView.tailOf', { pod: `${line.namespace}/${line.pod}` })}</h4>
        <LinkButton className="min-h-6" data-testid="logs-tail-stop" onClick={onStop}>{t('dashboards.logView.stopTail')}</LinkButton>
      </div>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap font-mono leading-snug text-fg-neutral [overflow-wrap:anywhere]" data-list-bounded tabIndex={0}
        onWheel={(e) => stop({ kind: 'wheel', deltaY: e.deltaY })}
        onKeyDown={(e) => stop({ kind: 'key', key: e.key })}
        onTouchMove={() => stop({ kind: 'touch' })}
        onMouseDown={(e) => { if (e.target === e.currentTarget) stop({ kind: 'bar' }) }}
        onScroll={(e) => { if (paused.current && down.current && atEnd(e.currentTarget)) resume() }}>
        {lines.length === 0 && !note ? t('dashboards.logView.waiting') : lines.join('\n')}
        <div ref={end} />
      </pre>
      {stopped && (
        <LinkButton className="min-h-6 self-start" data-testid="logs-tail-resume" onClick={resume}>{dropped > 0 ? t('dashboards.logView.tailResumeDropped', { count: pending.length, dropped }) : t('dashboards.logView.tailResume', { count: pending.length })}</LinkButton>
      )}
      {note && <p className="text-fg-neutral-muted" role="status">{note}</p>}
      {over && (
        <LinkButton className="min-h-6 self-start" data-testid="logs-tail-again" onClick={followAgain}>{t('logs.followAgain', { defaultValue: 'Follow again' })}</LinkButton>
      )}
      <p className="text-fg-neutral-subtle">{t('dashboards.logView.tailKept', { count: TAIL_KEPT })}</p>
    </section>
  )
}
