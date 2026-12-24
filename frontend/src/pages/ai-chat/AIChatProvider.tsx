import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { Session } from '@/services/api'
import type { Message } from './types'
import { AIChatContext, type AIChatContextValue } from './AIChatContext'
import { routeStateOf } from './routeState'

export function AIChatProvider({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  // a screen that sent the person here may name a conversation to open and a text for the box (routeState.ts); it is
  // read once and taken off the history entry, and nothing is sent
  const [arrived] = useState(() => routeStateOf(location.state))
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(arrived.session)
  const [viewSessionId, setViewSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState(arrived.draft ?? '')
  useEffect(() => {
    if (location.state) navigate(location.pathname + location.search, { replace: true, state: null })
    // once, for the state the page was opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [stoppedSessionId, setStoppedSessionId] = useState<string | null>(null)
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false)
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set())
  const [lastLoadedSessionId, setLastLoadedSessionId] = useState<string | null>(null)
  const [pendingFinalSyncSessionId, setPendingFinalSyncSessionId] = useState<string | null>(null)
  const [pinnedSessions, setPinnedSessions] = useState<Record<string, Session>>({})
  const messagesEndRef = useRef<HTMLDivElement>(null)

  const value: AIChatContextValue = {
    selectedSessionId, setSelectedSessionId,
    viewSessionId, setViewSessionId,
    messages, setMessages,
    input, setInput,
    stoppedSessionId, setStoppedSessionId,
    isMultiSelectMode, setIsMultiSelectMode,
    selectedSessionIds, setSelectedSessionIds,
    lastLoadedSessionId, setLastLoadedSessionId,
    pendingFinalSyncSessionId, setPendingFinalSyncSessionId,
    pinnedSessions, setPinnedSessions,
    messagesEndRef,
  }

  return <AIChatContext.Provider value={value}>{children}</AIChatContext.Provider>
}
