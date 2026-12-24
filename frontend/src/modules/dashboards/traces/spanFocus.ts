// The button that opened a span's pane (a row of the waterfall or a name of the table), found by the span's id.
export const spanButtonOf = (root: ParentNode | null | undefined, spanId: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`button[data-span-id="${spanId.replace(/["\\]/g, '\\$&')}"]`) ?? null

// After a pane is closed the keyboard focus goes back to the button that opened it, not to the page.
export const focusSpanButton = (root: ParentNode | null | undefined, spanId: string): boolean => {
  const button = spanButtonOf(root, spanId)
  if (!button) return false
  button.focus()
  return true
}
