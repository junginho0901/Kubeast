// The cluster the object links of one chat answer or investigation report are about, which MarkdownLink compares with
// the selected one. A conversation goes on across a switch, each question running on the cluster selected then, so an
// answer's cluster is its own calls' (`access.cluster`), not the conversation's. undefined: the link stands in no answer
// or report; null: the cluster is not known.

import { createContext, useContext } from 'react'

export const ChatAnswerClusterContext = createContext<string | null | undefined>(undefined)

export function useChatAnswerCluster(): string | null | undefined {
  return useContext(ChatAnswerClusterContext)
}

/** The one cluster an answer's calls ran on; null when none names one or they name several. */
export function answerCluster(toolCalls: readonly unknown[] | null | undefined): string | null {
  const named = new Set<string>()
  for (const call of toolCalls ?? []) {
    const cluster = (call as { access?: { cluster?: unknown } } | null)?.access?.cluster
    if (typeof cluster === 'string' && cluster) named.add(cluster)
  }
  return named.size === 1 ? [...named][0] : null
}
