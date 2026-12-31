import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { SessionDetail } from '@/services/api/types'
import type { UseMutationResult } from '@tanstack/react-query'
import { failureText, responseFailure } from '@/utils/failureText'
import type { TFunction } from 'i18next'
import type { Session } from '@/services/api'
import { chatStreamManager, ChatStreamState } from '@/services/chatStreamManager'
import { getAuthHeaders, handleUnauthorized, onSessionChange } from '@/services/auth'
import type { Message } from '../types'
import { markStoppedAnswer } from './useStreamEndSync'
import { useConfirm } from '@/services/confirm'
import type { AttachmentLimits } from '@/services/api/types'
import { attachmentBody, keepFilesOf, type PendingAttachment } from '@/services/chatAttachments'
import type { AttachmentState } from '@/components/ChatAttachments/state'
import { chatErrorText } from '@/utils/chatError'

// AIChat 의 메인 핸들러 swarm: send / stop / new chat / select / delete /
// multi-select 토글 / 일괄 삭제 / select all / deselect all.
//
// handleSend / handleStop 이 가장 무거움. handleSend 는 optimistic session 생성
// (첫 질문에서 UI 깜빡임 제거) 까지 한 함수에서 처리.

const isTempSessionId = (id: string | null) => typeof id === 'string' && id.startsWith('temp:')

// A question the server refused (it took none), its files and the refusal as the stream told it.
interface Refused {
  question: string
  files: PendingAttachment[]
  why: Pick<ChatStreamState, 'error' | 'errorKey' | 'errorArgs'>
}

// A first question whose conversation was still being made when the screen went (a switch of cluster draws it again,
// and react-query then runs nothing that was to send it): the next screen puts it back in its input.
let unsent: { question: string; files: PendingAttachment[] } | null = null
onSessionChange(() => { unsent = null })

interface Params {
  input: string
  setInput: React.Dispatch<React.SetStateAction<string>>
  selectedSessionId: string | null
  setSelectedSessionId: React.Dispatch<React.SetStateAction<string | null>>
  setViewSessionId: React.Dispatch<React.SetStateAction<string | null>>
  setStoppedSessionId: (id: string | null) => void
  setPendingFinalSyncSessionId: (id: string | null) => void
  pinnedSessions: Record<string, Session>
  setPinnedSessions: React.Dispatch<React.SetStateAction<Record<string, Session>>>
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>
  isMultiSelectMode: boolean
  setIsMultiSelectMode: (b: boolean) => void
  selectedSessionIds: Set<string>
  setSelectedSessionIds: React.Dispatch<React.SetStateAction<Set<string>>>
  sessionsList: Session[]
  streamState: ChatStreamState
  isStreaming: boolean
  upsertSessionAtFront: (s: Session, oldId?: string) => void
  createSessionMutation: UseMutationResult<Session, Error, { title: string; optimisticId: string }, { previousSessions: any; optimisticId: string } | undefined>
  deleteSessionMutation: UseMutationResult<unknown, Error, string, unknown>
  // chart ai.attachments on: the question's files
  attachments?: { limits: AttachmentLimits; state: AttachmentState }
  t: TFunction
}

// the questions asked on this page, per query cache: conversation and words
const askedHere = new WeakMap<object, Set<string>>()

export function useChatHandlers({
  input,
  setInput,
  selectedSessionId,
  setSelectedSessionId,
  setViewSessionId,
  setStoppedSessionId,
  setPendingFinalSyncSessionId,
  setPinnedSessions,
  setMessages,
  isMultiSelectMode,
  setIsMultiSelectMode,
  selectedSessionIds,
  setSelectedSessionIds,
  sessionsList,
  streamState,
  isStreaming,
  upsertSessionAtFront,
  createSessionMutation,
  deleteSessionMutation,
  attachments,
  t,
}: Params) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  // why the last stopped answer was not saved; cleared by the next question
  const [stopSaveFailure, setStopSaveFailure] = useState<unknown>(null)
  // the conversation on screen now, which a refusal that comes later is checked against
  const onScreen = useRef(selectedSessionId)
  useEffect(() => {
    onScreen.current = selectedSessionId
  }, [selectedSessionId])
  // the refused questions whose conversation was not on screen when the refusal came, by that conversation: each goes
  // back in the input once its conversation is opened again, and the line under the conversation says why it was not sent
  const refusedAway = useRef(new Map<string, Refused>())
  const [notSent, setNotSent] = useState<{ sessionId: string; why: Refused['why'] } | null>(null)

  // The input is one for every conversation: the question goes back unless something was typed there meanwhile, and its
  // files unless the input holds or reads others.
  const putBack = (back: Pick<Refused, 'question' | 'files'>) => {
    setInput((now) => now || back.question)
    const state = attachments?.state
    if (state && back.files.length > 0 && state.latest().length === 0 && !state.busy()) state.setItems(back.files)
  }

  useEffect(() => {
    if (!unsent) return
    putBack(unsent)
    unsent = null
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the screen is drawn
  }, [])

  const handleStop = async () => {
    const snapshot = chatStreamManager.getState()
    if (!snapshot.sessionId || !snapshot.isStreaming) return


    // 중단된 세션은 현재 UI 상태를 유지하기 위해 DB 동기화를 잠시 막는다.
    setStoppedSessionId(snapshot.sessionId)

    await chatStreamManager.stop()

    // read after stop: the letters still queued for the typewriter are on screen by now, so they are saved too
    const stopped = chatStreamManager.getState()
    const assistantContent = stopped.content
    if (assistantContent) {
      try {
        // DB에 중단된 assistant 메시지만 저장 (user 메시지는 백엔드에서 이미 저장)
        const response = await fetch(`/api/v1/sessions/${snapshot.sessionId}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({
            messages: [
              {
                role: 'assistant',
                content: assistantContent,
                tool_calls: stopped.toolCalls && stopped.toolCalls.length > 0 ? stopped.toolCalls : undefined,
                stopped: true,
                // saved only while its question is the newest message: stopped as it ended, ai-service saved it already
                answers: stopped.userMessage ?? undefined,
              },
            ],
          }),
        })

        if (response.status === 401) {
          handleUnauthorized()
          return
        }

        if (response.ok) {
          setStopSaveFailure(null)
          await queryClient.refetchQueries({ queryKey: ['session', snapshot.sessionId] })
          await queryClient.invalidateQueries({ queryKey: ['sessions'] })
        } else {
          setStopSaveFailure(await responseFailure(response))
        }
      } catch (error) {
        // the stopped answer stays on screen but will not be there when the conversation is opened again: say so
        setStopSaveFailure(error)
      }
    }

    // 임시 플래그 제거하여 현재 화면에 유지, 멈춘 답에는 멈춤 표시
    setMessages((prev) => markStoppedAnswer(prev.map((msg) => ({ ...msg, isTemporary: false }))))
  }

  const handleSend = async (messageToSend?: string) => {
    const message = messageToSend || input.trim()
    if (!message || isStreaming || attachments?.state.busy()) return
    setStopSaveFailure(null)
    setNotSent(null)

    const userMessage = message
    const initialTitle = userMessage.length > 50 ? `${userMessage.slice(0, 50)}...` : userMessage

    setStoppedSessionId(null)
    setPendingFinalSyncSessionId(null)

    const existingRealSessionId =
      selectedSessionId && !isTempSessionId(selectedSessionId) ? selectedSessionId : null

    const optimisticId =
      existingRealSessionId ?? `temp:${Date.now()}-${Math.random().toString(16).slice(2)}`

    if (!existingRealSessionId) {
      setSelectedSessionId(optimisticId)
      setViewSessionId(optimisticId)

      // 세션 목록이 아직 로딩 중이어도, 임시 세션을 즉시 목록에 노출
      const nowIso = new Date().toISOString()
      const optimisticSession: Session = {
        id: optimisticId,
        title: initialTitle || t('aiChat.newChatTitle'),
        created_at: nowIso,
        updated_at: nowIso,
        message_count: 0,
      }
      setPinnedSessions((prev) => ({ ...prev, [optimisticId]: optimisticSession }))
      upsertSessionAtFront(optimisticSession)
    }
    if (existingRealSessionId) {
      setViewSessionId(existingRealSessionId)
    }

    const newMessage: Message = {
      role: 'user',
      content: userMessage,
      isTemporary: true,
    }

    setMessages((prev) => [
      ...prev,
      newMessage,
      { role: 'assistant', content: '', isTemporary: true, streamingPhase: 'waiting' },
    ])
    setInput('')
    // chart ai.attachments: the question's files go with it and leave the input
    const files = attachments ? attachments.state.latest() : []
    if (files.length > 0) attachments?.state.clear()

    // the newest saved message this conversation is known to have, so the screen can tell this turn's saved copy from an
    // earlier one with the same words; a new conversation has none
    const known = existingRealSessionId ? queryClient.getQueryData<SessionDetail>(['session', existingRealSessionId])?.messages : []
    const savedUpTo = known ? known.reduce((newest, m) => Math.max(newest, m.id), 0) : null

    const begin = (sessionIdToUse: string) => {
      // words asked here before may be saved above the newest message known, so that number would not tell the two apart
      const asked = askedHere.get(queryClient) ?? new Set<string>()
      askedHere.set(queryClient, asked)
      const key = `${sessionIdToUse}\n${userMessage}`
      const mark = asked.has(key) ? null : savedUpTo
      asked.add(key)
      if (!attachments) return chatStreamManager.startSessionChat(sessionIdToUse, userMessage, undefined, 0, undefined, mark)
      const keep = files.length > 0 ? keepFilesOf(sessionIdToUse, files) : undefined
      return chatStreamManager.startSessionChat(
        sessionIdToUse,
        userMessage,
        attachmentBody(sessionIdToUse, files, attachments.limits),
        0,
        keep && ((savedQuestion: string) => {
          keep(savedQuestion)
          // the question's bubble shows it as saved, its files as chips
          setMessages((prev) => {
            let at = prev.length - 1
            while (at >= 0 && !(prev[at].role === 'user' && prev[at].isTemporary)) at -= 1
            return at < 0 ? prev : prev.map((m, i) => (i === at ? { ...m, content: savedQuestion } : m))
          })
        }),
        mark,
      )
    }

    const startStream = (sessionIdToUse: string) => {
      void begin(sessionIdToUse).then((outcome) => {
        if (outcome !== 'refused') return
        // the server took no question: it goes back in the box, with its files, while its conversation is still the one
        // on screen (its bubble and the reason show there), else once that conversation is opened again
        const { error, errorKey, errorArgs } = chatStreamManager.getState()
        const back: Refused = { question: userMessage, files, why: { error, errorKey, errorArgs } }
        const asking = onScreen.current === sessionIdToUse || onScreen.current === optimisticId
        if (asking) putBack(back)
        else refusedAway.current.set(sessionIdToUse, back)
      }).catch((error) => {
        console.error('[ERROR] Failed to start streaming:', error)
        setMessages((prev) => prev.filter((msg) => !msg.isTemporary))
        setMessages((prev) => [
          ...prev,
          { role: 'assistant', content: t('aiChat.errorAnswer', { error: failureText(error) }) },
        ])
      })
    }

    if (existingRealSessionId) {
      startStream(existingRealSessionId)
      return
    }

    // 중요: 여기서 await 하면 React 18 batching 때문에 "대화방/말풍선 표시"가
    // 네트워크 응답까지 지연될 수 있어 mutate + callback 으로 분리한다.
    unsent = { question: userMessage, files }
    createSessionMutation.mutate(
      { title: initialTitle, optimisticId },
      {
        onSuccess: (newSession) => {
          unsent = null
          startStream(newSession.id)
          setSelectedSessionId((current: string | null) => (current === optimisticId ? newSession.id : current))
          setViewSessionId((current: string | null) => (current === optimisticId ? newSession.id : current))
        },
        onError: (error) => {
          unsent = null
          console.error('[ERROR] Failed to create session:', error)
          setSelectedSessionId((current: string | null) => (current === optimisticId ? null : current))
          setViewSessionId((current: string | null) => (current === optimisticId ? null : current))
          setPinnedSessions((prev) => {
            const next = { ...prev }
            delete next[optimisticId]
            return next
          })
          setMessages((prev) => prev.filter((msg) => !msg.isTemporary))
          setMessages((prev) => [
            ...prev,
            { role: 'assistant', content: t('aiChat.errorSessionCreate', { error: failureText(error) }) },
          ])
        },
      },
    )
  }

  const handleNewChat = () => {
    setStopSaveFailure(null)
    setNotSent(null)
    // 세션을 미리 생성하지 않고, 선택만 해제 (첫 질문 시 자동 생성)
    setSelectedSessionId(null)
    setViewSessionId(null)
    setStoppedSessionId(null)
    setPendingFinalSyncSessionId(null)
    setPinnedSessions({})
    setMessages([])
  }

  const handleSelectSession = (sessionId: string) => {
    // the "Not saved" line is the conversation it was stopped in
    if (sessionId !== selectedSessionId) setStopSaveFailure(null)
    if (isMultiSelectMode) {
      const newSelected = new Set(selectedSessionIds)
      if (newSelected.has(sessionId)) {
        newSelected.delete(sessionId)
      } else {
        newSelected.add(sessionId)
      }
      setSelectedSessionIds(newSelected)
    } else {
      // 같은 세션 재클릭 시 무시 — setSelectedSessionId(같은 값) 은 useQuery 재실행
      // 안 시키는데 setMessages([]) 만 실행되어 영원히 빈 화면이 되는 버그 방지.
      if (selectedSessionId === sessionId) return

      setSelectedSessionId(sessionId)
      setViewSessionId(sessionId)
      setStoppedSessionId(null)
      setPendingFinalSyncSessionId(null)
      setMessages([])
      // a question of this conversation refused while another was on screen comes back now, and says why
      const back = refusedAway.current.get(sessionId)
      refusedAway.current.delete(sessionId)
      if (back) putBack(back)
      setNotSent(back ? { sessionId, why: back.why } : null)
    }
  }

  const handleDeleteSession = async (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation()
    const isStreamingThisSession = isStreaming && streamState.sessionId === sessionId

    const ok = await confirm({
      title: t('aiChat.deleteTitle', { defaultValue: 'Delete chat' }),
      message: isStreamingThisSession ? t('aiChat.confirmDeleteStreaming') : t('aiChat.confirmDelete'),
      confirmLabel: t('aiChat.delete', { defaultValue: 'Delete' }),
      danger: true,
    })

    if (!ok) return

    if (isStreamingThisSession) {
      await chatStreamManager.stop()
    }

    setStoppedSessionId(null)
    setPendingFinalSyncSessionId(null)
    setPinnedSessions((prev) => {
      const next = { ...prev }
      delete next[sessionId]
      return next
    })
    if (selectedSessionId === sessionId) {
      setSelectedSessionId(null)
      setViewSessionId(null)
      setMessages([])
    }
    deleteSessionMutation.mutate(sessionId)
  }

  const handleToggleMultiSelect = () => {
    setIsMultiSelectMode(!isMultiSelectMode)
    setSelectedSessionIds(new Set())
  }

  const handleDeleteSelected = async () => {
    if (selectedSessionIds.size === 0) return

    const includesStreaming =
      isStreaming && !!streamState.sessionId && selectedSessionIds.has(streamState.sessionId)

    const ok = await confirm({
      title: t('aiChat.deleteTitle', { defaultValue: 'Delete chat' }),
      message: includesStreaming
        ? t('aiChat.confirmDeleteSelectedWithStreaming', { count: selectedSessionIds.size })
        : t('aiChat.confirmDeleteSelected', { count: selectedSessionIds.size }),
      confirmLabel: t('aiChat.delete', { defaultValue: 'Delete' }),
      danger: true,
    })

    if (ok) {
      if (includesStreaming) {
        await chatStreamManager.stop()
      }

      // the first refusal stops here with the selection kept; the list says why (deleteSessionMutation.error)
      try {
        for (const sessionId of selectedSessionIds) {
          if (isTempSessionId(sessionId)) continue
          await deleteSessionMutation.mutateAsync(sessionId)
        }
      } catch {
        return
      }

      setSelectedSessionIds(new Set())
      setIsMultiSelectMode(false)

      if (selectedSessionId && selectedSessionIds.has(selectedSessionId)) {
        setSelectedSessionId(null)
        setViewSessionId(null)
        setStoppedSessionId(null)
        setPendingFinalSyncSessionId(null)
        setPinnedSessions({})
        setMessages([])
      }
    }
  }

  const handleSelectAll = () => {
    if (sessionsList.length > 0) {
      setSelectedSessionIds(new Set(sessionsList.map((s) => s.id).filter((id) => !isTempSessionId(id))))
    }
  }

  const handleDeselectAll = () => {
    setSelectedSessionIds(new Set())
  }

  return {
    stopSaveFailure,
    // why the question put back in the input on opening its conversation was not sent
    notSentReason: notSent && notSent.sessionId === selectedSessionId
      ? chatErrorText(t, notSent.why.error ?? '', notSent.why.errorKey, notSent.why.errorArgs)
      : null,
    handleStop,
    handleSend,
    handleNewChat,
    handleSelectSession,
    handleDeleteSession,
    handleToggleMultiSelect,
    handleDeleteSelected,
    handleSelectAll,
    handleDeselectAll,
  }
}

