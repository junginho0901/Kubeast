import { useEffect, useRef, useState, type ReactNode } from 'react'
import { terminalStatus, type TerminalStatus } from '@/components/dock/dockModel'
import { fitIfDrawn, focusIfHere, watchSize } from '@/components/dock/terminalView'
import { sizeSender } from '@/components/dock/terminalSize'
import { useAIContext } from '@/hooks/useAIContext'
import { useTranslation } from 'react-i18next'
import { X } from '@/components/ui/icons'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { handleUnauthorized } from '@/services/auth'
import { nodeShellStatusLines, parseNodeShellStatus } from '@/utils/nodeShellStatus'
import { uiLang } from '@/utils/uiLang'
import { recolourTerminal, terminalTheme } from '@/components/terminalTheme'
import { getColorMode, terminalContrast, useColorMode } from '@/utils/colorMode'
import { useTerminalTabFocus } from '@/hooks/useTerminalTabFocus'
import TerminalKeyHint from '@/components/TerminalKeyHint'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { RECONNECT_AGAIN_MS, reconnectAgain, terminalEnd, terminalEndText, type TerminalEnd } from '@/utils/serverShutdown'

interface NodeShellTerminalProps {
  /** The cluster the window opened on: every socket, a reconnect's too, goes to it. */
  clusterId: string
  nodeName: string
  namespace?: string
  image?: string
  shown?: boolean
  actions?: ReactNode
  onStatus?: (status: TerminalStatus) => void
  onClose: () => void
  title?: string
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

export default function NodeShellTerminal({ clusterId, nodeName, namespace, image, shown = true, actions, onStatus, onClose, title }: NodeShellTerminalProps) {
  const { t } = useTranslation()
  const colorMode = useColorMode()
  const shownRef = useRef(shown)
  shownRef.current = shown
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  // The socket effect reads translations through a ref so a language change
  // does not tear the shell down.
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])
  // a terminal left open follows a change of the colour mode
  useEffect(() => {
    recolourTerminal(termRef.current, colorMode)
  }, [colorMode])
  // connecting: socket opening · starting: the debug pod is coming up ·
  // connected: the shell is attached · error / closed: it ended.
  const [status, setStatus] = useState<'connecting' | 'starting' | 'connected' | 'error' | 'closed'>('connecting')
  // A shell the server could not keep (replaced, or the connection dropped) offers a new one; attempt opens it.
  const [ended, setEnded] = useState<TerminalEnd | null>(null)
  const [attempt, setAttempt] = useState(0)
  // One more try by itself for a Reconnect the server refused before the socket opened (reconnectAgain).
  const againRef = useRef(0)
  const { tabMovesFocus, attach, hintId } = useTerminalTabFocus()
  useAIContext(shown ? {
    source: 'NodeShell',
    part: true,
    summary: `node shell window — Node ${nodeName}`,
    data: { action: 'node shell', kind: 'Node', name: nodeName },
  } : null, [shown, nodeName])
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

    term.writeln(tRef.current('nodes.shell.connectingTo', 'Connecting to {{node}}…', { node: nodeName }))

    // Auth rides on the HttpOnly login cookie (same origin); never in the URL.
    const wsUrl = buildWsUrl(`/api/v1/cluster/nodes/${nodeName}/debug-shell/ws`, {
      ...(namespace ? { namespace } : {}),
      ...(image ? { image } : {}),
      cols: String(term.cols),
      rows: String(term.rows),
      lang: uiLang(), // the recording notice in the screen's language
      ...(clusterId ? { cluster: clusterId } : {}),
    })
    const ws = new WebSocket(wsUrl)
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws

    const decoder = new TextDecoder()

    // Connected once the server says something: a socket refused at the account's cap opens and closes at once.
    let opened = false
    let againTimer: ReturnType<typeof setTimeout> | undefined
    const markOpen = () => {
      if (opened) return
      opened = true
      againRef.current = 0
      setStatus('starting')
      term.writeln(tRef.current('nodes.shell.connected', 'Connected.'))
      focusIfHere(term, containerRef.current, shownRef.current)
    }

    const sizes = sizeSender(ws, term)
    ws.onmessage = (event) => {
      if (sizes.heard(event.data)) return
      markOpen()
      if (typeof event.data === 'string') {
        const s = parseNodeShellStatus(event.data)
        if (s) {
          for (const line of nodeShellStatusLines(s, tRef.current)) term.writeln(line)
          if (s.status === 'starting') setStatus('connected')
          else if (s.status !== 'waiting') setStatus('error')
        } else {
          term.writeln(event.data)
        }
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
      }
    }

    ws.onerror = () => {
      setStatus('error')
      term.writeln(tRef.current('nodes.shell.connectionError', 'Connection error. Reconnect.'))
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
      term.writeln(tRef.current('nodes.shell.disconnected', 'Disconnected.'))
      const end = terminalEnd(event.code, event.reason)
      if (end) {
        term.writeln(terminalEndText(end, (key, fallback) => tRef.current(key, fallback)))
        setEnded(end)
      }
    }

    const disposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data)
      }
    })

    const handleResize = () => fitIfDrawn(fit, containerRef.current)
    window.addEventListener('resize', handleResize)
    const unwatchSize = watchSize(containerRef.current, handleResize)

    termRef.current = term
    fitRef.current = fit

    return () => {
      if (againTimer) clearTimeout(againTimer)
      window.removeEventListener('resize', handleResize)
      unwatchSize()
      sizes.stop()
      disposable.dispose()
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.send('exit\r')
        } catch { /* socket already closing */ }
        ws.close()
      }
      term.dispose()
    }
  }, [clusterId, nodeName, namespace, image, attempt, attach])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-stroke-neutral-muted px-4 py-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold text-fg-neutral">
            {title || t('nodes.shell.title', 'Shell: {{node}}', { node: nodeName })}
          </p>
          <p className="text-xs text-fg-neutral-muted">
            {status === 'connecting'
              ? t('nodes.shell.statusConnecting', 'Connecting…')
              : status === 'starting'
                ? t('nodes.shell.statusStarting', 'Starting the debug Pod…')
                : status === 'connected'
                  ? t('nodes.shell.statusConnected', 'Connected')
                  : status === 'closed'
                    ? t('nodes.shell.statusClosed', 'Disconnected')
                    : t('nodes.shell.statusError', 'Connection error')}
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
              {t('serverShutdown.reconnect', 'Reconnect')}
            </ActionButton>
          )}
          {actions}
          <IconButton
            className="shrink-0"
            hitArea
            icon={<X className="w-4 h-4" />}
            aria-label={t('common.close', 'Close')}
            onClick={() => {
              try {
                if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                  wsRef.current.send('exit\r')
                }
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
