// A "Logs" action of the diagnosis ("What is wrong") asks the Pod drawer's Logs section to show one container's log, the
// one before its last restart where the container restarted. The section listens; nothing is read until it has the request.

import { createContext } from 'react'

export const LOG_REQUEST_EVENT = 'kubeast:log-request'

/** Which drawer or Dock window a request is made in: only the Logs section of the same one hears it. */
export type LogScope = 'drawer' | number
export const LogScopeContext = createContext<LogScope>('drawer')

export interface LogRequest {
  container?: string
  previous?: boolean
}

export function requestLogs(request: LogRequest, scope: LogScope = 'drawer'): void {
  window.dispatchEvent(new CustomEvent<LogRequest & { scope: LogScope }>(LOG_REQUEST_EVENT, { detail: { ...request, scope } }))
}
