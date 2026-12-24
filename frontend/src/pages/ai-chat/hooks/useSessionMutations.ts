import { useEffect, useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { InfiniteData } from '@tanstack/react-query'
import { api, Session } from '@/services/api'
import type { Message } from '../types'

// 세션 3 mutation (create / delete / update title). create 는 optimistic
// session 으로 sidebar 즉시 반영하고, onSuccess 에서 진짜 session 으로 교체.
// 이 dance 는 첫 질문에서 "send → 대화방 표시" 지연을 없애기 위함.

interface Params {
  upsertSessionAtFront: (s: Session, oldId?: string) => void
  setPinnedSessions: React.Dispatch<React.SetStateAction<Record<string, Session>>>
  setViewSessionId: (id: string | null) => void
  setSelectedSessionId: (id: string | null) => void
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>
  selectedSessionId: string | null
}

export function useSessionMutations({
  upsertSessionAtFront,
  setPinnedSessions,
  setViewSessionId,
  setSelectedSessionId,
  setMessages,
  selectedSessionId,
}: Params) {
  const queryClient = useQueryClient()
  const screen = useRef(true)
  useEffect(() => {
    screen.current = true
    return () => { screen.current = false }
  }, [])

  // 세션 생성 (첫 질문에서만 필요)
  const createSessionMutation = useMutation({
    mutationFn: ({ title }: { title: string; optimisticId: string }) => api.createSession(title || 'New chat'),
    onMutate: async ({ title, optimisticId }: { title: string; optimisticId: string }) => {
      // per-cluster 키(['sessions', cluster]) 전부를 스냅샷 — 정확 키 매칭인 getQueryData(['sessions'])
      // 는 죽은 키를 읽어 롤백이 동작하지 않는다.
      const previousSessions = queryClient.getQueriesData<InfiniteData<Session[]>>({ queryKey: ['sessions'] })
      const nowIso = new Date().toISOString()

      const optimisticSession: Session = {
        id: optimisticId,
        title: title || 'New chat',
        created_at: nowIso,
        updated_at: nowIso,
        message_count: 0,
      }

      upsertSessionAtFront(optimisticSession)

      // 즉시 UI에 반영 후, 백그라운드에서 기존 세션 fetch를 취소
      void queryClient.cancelQueries({ queryKey: ['sessions'] })
      setViewSessionId(optimisticId)
      return { previousSessions, optimisticId }
    },
    onSuccess: (newSession, _vars, ctx) => {
      // the screen went while it was made: no question is sent to it (it is back in the input), so the empty one goes
      if (!screen.current) return api.deleteSession(newSession.id).catch(() => undefined)
      // optimistic session을 실제 session으로 교체 (세션 목록 깜빡임 방지)
      if (ctx?.optimisticId) {
        setPinnedSessions((prev) => {
          const next = { ...prev }
          delete next[ctx.optimisticId]
          return next
        })
      }

      upsertSessionAtFront(newSession, ctx?.optimisticId)
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previousSessions) {
        for (const [key, data] of ctx.previousSessions) {
          queryClient.setQueryData(key, data)
        }
      }
      if (ctx?.optimisticId) {
        setPinnedSessions((prev) => {
          const next = { ...prev }
          delete next[ctx.optimisticId]
          return next
        })
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] })
    },
  })

  // 세션 삭제
  const deleteSessionMutation = useMutation({
    mutationFn: (sessionId: string) => api.deleteSession(sessionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] })
      if (selectedSessionId === deleteSessionMutation.variables) {
        setSelectedSessionId(null)
        setMessages([])
      }
    },
  })

  return { createSessionMutation, deleteSessionMutation }
}
