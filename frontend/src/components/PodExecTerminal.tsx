import { useEffect, useRef, useState, type ReactNode } from 'react'
import { terminalStatus, type TerminalStatus } from '@/components/dock/dockModel'
import { fitIfDrawn, focusIfHere, watchSize } from '@/components/dock/terminalView'
import { sizeSender } from '@/components/dock/terminalSize'
import { useTranslation } from 'react-i18next'
import { X } from '@/components/ui/icons'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { handleUnauthorized } from '@/services/auth'
import { uiLang } from '@/utils/uiLang'
import { recolourTerminal, terminalTheme } from '@/components/terminalTheme'
import { getColorMode, terminalContrast, useColorMode } from '@/utils/colorMode'
import { useAIContext } from '@/hooks/useAIContext'
import { useTerminalTabFocus } from '@/hooks/useTerminalTabFocus'
import TerminalKeyHint from '@/components/TerminalKeyHint'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { createAttachKeys, ATTACH_HOLD_MS } from '@/utils/podAttachKeys'
import { RECONNECT_AGAIN_MS, reconnectAgain, terminalEnd, terminalEndText, type TerminalEnd } from '@/utils/serverShutdown'

/*
 * FUTURE — exec session audit log persistence.
 *
 * Today exec output is wired directly between the kubelet WS and xterm.js;
 * nothing is persisted. Operators have asked us to record exec sessions to
 * an audit DB so post-hoc forensics is possible (who ran what command in
 * which pod, when, and what came back).
 *
 * Implementation sketch (out of scope for this PR — see refactor-plan.md
 * Out-of-Scope #4):
 *   - new DB table `pod_exec_sessions` (id, actor, pod, namespace, container,
 *     command, started_at, ended_at) + `pod_exec_chunks` (session_id, ts,
 *     direction, payload_bytes)
 *   - audit_writer.go gains a streaming writer used by the ws handler in
 *     k8s-service exec.go to mirror stdout/stderr (caps payload + sampling
 *     to keep DB bounded)
 *   - frontend captures input keystrokes (already on `term.onData`) and
 *     POSTs them alongside session start/end markers so the audit log can
 *     be replayed deterministically
 *   - admin UI page to list & replay sessions
 *
 * Skipping in this drop because it spans DB migration + new service code +
 * UI page, which is too large for a single agent run.
 */

interface PodExecTerminalProps {
  /** The cluster the window opened on: every socket, a reconnect's too, goes to it. */
  clusterId: string
  podName: string
  namespace: string
  container: string
  command?: string
  /**
   * shell: a new shell is started in the container (exec). attach: the terminal of the program the container already
   * runs: the window sends it nothing of its own, not on close, not when the connection goes (the server sends none
   * either), and holds back the keys that stop a program. The terminal emulator does answer the program's own
   * questions (a cursor position) as a terminal does; those answers carry no control key.
   */
  mode?: 'shell' | 'attach'
  /** False while the window is hidden: it then takes no focus, no size and no place in the chat's context. */
  shown?: boolean
  /** Buttons of the frame around the terminal, before Close. */
  actions?: ReactNode
  onStatus?: (status: TerminalStatus) => void
  onClose: () => void
}

const buildWsUrl = (path: string, params?: Record<string, string>) => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const rawWsBase = (import.meta.env.VITE_WS_URL || '').trim()
  let wsBase = rawWsBase
  if (wsBase && wsBase.startsWith('http')) {
    wsBase = wsBase.replace(/^http/, 'ws')
  }
  if (!wsBase) {
    wsBase = `${protocol}//${window.location.host}`
  }
  wsBase = wsBase.replace(/\/$/, '')
  const query = params ? `?${new URLSearchParams(params).toString()}` : ''
  return `${wsBase}${path}${query}`
}

export default function PodExecTerminal({ clusterId, podName, namespace, container, command = '/bin/sh', mode = 'shell', shown = true, actions, onStatus, onClose }: PodExecTerminalProps) {
  const { t } = useTranslation()
  const colorMode = useColorMode()
  // the socket effect reads it: showing and hiding a window does not open its session again
  const shownRef = useRef(shown)
  shownRef.current = shown
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  // The socket effect reads translations through a ref so a language change
  // does not tear the session down.
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])
  // a terminal left open follows a change of the colour mode
  useEffect(() => {
    recolourTerminal(termRef.current, colorMode)
  }, [colorMode])
  const [status, setStatus] = useState<'connecting' | 'connected' | 'error' | 'closed'>('connecting')
  // A terminal the server could not keep (replaced, or the connection dropped) offers a new one; attempt opens it.
  const [ended, setEnded] = useState<TerminalEnd | null>(null)
  const [attempt, setAttempt] = useState(0)
  // One more try by itself for a Reconnect the server refused before the socket opened (reconnectAgain).
  const againRef = useRef(0)
  const { tabMovesFocus, attach, hintId } = useTerminalTabFocus()
  const isAttach = mode === 'attach'
  // A key kept back (attach) is told here for the time it can be sent again, not written into the program's screen.
  const [heldKey, setHeldKey] = useState<string | null>(null)
  const [droppedKey, setDroppedKey] = useState<string | null>(null)
  // True while the key being handled is a key kept down (repeating): it is never the second press of a held key.
  const keyRepeat = useRef(false)
  const heldTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The window's layer for the floating chat: what the window shows, never what the program prints in it.
  useAIContext(isAttach && shown ? {
    source: 'PodAttach',
    part: true,
    summary: `Attach window of pod ${podName}, container ${container}: ${status}`,
    data: { pod: podName, container, mode: 'attach', connected: status === 'connected' },
  } : null, [isAttach, shown, podName, container, status])
  useEffect(() => {
    onStatus?.(terminalStatus(status))
  }, [status, onStatus])

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      minimumContrastRatio: terminalContrast(getColorMode()),
      theme: terminalTheme(getColorMode() === 'hc'),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)

    if (containerRef.current) {
      term.open(containerRef.current)
      fitIfDrawn(fit, containerRef.current)
    }
    attach(term)

    term.writeln(tRef.current('pods.exec.connectingTo', {
      defaultValue: 'Connecting to {{pod}}/{{container}}…',
      pod: podName,
      container,
    }))

    // Auth rides on the HttpOnly login cookie (same origin); never in the URL.
    const wsUrl = buildWsUrl(
      `/api/v1/cluster/namespaces/${namespace}/pods/${podName}/${isAttach ? 'attach' : 'exec'}/ws`,
      {
        container,
        ...(isAttach ? {} : { command }),
        // the size the terminal opened at (the recording's width/height)
        cols: String(term.cols),
        rows: String(term.rows),
        lang: uiLang(), // the recording notice in the screen's language
        ...(clusterId ? { cluster: clusterId } : {}),
      }
    )
    const ws = new WebSocket(wsUrl)
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws

    const decoder = new TextDecoder()

    // Connected once the shell says something: a socket refused at the account's cap opens and closes at once.
    let opened = false
    let againTimer: ReturnType<typeof setTimeout> | undefined
    const markOpen = () => {
      if (opened) return
      opened = true
      againRef.current = 0
      setStatus('connected')
      term.writeln(tRef.current('pods.exec.connected', { defaultValue: 'Connected.' }))
      focusIfHere(term, containerRef.current, shownRef.current)
    }

    // A container without the requested shell (distroless images, most
    // control-plane pods) answers with the runtime's raw error; say what it means.
    const explainNoShell = (text: string) => {
      if (!/no such file or directory|executable file not found|not found in \$PATH/i.test(text)) return false
      term.writeln(tRef.current('pods.exec.noShell', {
        defaultValue: 'This container has no "{{command}}": the image ships no shell (distroless) or it lives elsewhere. Pick another shell (bash, ash) or another container of the pod.',
        command,
      }))
      return true
    }
    const sizes = sizeSender(ws, term)
    ws.onmessage = (event) => {
      if (sizes.heard(event.data)) return
      markOpen()
      if (typeof event.data === 'string') {
        term.writeln(event.data)
        explainNoShell(event.data)
        return
      }
      const buffer = new Uint8Array(event.data)
      if (buffer.length === 0) return
      const channel = buffer[0]
      const payload = buffer.slice(1)
      const text = decoder.decode(payload)
      if (channel === 1 || channel === 2) {
        term.write(text)
      } else if (channel === 3) {
        term.writeln(text)
        explainNoShell(text)
      }
    }

    // An attach sends nothing until the program prints: the window is connected once the socket has stayed open
    // (a socket refused at a cap opens and closes at once), not when the first line comes.
    ws.onopen = () => {
      if (isAttach) setTimeout(() => { if (ws.readyState === WebSocket.OPEN) markOpen() }, 400)
    }
    ws.onerror = () => {
      setStatus('error')
      term.writeln(tRef.current('pods.exec.connectionError', { defaultValue: 'Connection error. Reconnect.' }))
    }

    ws.onclose = (event) => {
      if (event.code === 1008) {
        handleUnauthorized()
      }
      if (reconnectAgain(opened, event.code, againRef.current)) {
        againRef.current = 0
        setStatus('connecting')
        againTimer = setTimeout(() => setAttempt((n) => n + 1), RECONNECT_AGAIN_MS)
        return
      }
      setStatus((prev) => (prev === 'error' ? prev : 'closed'))
      term.writeln(tRef.current('pods.exec.disconnected', { defaultValue: 'Disconnected.' }))
      // an attach says why it ended when the server knows: the program ended, or this window could not keep up with it
      // (said only as far as the server read the pod: "ended" when the run is over, "running" when it still runs)
      if (isAttach && event.reason === 'program_ended') {
        term.writeln(tRef.current('attach.programEnded', { defaultValue: 'The program ended. Kubernetes may start it again.' }))
        return
      }
      if (isAttach && event.reason === 'output_cut') {
        term.writeln(tRef.current('attach.outputCut', { defaultValue: 'The program ended, but the rest of its output was not sent to this window. Read it in Logs.' }))
        return
      }
      if (isAttach && event.reason === 'program_running') {
        term.writeln(tRef.current('attach.programRunning', { defaultValue: 'The connection to the program ended, but the program is still running.' }))
        return
      }
      if (isAttach && event.reason === 'program_unknown') {
        term.writeln(tRef.current('attach.programUnknown', { defaultValue: 'The connection ended. Whether the program still runs is not known.' }))
        return
      }
      if (isAttach && event.reason === 'reader_too_slow') {
        term.writeln(tRef.current('attach.tooSlow', { defaultValue: "This window stopped taking the program's output or fell too far behind it, and was closed. The program was not stopped." }))
        return
      }
      const end = terminalEnd(event.code, event.reason)
      if (end) {
        term.writeln(terminalEndText(end, (key, fallback) => tRef.current(key, { defaultValue: fallback })))
        setEnded(end)
      }
      // a lost connection never says why: the program, at least, was not touched by it
      if (isAttach) term.writeln(tRef.current('attach.leftRunning', { defaultValue: 'This window did not stop the program.' }))
    }

    const attachKeys = createAttachKeys()
    const disposable = term.onData((data) => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (!isAttach) {
        ws.send(data)
        return
      }
      const { send, held, dropped } = attachKeys(data, keyRepeat.current)
      if (held || dropped) {
        setHeldKey(held)
        setDroppedKey(dropped)
        if (heldTimer.current) clearTimeout(heldTimer.current)
        heldTimer.current = setTimeout(() => { setHeldKey(null); setDroppedKey(null) }, ATTACH_HOLD_MS)
      }
      if (send) ws.send(send)
    })

    const handleResize = () => fitIfDrawn(fit, containerRef.current)
    window.addEventListener('resize', handleResize)
    const unwatchSize = watchSize(containerRef.current, handleResize)
    // xterm sends a repeating key as often as the keyboard repeats it; the filter must know it is the same press
    const root = containerRef.current
    const noteRepeat = (e: KeyboardEvent) => { keyRepeat.current = e.repeat }
    const noteUp = () => { keyRepeat.current = false }
    if (isAttach && root) {
      root.addEventListener('keydown', noteRepeat, true)
      root.addEventListener('keyup', noteUp, true)
    }

    termRef.current = term
    fitRef.current = fit

    return () => {
      if (againTimer) clearTimeout(againTimer)
      if (heldTimer.current) clearTimeout(heldTimer.current)
      window.removeEventListener('resize', handleResize)
      unwatchSize()
      sizes.stop()
      if (root) {
        root.removeEventListener('keydown', noteRepeat, true)
        root.removeEventListener('keyup', noteUp, true)
      }
      disposable.dispose()
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          // An attached program is left running: closing the window only closes the connection.
          if (!isAttach) ws.send('exit\r')
        } catch { /* socket already closing */ }
        ws.close()
      }
      term.dispose()
    }
  }, [clusterId, podName, namespace, container, command, isAttach, attempt, attach])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-stroke-neutral-muted px-4 py-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold text-fg-neutral">
            {isAttach
              ? t('pods.attach.title', { defaultValue: 'Attach: {{pod}} / {{container}}', pod: podName, container })
              : t('pods.exec.title', {
                defaultValue: 'Exec: {{pod}} / {{container}}',
                pod: podName,
                container,
              })}
          </p>
          <p className="text-xs text-fg-neutral-muted">
            {status === 'connecting'
              ? t('pods.exec.statusConnecting', { defaultValue: 'Connecting…' })
              : status === 'connected'
                ? t('pods.exec.statusConnected', { defaultValue: 'Connected' })
                : status === 'closed'
                  ? t('pods.exec.statusClosed', { defaultValue: 'Disconnected' })
                  : t('pods.exec.statusError', { defaultValue: 'Connection error' })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {ended && (
            <ActionButton
              size="xsmall"
              onClick={() => {
                againRef.current = 1
                setEnded(null)
                setStatus('connecting')
                setAttempt((n) => n + 1)
              }}
            >
              {t('serverShutdown.reconnect', { defaultValue: 'Reconnect' })}
            </ActionButton>
          )}
          {actions}
          <IconButton
            className="shrink-0"
            hitArea
            icon={<X className="w-4 h-4" />}
            aria-label={t('common.close', { defaultValue: 'Close' })}
            onClick={() => {
              try {
                if (!isAttach && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                  wsRef.current.send('exit\r')
                }
              } catch { /* socket already closing */ }
              onClose()
            }}
          />
        </div>
      </div>
      {isAttach && (
        <div className="shrink-0 space-y-1 border-b border-stroke-neutral-muted px-4 py-2 text-xs text-fg-neutral" data-testid="attach-notes">
          <p>{t('attach.warning', { defaultValue: 'You are typing into the running program itself, not a new shell. Closing this window leaves it running.' })}</p>
          <p className="text-fg-neutral-muted">
            {t('attach.noEarlierOutput', { defaultValue: 'What the program printed before you attached is not shown. Read it in Logs.' })}
            {' '}
            {t('attach.pressEnter', { defaultValue: 'Press Enter if you see no prompt: Enter goes to the program.' })}
          </p>
          <p className="text-fg-neutral-muted" data-testid="attach-keys-note">
            {t('attach.keysNote', { defaultValue: 'Ctrl-C, Ctrl-D, Ctrl-\\ and Ctrl-Z are held back once; pressing one again within 3 seconds sends it, and it may stop or pause the program, which closing this window does not undo. Ctrl-S is never sent. Everything else you type reaches the program, including a command it reads.' })}
          </p>
          {droppedKey && (
            <p role="status" className="text-fg-warning-contrast" data-testid="attach-dropped-key">
              {t('attach.neverKey', { defaultValue: '{{key}} would freeze the program\'s output, so it is not sent. Ctrl-Q lets a stopped output run again.', key: droppedKey })}
            </p>
          )}
          {heldKey && (
            <p role="status" className="text-fg-warning-contrast" data-testid="attach-held-key">
              {t('attach.holdKey', { defaultValue: '{{key}} goes to the program and may stop it. Press it again within 3 seconds to send it.', key: heldKey })}
            </p>
          )}
        </div>
      )}
      <div className="min-h-0 min-w-0 flex-1 [&_.xterm-viewport]:bg-transparent! [&_.xterm]:p-2" style={{ backgroundColor: terminalTheme(colorMode === 'hc').background }} ref={containerRef} />
      <TerminalKeyHint id={hintId} tabMovesFocus={tabMovesFocus} />
    </div>
  )
}
