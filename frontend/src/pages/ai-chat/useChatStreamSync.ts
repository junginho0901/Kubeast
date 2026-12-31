// streaming 중 chatStreamManager 상태를 messages UI 에 반영하는 hook.
// AIChat.tsx 의 useEffect 추출 (Phase 3.2.d).
//
// 현재 선택된 세션이 스트리밍 중이면 임시 assistant 메시지를 갱신하거나 새로
// 추가. 마지막 메시지가 그 질문이 아니면 streamState.userMessage 도 추가.
// DB sync (sessionDetail useEffect) 와는 별개 — 그건 부모에 그대로 둠.
//
// 위험도: 중간. setMessages 콜백 의존성 정확히 매칭 필요. e2e ai-chat.spec
// 의 streaming / Stop 케이스가 회귀 자동 cover.

import { useEffect } from 'react'

import type { ChatStreamState } from '@/services/chatStreamManager'

interface Message {
  role: 'user' | 'assistant'
  content: string
  isTemporary?: boolean
  toolCalls?: any[]
  streamingPhase?: any
  [key: string]: any
}

interface Args {
  streamState: ChatStreamState
  selectedSessionId: string | null
  viewSessionId: string | null
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>
}

export function useChatStreamSync({
  streamState,
  selectedSessionId,
  viewSessionId,
  setMessages,
}: Args) {
  useEffect(() => {
    // An ended answer's last letters and tool block join its bubble here, before useStreamEndSync settles it: the bubble
    // holds what is saved, a stopped answer's queued letters too.
    if (streamState.status === 'idle') return
    const coming = streamState.status === 'streaming'
    if (!streamState.sessionId) return
    if (selectedSessionId !== streamState.sessionId) return
    if (viewSessionId !== selectedSessionId) return

    setMessages((prev) => {
      const tempAssistantIndex = prev.findIndex((msg) => msg.role === 'assistant' && msg.isTemporary)

      if (tempAssistantIndex !== -1) {
        const updated = [...prev]
        updated[tempAssistantIndex] = {
          ...updated[tempAssistantIndex],
          content: streamState.content,
          toolCalls: streamState.toolCalls && streamState.toolCalls.length > 0 ? [...streamState.toolCalls] : undefined,
          streamingPhase: streamState.streamingPhase ?? updated[tempAssistantIndex].streamingPhase,
          maskValues: streamState.maskValues,
          queued: coming && streamState.queued,
        }
        return updated
      }

      if (!coming) return prev

      // the saved list may hold this turn's answer before the end of its stream comes
      const [question, answered] = prev.slice(-2)
      if (streamState.savedUpTo != null && question?.role === 'user' && question.content === streamState.userMessage
        && question.id > streamState.savedUpTo && answered?.role === 'assistant') return prev

      // DB에는 아직 assistant 메시지가 없을 수 있으므로, 임시 assistant 메시지를 추가한다.
      const nextMessages = [...prev]
      // the question goes above its answer unless it is the list's last message already (saved, or sent from here)
      const last = nextMessages[nextMessages.length - 1]
      if (streamState.userMessage && !(last?.role === 'user' && last.content === streamState.userMessage)) {
        nextMessages.push({
          role: 'user',
          content: streamState.userMessage,
          isTemporary: true,
        })
      }
      nextMessages.push({
        role: 'assistant',
        content: streamState.content,
        isTemporary: true,
        toolCalls: streamState.toolCalls && streamState.toolCalls.length > 0 ? [...streamState.toolCalls] : undefined,
        streamingPhase: streamState.streamingPhase ?? 'waiting',
        queued: streamState.queued,
      })
      return nextMessages
    })
  }, [selectedSessionId, streamState, viewSessionId, setMessages])
}
