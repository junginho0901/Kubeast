import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { handleUnauthorized } from '@/services/auth'
import { getCurrentClusterID } from '@/services/clusterRef'
import { uiLang } from '@/utils/uiLang'
import { getColorMode, terminalContrast, useColorMode } from '@/utils/colorMode'
import { useTerminalTabFocus } from '@/hooks/useTerminalTabFocus'
import TerminalKeyHint from '@/components/TerminalKeyHint'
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
  podName: string
  namespace: string
  container: string
  command?: string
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

export default function PodExecTerminal({ podName, namespace, container, command = '/bin/sh', onClose }: PodExecTerminalProps) {
  const { t } = useTranslation()
  const colorMode = useColorMode()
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
    if (termRef.current) termRef.current.options.minimumContrastRatio = terminalContrast(colorMode)
  }, [colorMode])
  const [status, setStatus] = useState<'connecting' | 'connected' | 'error' | 'closed'>('connecting')
  // A terminal the server could not keep (replaced, or the connection dropped) offers a new one; attempt opens it.
  const [ended, setEnded] = useState<TerminalEnd | null>(null)
  const [attempt, setAttempt] = useState(0)
  // One more try by itself for a Reconnect the server refused before the socket opened (reconnectAgain).
  const againRef = useRef(0)
  const { tabMovesFocus, attach, hintId } = useTerminalTabFocus()

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      minimumContrastRatio: terminalContrast(getColorMode()),
      theme: {
        background: '#0a0a0a',
        foreground: '#e0e0e0',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)

    if (containerRef.current) {
      term.open(containerRef.current)
      fit.fit()
    }
    attach(term)

    term.writeln(tRef.current('pods.exec.connectingTo', {
      defaultValue: 'Connecting to {{pod}}/{{container}}...',
      pod: podName,
      container,
    }))

    // Auth rides on the HttpOnly login cookie (same origin); never in the URL.
    const clusterId = getCurrentClusterID()
    const wsUrl = buildWsUrl(
      `/api/v1/cluster/namespaces/${namespace}/pods/${podName}/exec/ws`,
      {
        container,
        command,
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
      term.focus()
    }

    // A container without the requested shell (distroless images, most
    // control-plane pods) answers with the runtime's raw error; say what it means.
    const explainNoShell = (text: string) => {
      if (!/no such file or directory|executable file not found|not found in \$PATH/i.test(text)) return false
      term.writeln(tRef.current('pods.exec.noShell', {
        defaultValue: 'This container has no "{{command}}" — the image ships no shell (distroless) or it lives elsewhere. Pick another shell (bash, ash) or another container of the pod.',
        command,
      }))
      return true
    }
    ws.onmessage = (event) => {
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

    ws.onerror = () => {
      setStatus('error')
      term.writeln(tRef.current('pods.exec.connectionError', { defaultValue: 'Connection error.' }))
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
      const end = terminalEnd(event.code, event.reason)
      if (end) {
        term.writeln(terminalEndText(end, (key, fallback) => tRef.current(key, { defaultValue: fallback })))
        setEnded(end)
      }
    }

    const disposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data)
      }
    })

    const handleResize = () => fit.fit()
    window.addEventListener('resize', handleResize)

    termRef.current = term
    fitRef.current = fit

    return () => {
      if (againTimer) clearTimeout(againTimer)
      window.removeEventListener('resize', handleResize)
      disposable.dispose()
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.send('exit\r')
        } catch { /* socket already closing */ }
        ws.close()
      }
      term.dispose()
    }
  }, [podName, namespace, container, command, attempt, attach])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline px-4 py-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="text-sm font-semibold text-ink">
            {t('pods.exec.title', {
              defaultValue: 'Exec: {{pod}} / {{container}}',
              pod: podName,
              container,
            })}
          </p>
          <p className="text-xs text-slate-400">
            {status === 'connecting'
              ? t('pods.exec.statusConnecting', { defaultValue: 'Connecting...' })
              : status === 'connected'
                ? t('pods.exec.statusConnected', { defaultValue: 'Connected' })
                : status === 'closed'
                  ? t('pods.exec.statusClosed', { defaultValue: 'Disconnected' })
                  : t('pods.exec.statusError', { defaultValue: 'Connection error' })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {ended && (
            <button
              type="button"
              className="btn-row"
              onClick={() => {
                againRef.current = 1
                setEnded(null)
                setStatus('connecting')
                setAttempt((n) => n + 1)
              }}
            >
              {t('serverShutdown.reconnect', { defaultValue: 'Reconnect' })}
            </button>
          )}
          <button
            type="button"
            className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-700 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 hit-area-40"
            aria-label={t('common.close', { defaultValue: 'Close' })}
            onClick={() => {
              try {
                if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                  wsRef.current.send('exit\r')
                }
              } catch { /* socket already closing */ }
              onClose()
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      <div className="min-h-0 min-w-0 flex-1 bg-slate-950" ref={containerRef} />
      <TerminalKeyHint id={hintId} tabMovesFocus={tabMovesFocus} />
    </div>
  )
}
