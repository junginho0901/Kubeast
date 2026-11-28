import type { ToolApproval } from '@/services/api/ai'

type Tr = (key: string, fallback: string) => string

// What a finished approval card says: a sentence ai-service itself wrote (an interrupted run, a call closed unrun, a run
// that came back after its approval was ended) in the reader's language from its `result_key`, the server's English for
// a key this screen does not know; anything else is the tool's output, shown as it came. A keyed result is its sentence,
// then, after a blank line, the tool's output when the run gave one.
export function approvalResult(approval: Pick<ToolApproval, 'result' | 'result_key'> | null, t: Tr): { text: string; sentence: boolean; output?: string } | null {
  if (!approval?.result) return null
  if (!approval.result_key) return { text: approval.result, sentence: false }
  const [said, ...rest] = approval.result.split('\n\n')
  const text = t(`aiChat.approval.result.${approval.result_key}`, said)
  const output = rest.join('\n\n')
  return output ? { text, sentence: true, output } : { text, sentence: true }
}
