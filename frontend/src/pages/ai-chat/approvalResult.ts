import type { ToolApproval } from '@/services/api/ai'

type Tr = (key: string, fallback: string) => string

// What a finished approval card says: a sentence ai-service itself wrote (an interrupted run, a call closed unrun) in
// the reader's language from its `result_key`, the server's English for a key this screen does not know; anything else
// is the tool's output, shown as it came.
export function approvalResult(approval: Pick<ToolApproval, 'result' | 'result_key'> | null, t: Tr): { text: string; sentence: boolean } | null {
  if (!approval?.result) return null
  if (!approval.result_key) return { text: approval.result, sentence: false }
  return { text: t(`aiChat.approval.result.${approval.result_key}`, approval.result), sentence: true }
}
