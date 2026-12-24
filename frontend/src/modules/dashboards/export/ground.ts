// The ground colour of a picture: the one the screen has under the element now, in the colour mode on (default, dark,
// light or hc, the data-color-mode of <html>). The element's own background and its parents' are read as the browser
// computes them, the first one that is not see-through wins (<html> carries the page ground, --color-slate-900);
// when none can be read, the ground of the mode itself, as index.css sets it.

export const MODE_GROUND: Record<'default' | 'dark' | 'light' | 'hc', string> = { default: '#0d1119', dark: '#141414', light: '#f5f7f8', hc: '#000000' }

/** True for a colour with no strength: empty, transparent, or an alpha of 0 (rgba(0, 0, 0, 0), `rgb(0 0 0 / 0)`). */
export function seeThrough(c: string): boolean {
  const v = c.trim().toLowerCase()
  if (v === '' || v === 'transparent') return true
  const m = /^rgba?\(([^)]*)\)$/.exec(v) ?? /^color\(([^)]*)\)$/.exec(v)
  if (!m) return false
  const slash = m[1].split('/')
  const a = slash.length > 1 ? slash[1].trim() : m[1].split(',').length === 4 ? m[1].split(',')[3].trim() : '1'
  const n = a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a)
  return Number.isFinite(n) && n === 0
}

/** The first colour of the list (the element first, then its parents) that is not see-through; else the mode's own ground. */
export function groundFrom(colors: string[], mode: string | undefined): string {
  const hit = colors.find((c) => !seeThrough(c))
  if (hit) return hit.trim()
  return MODE_GROUND[mode === 'dark' || mode === 'light' || mode === 'hc' ? mode : 'default']
}

/** The ground under the element on the screen now. */
export function groundOf(el: HTMLElement): string {
  const colors: string[] = []
  for (let n: HTMLElement | null = el; n; n = n.parentElement) colors.push(getComputedStyle(n).backgroundColor)
  return groundFrom(colors, document.documentElement.dataset.colorMode)
}
