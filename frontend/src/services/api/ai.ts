// AI API — tool approvals + optimization (SSE stream).
// suggestOptimizationStream uses raw fetch instead of axios so it can
// consume the response body as a stream of SSE events.

import { uiLang } from '@/utils/uiLang'

import { getAuthHeaders, handleUnauthorized } from '../auth'
import { clusterHeaders } from '../clusterRef'

import { client } from './client'
import type { OptimizationStreamHandlers } from './types'
import { failureText, responseFailure } from '@/utils/failureText'

export interface ToolApproval {
  id: string
  session_id: string
  cluster: string
  tool: string
  args: Record<string, unknown>
  status: 'pending' | 'approved' | 'executed' | 'failed' | 'rejected' | 'expired'
  result: string | null
  // the catalog key of a result ai-service itself wrote ("interrupted", "audit_unavailable", "late_executed", "late_failed"); "" or absent for a tool's output
  result_key?: string
  created_at: string | null
  expires_at: string | null
  decided_at: string | null
}

export type AnswerMarkValue = 'up' | 'down'
export interface AnswerMark {
  value: AnswerMarkValue
  note: string
}
export interface AnswerNotes {
  marks: Record<string, AnswerMark>
  summary: { upto_message_id: number; messages: number; notes: number } | null
}

export const aiApi = {
  // MCP server for external AI agents (chart mcp.enabled): the Settings page shows how to connect.
  // `oauth` is there only while chart mcp.oauth.enabled is on (agents can also sign in through the browser).
  getMCPConfig: async (): Promise<{ enabled: boolean; path: string; write_tools: boolean; oauth: boolean }> => {
    const { data } = await client.get('/ai/mcp/config')
    return { enabled: !!data?.enabled, path: String(data?.path || '/api/v1/ai/mcp'), write_tools: !!data?.write_tools, oauth: !!data?.enabled && !!data?.oauth }
  },

  // AI write-tool approvals (H2): the model's write call waits here until the user decides.
  listToolApprovals: async (sessionId: string): Promise<ToolApproval[]> => {
    const { data } = await client.get('/ai/tool-approvals', { params: { session_id: sessionId } })
    return data
  },
  getToolApproval: async (id: string): Promise<ToolApproval> => {
    const { data } = await client.get(`/ai/tool-approvals/${id}`)
    return data
  },
  approveToolCall: async (id: string): Promise<ToolApproval> => {
    const { data } = await client.post(`/ai/tool-approvals/${id}/approve`, null, { timeout: 90000 })
    return data
  },
  // With a reason the next turn reads it as the person's words; without one the request has no body, as before.
  rejectToolCall: async (id: string, reason?: string): Promise<ToolApproval> => {
    const text = reason?.trim()
    const { data } = text
      ? await client.post(`/ai/tool-approvals/${id}/reject`, { reason: text })
      : await client.post(`/ai/tool-approvals/${id}/reject`)
    return data
  },

  // A person's good (up) or bad (down) mark on an answer; kept for the operator's usage screen, never sent to a model.
  markAnswer: async (sessionId: string, messageId: number, value: AnswerMarkValue, note?: string): Promise<AnswerMark> => {
    const { data } = await client.put(`/ai/sessions/${encodeURIComponent(sessionId)}/messages/${messageId}/feedback`, { value, ...(note ? { note } : {}) })
    return data
  },
  unmarkAnswer: async (sessionId: string, messageId: number): Promise<void> => {
    await client.delete(`/ai/sessions/${encodeURIComponent(sessionId)}/messages/${messageId}/feedback`)
  },
  // The caller's marks on a conversation's answers (by message id) and where its summary of older messages ends.
  getAnswerNotes: async (sessionId: string): Promise<AnswerNotes> => {
    const { data } = await client.get(`/ai/sessions/${encodeURIComponent(sessionId)}/answer-notes`)
    return { marks: data?.marks ?? {}, summary: data?.summary ?? null }
  },

  suggestOptimizationStream: async (namespace: string, handlers: OptimizationStreamHandlers = {}): Promise<void> => {
    const { onObserved, onContent, onUsage, onMeta, onError, onDone, signal } = handlers

    // X-Cluster-Name scopes the observations to the selected cluster (as the chat streams do).
    const headers: Record<string, string> = { Accept: 'text/event-stream', ...getAuthHeaders(), ...clusterHeaders() }

    // lang: the table headings, the prompt and the answer come back in the screen's language
    const response = await fetch(`/api/v1/ai/suggest-optimization/stream?namespace=${encodeURIComponent(namespace)}&lang=${uiLang()}`, {
      method: 'GET',
      headers,
      signal,
    })

    if (response.status === 401) {
      const message = 'Unauthorized'
      onError?.(message)
      handleUnauthorized()
      throw new Error(message)
    }

    if (!response.ok) {
      // the server's reason (its detail — a refusal names what is missing), as the other failure lines read it, and
      // the screen's words for it when the server names them (error_key)
      const failure = (await responseFailure(response)) as { response: { data: { error_key?: unknown } | null } }
      const message = failureText(failure)
      const key = failure.response.data?.error_key
      onError?.(message, typeof key === 'string' ? key : null)
      throw new Error(message)
    }

    if (!response.body) {
      const message = 'No response body'
      onError?.(message)
      throw new Error(message)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let aborted = false
    let sawDone = false

    const processEventBlock = (block: string) => {
      const lines = block.split('\n')
      let didEmit = false
      for (const rawLine of lines) {
        const line = rawLine.trimEnd()
        if (!line.startsWith('data:')) continue
        const payload = line.slice('data:'.length).trim()
        if (!payload) continue
        if (payload === '[DONE]') {
          sawDone = true
          onDone?.()
          return { status: 'done' as const, didEmit }
        }
        try {
          const parsed = JSON.parse(payload) as any
          const kind = typeof parsed?.kind === 'string' ? parsed.kind : undefined
          if (kind === 'usage' && parsed?.usage) {
            onUsage?.(parsed.usage)
            didEmit = true
            continue
          }
          if (kind === 'meta') {
            onMeta?.({ finish_reason: parsed?.finish_reason, max_tokens: parsed?.max_tokens })
            didEmit = true
            continue
          }
          if (parsed?.error != null) {
            onError?.(String(parsed.error), typeof parsed?.error_key === 'string' ? parsed.error_key : null,
              parsed?.error_args && typeof parsed.error_args === 'object' ? parsed.error_args : null)
          }
          if (typeof parsed?.content === 'string') {
            const contentKind = kind ?? 'answer'
            if (contentKind === 'observed') {
              onObserved?.(parsed.content)
            } else {
              onContent?.(parsed.content)
            }
            didEmit = true
          }
        } catch {
          // ignore non-json payload
        }
      }
      return { status: 'continue' as const, didEmit }
    }

    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        for (;;) {
          const sepIndex = buffer.indexOf('\n\n')
          if (sepIndex === -1) break
          const eventBlock = buffer.slice(0, sepIndex)
          buffer = buffer.slice(sepIndex + 2)
          const result = processEventBlock(eventBlock)
          if (result.status === 'done') return
          if (result.didEmit) await new Promise((resolve) => setTimeout(resolve, 0))
        }
      }
    } catch (error) {
      if ((error as any)?.name !== 'AbortError') {
        onError?.(error instanceof Error ? error.message : String(error))
        throw error
      }
      aborted = true
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // ignore
      }
    }

    if (aborted) return
    if (!sawDone) {
      const message = 'Stream ended unexpectedly (missing [DONE])'
      onError?.(message)
      throw new Error(message)
    }
  },
}
