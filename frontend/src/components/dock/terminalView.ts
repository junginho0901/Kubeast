import { modalOpen } from '@/hooks/useModalStack'

/** Fits the terminal to its box, unless the box is not drawn (a hidden window measures as nothing). */
export function fitIfDrawn(fit: { fit: () => void }, box: HTMLElement | null): void {
  if (box && box.clientWidth > 0 && box.clientHeight > 0) fit.fit()
}

/** Takes the focus as the shell connects, but not from a field the person went on typing in meanwhile. */
export function focusIfHere(term: { focus: () => void }, box: HTMLElement | null, shown: boolean): void {
  if (!shown || modalOpen()) return
  const at = document.activeElement
  if (!at || at === document.body || box?.closest?.('[data-dock-window]')?.contains(at)) term.focus()
}

/** Calls back when the box changes its size, so also as a hidden window is shown. Returns what stops it. */
export function watchSize(box: HTMLElement | null, changed: () => void): () => void {
  if (!box || typeof ResizeObserver === 'undefined') return () => {}
  const observer = new ResizeObserver(changed)
  observer.observe(box)
  return () => observer.disconnect()
}
