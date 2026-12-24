// What a screen may hand to AI Chat through the router's state when it sends the person there: a session to open
// (`session`, the id of a conversation, 64 characters at most) and a text for the input box (`draft`, 8 000 at most).
// Neither is in the address, and nothing is sent: the person reads the text and presses send.

export const MAX_SESSION_ID = 64
export const MAX_DRAFT = 8000

export interface AIChatRouteState {
  session: string | null
  draft: string | null
}

export function routeStateOf(state: unknown): AIChatRouteState {
  const s = state && typeof state === 'object' ? (state as Record<string, unknown>) : {}
  const session = typeof s.session === 'string' && s.session !== '' && s.session.length <= MAX_SESSION_ID ? s.session : null
  const draft = typeof s.draft === 'string' && s.draft !== '' && s.draft.length <= MAX_DRAFT ? s.draft : null
  return { session, draft }
}
