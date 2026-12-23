// The actions the modules on put under a chat answer's graph (modules/registry chatChartActions), which the layout
// gives both chats: none while no module on has one, so a console without such a module draws its graphs as before.

import { createContext, useContext } from 'react'
import type { ChatChartAction } from '@/modules/contract'

const NONE: readonly ChatChartAction[] = []

export const ChatChartActionsContext = createContext<readonly ChatChartAction[]>(NONE)

export function useChatChartActions(): readonly ChatChartAction[] {
  return useContext(ChatChartActionsContext)
}
