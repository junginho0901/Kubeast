// SEED Design's pressed scale (@seed-design/css 3.7.1, Apache-2.0: feedback/scale), measured once per press.
const PRESSABLE = [
  '.btn', '.btn-row', '.btn-row-danger', '.btn-icon', '.chip', '.tabs > *', '.seg > *', '.switch', '.floating-button',
  '.reaction-button', '.menu-item', '.list-row', '.tile', '.choice-card', '.disclosure > summary', 'button.field',
  "button[type='submit']", "input[type='checkbox']", "input[type='radio']", "[data-testid^='stat-card-']",
  "[data-testid='floating-chat-toggle']",
].join(',')

export function pressScale(width: number, height: number): number {
  const base = Math.max(height, width / 4, 24)
  return (base - 2) / base
}

export function markPress(target: EventTarget | null) {
  const el = (target as Element | null)?.closest?.<HTMLElement>(PRESSABLE)
  if (!el) return
  // offset sizes ignore the scale a running press already applies
  el.style.setProperty('--press-scale', String(pressScale(el.offsetWidth, el.offsetHeight)))
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => markPress(e.target), true)
  document.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') markPress(e.target) }, true)
}
