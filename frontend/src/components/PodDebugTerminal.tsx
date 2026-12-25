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
import { parseNodeShellStatus } from '@/utils/nodeShellStatus'
import { podDebugStatusLines } from '@/utils/podDebugStatus'
import { uiLang } from '@/utils/uiLang'
import { useTerminalTabFocus } from '@/hooks/useTerminalTabFocus'
import { useAIContext } from '@/hooks/useAIContext'
import TerminalKeyHint from '@/components/TerminalKeyHint'
import { IconButton } from '@/components/ui/IconButton'
import { terminalEnd, terminalEndText } from '@/utils/serverShutdown'
import { recolourTerminal, terminalTheme } from '@/components/terminalTheme'
import { getColorMode, terminalContrast, useColorMode } from '@/utils/colorMode'

interface Props {
  /** The cluster the window opened on. */
  clusterId: string
  podName: string
  namespace: string
  target: string
  image: string
  shown?: boolean
  actions?: ReactNode
  onStatus?: (status: TerminalStatus) => void
  onClose: () => void
}

const buildWsUrl = (path: string, params: Record<string, string>) => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  let wsBase = (import.meta.env.VITE_WS_URL || '').trim()
  if (wsBase.startsWith('http')) wsBase = wsBase.replace(/^http/, 'ws')
  if (!wsBase) wsBase = `${protocol}//${window.location.host}`
  return `${wsBase.replace(/\/$/, '')}${path}?${new URLSearchParams(params).toString()}`
}

/**
 * The terminal of a debug container added to a pod. It opens once and does not open again by itself: a new open adds
 * another container, which Kubernetes cannot remove, so a window that ended is closed and opened anew by the person.
 */
export default function PodDebugTerminal({ clusterId, podName, namespace, target, image, shown = true, actions, onStatus, onClose }: Props) {
  const { t } = useTranslation()
  // the socket effect reads it: showing and hiding a window does not open its session again
  const shownRef = useRef(shown)
  shownRef.current = shown
  const containerRef = useRef<HTMLDivElement>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const colorMode = useColorMode()
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])
  // a terminal left open follows a change of the colour mode
  useEffect(() => {
    recolourTerminal(termRef.current, colorMode)
  }, [colorMode])
  const [status, setStatus] = useState<'connecting' | 'starting' | 'connected' | 'error' | 'closed'>('connecting')
  const { tabMovesFocus, attach, hintId } = useTerminalTabFocus()
  useAIContext(shown ? {
    source: 'PodDebug',
    part: true,
    summary: `Debug window of pod ${podName}, target container ${target}, image ${image}: ${status}`,
    data: { pod: podName, target, image, status },
  } : null, [shown, podName, target, image, status])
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
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    if (containerRef.current) {
      term.open(containerRef.current)
      fitIfDrawn(fit, containerRef.current)
    }
    attach(term)
    term.writeln(tRef.current('podDebug.connectingTo', { defaultValue: 'Adding a debug container to {{pod}}…', pod: podName }))

    const ws = new WebSocket(buildWsUrl(`/api/v1/cluster/namespaces/${namespace}/pods/${podName}/debug/ws`, {
      target,
      image,
      cols: String(term.cols),
      rows: String(term.rows),
      lang: uiLang(),
      ...(clusterId ? { cluster: clusterId } : {}),
    }))
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws
    const decoder = new TextDecoder()

    const sizes = sizeSender(ws, term)
    ws.onmessage = (event) => {
      if (sizes.heard(event.data)) return
      if (typeof event.data === 'string') {
        const s = parseNodeShellStatus(event.data)
        if (s) {
          for (const line of podDebugStatusLines(s, tRef.current)) if (line) term.writeln(line)
          if (s.status === 'starting') {
            setStatus('connected')
            focusIfHere(term, containerRef.current, shownRef.current)
          } else if (s.status !== 'waiting') setStatus('error')
        } else {
          term.writeln(event.data)
        }
        return
      }
      const buffer = new Uint8Array(event.data)
      if (buffer.length === 0) return
      const text = decoder.decode(buffer.slice(1))
      if (buffer[0] === 1 || buffer[0] === 2) term.write(text)
      else if (buffer[0] === 3) term.writeln(text)
    }
    ws.onopen = () => setStatus((prev) => (prev === 'connecting' ? 'starting' : prev))
    ws.onerror = () => {
      setStatus('error')
      term.writeln(tRef.current('podDebug.connectionError', { defaultValue: 'Connection error.' }))
    }
    ws.onclose = (event) => {
      if (event.code === 1008) handleUnauthorized()
      setStatus((prev) => (prev === 'error' ? prev : 'closed'))
      term.writeln(tRef.current('podDebug.disconnected', { defaultValue: 'Disconnected.' }))
      // say why when the server knows; the container stays in the pod either way
      if (event.reason === 'shell_ended') {
        term.writeln(tRef.current('podDebug.shellEnded', { defaultValue: "The shell's connection ended. The container stays in the pod: Kubernetes cannot remove it." }))
        return
      }
      if (event.reason === 'debug_timeout') {
        term.writeln(tRef.current('podDebug.timedOut', { defaultValue: 'The time limit of debug shells (podDebug.timeoutSeconds) ended this shell. The container stays in the pod.' }))
        return
      }
      const end = terminalEnd(event.code, event.reason)
      if (end) term.writeln(terminalEndText(end, (key, fallback) => tRef.current(key, { defaultValue: fallback })))
    }
    const disposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data)
    })
    const handleResize = () => fitIfDrawn(fit, containerRef.current)
    window.addEventListener('resize', handleResize)
    const unwatchSize = watchSize(containerRef.current, handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
      unwatchSize()
      sizes.stop()
      disposable.dispose()
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.send('exit\r') // the shell is the one this window started in its own container: it ends
        } catch { /* socket already closing */ }
        ws.close()
      }
      term.dispose()
    }
  }, [clusterId, podName, namespace, target, image, attach])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-stroke-neutral-muted px-4 py-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold text-fg-neutral">
            {t('podDebug.title', { defaultValue: 'Debug: {{pod}} / {{target}}', pod: podName, target })}
          </p>
          <p className="text-xs text-fg-neutral-muted">
            {status === 'connecting'
              ? t('podDebug.statusConnecting', { defaultValue: 'Connecting…' })
              : status === 'starting'
                ? t('podDebug.statusStarting', { defaultValue: 'Adding the debug container…' })
                : status === 'connected'
                  ? t('podDebug.statusConnected', { defaultValue: 'Connected' })
                  : status === 'closed'
                    ? t('podDebug.statusClosed', { defaultValue: 'Disconnected' })
                    : t('podDebug.statusError', { defaultValue: 'Not opened' })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {actions}
          <IconButton
            className="shrink-0"
            hitArea
            icon={<X className="w-4 h-4" />}
            aria-label={t('common.close', { defaultValue: 'Close' })}
            onClick={() => {
              try {
                if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) wsRef.current.send('exit\r')
              } catch { /* socket already closing */ }
              onClose()
            }}
          />
        </div>
      </div>
      <div className="min-h-0 min-w-0 flex-1 [&_.xterm-viewport]:bg-transparent! [&_.xterm]:p-2" style={{ backgroundColor: terminalTheme(colorMode === 'hc').background }} ref={containerRef} />
      <TerminalKeyHint id={hintId} tabMovesFocus={tabMovesFocus} />
    </div>
  )
}
