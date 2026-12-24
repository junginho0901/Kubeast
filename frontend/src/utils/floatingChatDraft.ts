/** The name of the window event that asks the floating chat to open with a draft in its input. */
export const FLOATING_CHAT_DRAFT_EVENT = 'kubeast:floating-chat-draft'

/**
 * Opens the floating chat with `text` in its input, for a screen outside the shell. It sends nothing: the person reads
 * the draft, changes it and sends it. Nothing happens where the chat is not drawn (AI off, or the AI Chat page).
 */
export function openFloatingChatWith(text: string, target: EventTarget = window): void {
  target.dispatchEvent(new CustomEvent<string>(FLOATING_CHAT_DRAFT_EVENT, { detail: text }))
}

/** Listens for the draft event until the returned function is called. */
export function listenForFloatingChatDraft(handler: (text: string) => void, target: EventTarget = window): () => void {
  const listener = (e: Event) => {
    const text = (e as CustomEvent<unknown>).detail
    if (typeof text === 'string') handler(text)
  }
  target.addEventListener(FLOATING_CHAT_DRAFT_EVENT, listener)
  return () => target.removeEventListener(FLOATING_CHAT_DRAFT_EVENT, listener)
}
