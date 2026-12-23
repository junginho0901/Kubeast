// The cluster the conversation a chat shows was started on (the session's cluster_id), which each chat gives the
// actions under its graphs: null while it is not known (a new conversation before its detail is read, or one started
// on no cluster).

import { createContext, useContext } from 'react'

export const ChatSessionClusterContext = createContext<string | null>(null)

export function useChatSessionCluster(): string | null {
  return useContext(ChatSessionClusterContext)
}
