const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(',')

// The visible elements Tab can reach inside root, in order. A control with a negative tabIndex is one the browser's Tab
// skips, such as the hidden input Monaco puts after its editor, and one inside an inert box (a folded menu group), so
// neither is counted as a place Tab goes next.
export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest?.('[inert]'))
}

// Where a window's focus goes as it opens: the Tab stop marked `data-initial-focus` (a confirm's Cancel, its least
// destructive action — W3C APG Dialog), else its first Tab stop.
export function firstFocus(root: HTMLElement): HTMLElement | undefined {
  const list = focusables(root)
  return list.find((el) => el.dataset?.initialFocus !== undefined) ?? list[0]
}

type TabKey = Pick<KeyboardEvent, 'shiftKey' | 'defaultPrevented' | 'preventDefault'>

// Node.DOCUMENT_POSITION_PRECEDING and _FOLLOWING, without the DOM's globals
const BEFORE = 2
const AFTER = 4

/**
 * Tab inside the top-most modal layer, a window (`ModalOverlay`) or the detail drawer (W3C APG Dialog (Modal)), or inside
 * the floating chat over them: past its last control to its first, before its first to its last — also from a place out
 * of the Tab order, such as the drawer's title or the chat's panel — and into it from outside. Between them the browser
 * moves it, and a key an editor took (Monaco indenting) is left alone.
 */
export function keepTabIn(root: HTMLElement, e: TabKey, active: Element | null): void {
  if (e.defaultPrevented) return
  const list = focusables(root)
  if (list.length === 0) {
    e.preventDefault()
    return
  }
  const toward = e.shiftKey ? BEFORE : AFTER
  if (active && root.contains(active) && list.some((el) => el !== active && active.compareDocumentPosition(el) & toward)) return
  e.preventDefault()
  ;(e.shiftKey ? list[list.length - 1] : list[0]).focus()
}

type DialogRoot = Pick<HTMLElement, 'querySelector' | 'setAttribute' | 'getAttribute'>

// A window whose own markup says nothing about being a dialog (the ones that sit straight in ModalOverlay) is made one:
// role, aria-modal and the title it holds as its name. One that already carries role="dialog" inside is left to it.
export function markDialog(root: DialogRoot, label?: string): void {
  if (typeof root.querySelector !== 'function' || typeof root.setAttribute !== 'function') return
  if (root.querySelector('[role="dialog"], [role="alertdialog"]')) return
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  if (label) root.setAttribute('aria-label', label)
  if (root.getAttribute('aria-label') || root.getAttribute('aria-labelledby')) return
  const heading = root.querySelector('h1, h2, h3') as HTMLElement | null
  if (!heading) return
  if (!heading.id) heading.id = `modal-title-${Math.random().toString(36).slice(2, 9)}`
  root.setAttribute('aria-labelledby', heading.id)
}
