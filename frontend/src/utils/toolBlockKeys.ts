// Keys that move between the tool calls inside one answer (the disclosure buttons of MarkdownDisclosure): ] to the
// next one, [ to the one before. Enter or Space on a focused button opens or closes it, as a button does. The keys do
// nothing in a text field, with a modifier held, or when the answer has no tool call, so typing and the console's
// other keys are as they were.

import type { KeyboardEvent } from 'react'

export const NEXT_KEY = ']'
export const PREVIOUS_KEY = '['

// Where focus goes: from the button at `current` (-1 when focus is elsewhere in the answer) one step in `direction`
// (1 or -1). The ends do not wrap; from outside the buttons ] goes to the first and [ to the last.
export function nextToolBlock(count: number, current: number, direction: 1 | -1): number | null {
  if (count <= 0) return null
  if (current < 0) return direction === 1 ? 0 : count - 1
  const next = current + direction
  return next < 0 || next >= count ? null : next
}

export function isToolBlockKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return (e.key === NEXT_KEY || e.key === PREVIOUS_KEY) && !e.ctrlKey && !e.metaKey && !e.altKey
}

export function inTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || !el.tagName) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true
}

// The key handler of the element that holds an answer (AI Chat's bubble, the floating chat's answer box).
export function onToolBlockKey(e: KeyboardEvent<HTMLElement>): void {
  if (!isToolBlockKey(e) || inTextField(e.target)) return
  const buttons = visibleToolButtons(e.currentTarget)
  const target = nextToolBlock(buttons.length, buttons.findIndex((b) => b === document.activeElement), e.key === NEXT_KEY ? 1 : -1)
  if (target === null) return
  e.preventDefault()
  buttons[target].focus()
}

// The buttons that can take focus now: a closed block's inner buttons sit in an inert region and are left out.
export function visibleToolButtons(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button.md-summary')).filter((b) => !b.closest('[inert]'))
}
