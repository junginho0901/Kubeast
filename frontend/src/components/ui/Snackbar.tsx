// Shaped after SEED snackbar (@seed-design/css 3.7.1, Apache-2.0).
import { useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, X } from '@/components/ui/icons'
import { SnackbarContext, type SnackbarApi } from './snackbarContext'
import { dequeue, enqueue, snackbarLife, type Queued, type SnackbarMessage } from './snackbarQueue'
import { EXIT_MS, skipMotion } from './usePresence'

interface SnackbarProps extends HTMLAttributes<HTMLDivElement> {
  tone?: SnackbarMessage['tone']
  action?: SnackbarMessage['action']
  onClose?: () => void
  closing?: boolean
  testId?: string
  /** messages waiting behind this one */
  more?: number
  children: ReactNode
}

/** The bar itself: a neutral ground, the tone only in its icon, one action at most. */
export function Snackbar({ tone = 'neutral', action, onClose, closing, testId, more = 0, className = '', children, ...rest }: SnackbarProps) {
  const { t } = useTranslation()
  return (
    <div
      {...rest}
      data-testid={testId}
      data-tone={tone}
      data-closing={closing ? '' : undefined}
      inert={closing || undefined}
      className={`snackbar ${className}`}
    >
      {tone === 'positive' && <CheckCircle2 aria-hidden="true" className="h-5 w-5 shrink-0" />}
      {tone === 'critical' && <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0" />}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</span>
      {more > 0 && <span className="shrink-0 text-xs" data-testid="snackbar-more">{t('ui.snackbarMore', { defaultValue: '+{{count}} more', count: more })}</span>}
      {action && <button type="button" className="snackbar-action hit-area-40" onClick={action.onClick}>{action.label}</button>}
      {onClose && (
        <button type="button" className="snackbar-close hit-area-40" aria-keyshortcuts="F6" aria-label={t('common.close', { defaultValue: 'Close' })} onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export default function SnackbarProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Queued[]>([])
  // the id of the bar animating away
  const [leaving, setLeaving] = useState<number | null>(null)
  const going = useRef<number | null>(null)
  const [held, setHeld] = useState(false)
  const holding = useRef(false)
  const hold = useCallback((now: boolean) => { holding.current = now; setHeld(now) }, [])
  // every failure is said as it comes, also one waiting behind a held bar and two that come at once; `of` is its place in the queue
  const [failures, setFailures] = useState<{ said: number; of: number; message: string }[]>([])
  const next = useRef(0)
  const waiting = useRef<Queued[]>([])
  const region = useRef<HTMLDivElement>(null)
  // where the focus was before it came into the bar
  const from = useRef<HTMLElement | null>(null)
  const current = queue[0]

  const update = useCallback((change: (q: Queued[]) => Queued[]) => {
    waiting.current = change(waiting.current)
    setQueue(waiting.current)
  }, [])
  const dismiss = useCallback((id: number) => {
    const drop = () => update((q) => dequeue(q, id))
    if (waiting.current[0]?.id !== id || skipMotion()) return drop()
    going.current = id
    setLeaving(id)
    window.setTimeout(drop, EXIT_MS.snackbar)
  }, [update])
  const api = useMemo<SnackbarApi>(() => ({
    show: (message) => {
      const id = ++next.current
      update((q) => enqueue(q, { ...message, id }, holding.current, going.current))
      const kept = waiting.current.find((q) => q.id === id) ?? waiting.current.find((q) => q.key === undefined && q.message === message.message && q.tone === message.tone)
      if (message.tone === 'critical' && !message.silent && kept) {
        setFailures((list) => [...list.filter((f) => f.of !== kept.id && waiting.current.some((q) => q.id === f.of)), { said: id, of: kept.id, message: message.message }])
      }
      return id
    },
    dismiss,
    clear: (keyStart) => update((q) => q.filter((m) => !m.key?.startsWith(keyStart))),
  }), [dismiss, update])

  const id = current?.id
  const tone = current?.tone
  // a new bar under a pointer that did not move, or with the focus still in it, stays held
  useEffect(() => {
    const el = region.current
    hold(!!el && (!!el.matches?.(':hover') || !!el.contains(document.activeElement)))
  }, [id, hold])
  // the pointer or the focus on it stops the clock; leaving starts it again
  useEffect(() => {
    const life = snackbarLife(tone)
    if (id === undefined || life === null || held) return
    const timer = window.setTimeout(() => dismiss(id), life)
    return () => window.clearTimeout(timer)
  }, [id, tone, held, dismiss])

  // used once: a later bar does not send the focus to an old place
  const goBack = () => {
    const to = from.current
    from.current = null
    if (to?.isConnected) to.focus()
  }
  // F6 goes to the bar and back, a window's Tab trap or not
  useEffect(() => {
    if (id === undefined) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F6' || !region.current) return
      e.preventDefault()
      if (region.current.contains(document.activeElement)) return goBack()
      from.current = document.activeElement as HTMLElement | null
      region.current.querySelector('button')?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [id])
  const close = (closed: number) => {
    if (region.current?.contains(document.activeElement)) goBack()
    dismiss(closed)
  }
  // under a window Tab stays in the bar once there (F6 leaves it)
  const keepTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !document.querySelector('[aria-modal="true"]')) return
    const buttons = [...e.currentTarget.querySelectorAll('button')]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    e.preventDefault()
    buttons[(at + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus()
  }

  const said = current && !current.silent ? current : null
  return (
    <SnackbarContext.Provider value={api}>
      {children}
      {typeof document !== 'undefined' && createPortal(
        <>
          {/* there before their words: a region made with them goes unsaid (VoiceOver) */}
          <div className="sr-only" role="status">{said && said.tone !== 'critical' && <span key={said.id}>{said.message}</span>}</div>
          {/* not atomic (an alert is, by itself): a new failure does not read the ones before it again */}
          <div className="sr-only" role="alert" aria-atomic="false">{failures.filter((f) => queue.some((q) => q.id === f.of)).map((f) => <span key={f.said}>{f.message}</span>)}</div>
          {current && (
            <div
              ref={region}
              className="snackbar-region"
              onMouseEnter={() => hold(true)}
              onMouseLeave={(e) => hold(!!e.currentTarget.contains(document.activeElement))}
              onFocus={(e) => {
                hold(true)
                if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget as HTMLElement
              }}
              onBlur={(e) => {
                // another app taking the window leaves the focus in the bar: the place to go back to is kept
                if (e.currentTarget.contains(e.relatedTarget) || e.currentTarget.contains(document.activeElement)) return
                from.current = null
                hold(!!e.currentTarget.matches?.(':hover'))
              }}
              onKeyDown={keepTab}
            >
              <Snackbar
                key={current.id}
                tone={current.tone}
                testId={current.testId}
                closing={leaving === current.id}
                more={queue.length - 1}
                action={current.action && { label: current.action.label, onClick: () => { close(current.id); current.action?.onClick() } }}
                onClose={() => close(current.id)}
              >
                {current.message}
              </Snackbar>
            </div>
          )}
        </>,
        document.body,
      )}
    </SnackbarContext.Provider>
  )
}
