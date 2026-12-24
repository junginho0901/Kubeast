// A "Logs" action of the diagnosis ("What is wrong") asks the Pod drawer's Logs section to show one container's log, the
// one before its last restart where the container restarted. The section listens; nothing is read until it has the request.

export const LOG_REQUEST_EVENT = 'kubeast:log-request'

export interface LogRequest {
  container?: string
  previous?: boolean
}

export function requestLogs(request: LogRequest): void {
  window.dispatchEvent(new CustomEvent<LogRequest>(LOG_REQUEST_EVENT, { detail: request }))
}
