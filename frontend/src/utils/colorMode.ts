import { useSyncExternalStore } from 'react'

// The console's colour mode, chosen on the Account page and kept in this browser (DESIGN.md "Colour modes"):
// 'default' the navy of the sign-in page, 'dark' a neutral grey, 'light' an off-white, 'hc' a black with 7:1 text. It is the
// data-color-mode attribute on <html>; public/color-mode.js sets it from the same key before the first paint
// (the gateway's CSP allows scripts from 'self' only), so a reload does not flash the default colours; should that
// file not have run, the app sets it when it starts (restoreColorMode).

type BaseColorMode = 'default' | 'dark' | 'light' | 'hc'

// A light or dark ground with an accent of its own. <html> takes the ground as data-color-mode and the accent
// as data-accent, so code asks "light or dark" without knowing the accents. A new accent: a line here, the same line in
// public/color-mode.js, its variables in ui-theme.css and its name on the Account page.
const ACCENT_MODES = {
  carrot: { base: 'light', accent: 'carrot' },
  'carrot-dark': { base: 'dark', accent: 'carrot' },
  green: { base: 'light', accent: 'green' },
  'green-dark': { base: 'dark', accent: 'green' },
} as const
type AccentMode = keyof typeof ACCENT_MODES

export type ColorMode = BaseColorMode | AccentMode
export const COLOR_MODES: ColorMode[] = ['default', 'dark', 'light', 'hc', ...(Object.keys(ACCENT_MODES) as AccentMode[])]

const isAccentMode = (mode: ColorMode): mode is AccentMode => Object.prototype.hasOwnProperty.call(ACCENT_MODES, mode)

export function baseColorMode(mode: ColorMode): BaseColorMode {
  return isAccentMode(mode) ? ACCENT_MODES[mode].base : mode
}

export function accentOf(mode: ColorMode): string | undefined {
  return isAccentMode(mode) ? ACCENT_MODES[mode].accent : undefined
}

// The colour the page's accent gives a part drawn outside CSS (canvas, the icon); '' with no accent.
export function accentColor(name: '--acc-icon' | '--acc-solid' | '--acc-solid-pressed' | '--acc-particle'): string {
  if (typeof getComputedStyle !== 'function' || !document.documentElement?.dataset?.accent) return ''
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

// public/icon.svg, in the accent's colour when the mode has one.
export function brandIcon(): string {
  const fill = accentColor('--acc-icon')
  if (!fill) return '/icon.svg'
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    `<path fill="${fill}" d="M27.50 4.17 Q32.00 2.00 36.50 4.17 L51.73 11.50 Q56.24 13.67 57.35 18.55 L61.11 35.02 Q62.22 39.90 59.11 43.81 ` +
    'L48.57 57.02 Q45.45 60.93 40.45 60.93 L23.55 60.93 Q18.55 60.93 15.43 57.02 L4.89 43.81 Q1.78 39.90 2.89 35.02 L6.65 18.55 Q7.76 13.67 12.27 11.50 Z"/>' +
    '<g transform="translate(0 1.5)"><path fill="#fff" d="M17 13 L27.5 23.5 L36.5 23.5 L47 13 L50 34 L32 53 L14 34 Z"/>' +
    '<g fill="#0f172a"><path d="M20.5 32.5 L28 34.5 L23 37.5 Z"/><path d="M43.5 32.5 L36 34.5 L41 37.5 Z"/>' +
    '<path d="M28 43 L36 43 L32 47.5 Z"/></g></g></svg>'
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

export const COLOR_MODE_KEY = 'kubeast.colorMode'
const listeners = new Set<() => void>()

// A choice always wins, "default" too (it is stored, so a person who chose the navy is told from one who chose
// nothing). With nothing chosen the first mode follows the system: High contrast when it asks for more contrast
// (prefers-contrast: more), else the default.
export function prefersMoreContrast(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-contrast: more)').matches
  } catch {
    return false
  }
}

// What was chosen on this page while the browser would not keep it (storage blocked): the choice still wins over the system.
let chosenHere: ColorMode | null = null

/** For tests: forget a choice kept in this page's memory. */
export function forgetColorModeChoiceMadeHere(): void {
  chosenHere = null
}

function chosenMode(): ColorMode | null {
  // a choice the browser would not keep is the newest one, even when an older value is still stored
  if (chosenHere) return chosenHere
  try {
    const v = localStorage.getItem(COLOR_MODE_KEY)
    if (COLOR_MODES.includes(v as ColorMode)) return v as ColorMode
    if (v === 'contrast') return 'hc' // 0.8.4's name for High contrast
  } catch {
    /* storage blocked: nothing kept */
  }
  return chosenHere
}

export function getColorMode(): ColorMode {
  return chosenMode() ?? (prefersMoreContrast() ? 'hc' : 'default')
}

// The system's setting changes while the console is open: with nothing chosen the colours follow it, and the
// Account page's choice is read again; a choice is never touched. One listener for the page.
let watching = false
export function watchSystemContrast(): void {
  if (watching || typeof window === 'undefined') return
  try {
    window.matchMedia('(prefers-contrast: more)').addEventListener('change', () => {
      if (chosenMode()) return
      applyColorMode(getColorMode())
      listeners.forEach((l) => l())
    })
    watching = true
  } catch {
    /* no matchMedia: nothing to follow */
  }
}

// Terminals stay dark in every mode; in High contrast xterm moves a glyph colour until it keeps 7:1 on the ground.
export function terminalContrast(mode: ColorMode): number {
  return mode === 'hc' ? 7 : 1
}

export function applyColorMode(mode: ColorMode): void {
  const root = document.documentElement
  const base = baseColorMode(mode)
  if (base === 'default') delete root.dataset.colorMode
  else root.dataset.colorMode = base
  const accent = accentOf(mode)
  if (accent) root.dataset.accent = accent
  else delete root.dataset.accent
  // SEED's own variables (its shadows, the grounds of an accent mode) take the brightness from here
  root.dataset.seedColorMode = seedColorMode(base)
  applyFavicon()
}

const seedColorMode = (base: BaseColorMode) => (base === 'light' ? 'light-only' : 'dark-only')

// The tab's icon follows the accent; without one, index.html's own links come back.
function applyFavicon(): void {
  if (typeof document.querySelectorAll !== 'function') return
  const icon = accentColor('--acc-icon') ? brandIcon() : ''
  document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]').forEach((link) => {
    link.dataset.own ??= link.getAttribute('href') ?? ''
    link.setAttribute('href', icon || link.dataset.own)
  })
}

// main.tsx, before the first render: <html> takes the stored mode when public/color-mode.js did not put it there (a
// load that failed or was blocked); when it did, nothing is written.
export function restoreColorMode(): void {
  const mode = getColorMode()
  const root = document.documentElement.dataset
  if ((root.colorMode ?? 'default') !== baseColorMode(mode) || root.accent !== accentOf(mode) || root.seedColorMode !== seedColorMode(baseColorMode(mode))) applyColorMode(mode)
  else if (root.accent) applyFavicon()
  watchSystemContrast()
}

export function setColorMode(mode: ColorMode): void {
  try {
    localStorage.setItem(COLOR_MODE_KEY, mode)
    chosenHere = null
  } catch {
    chosenHere = mode // storage blocked: this page only
  }
  applyColorMode(mode)
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // another tab changed it: follow
  const onStorage = (e: StorageEvent) => {
    if (e.key !== COLOR_MODE_KEY) return
    chosenHere = null // another tab chose and the browser kept it: that is the newest
    applyColorMode(getColorMode())
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useColorMode(): ColorMode {
  return useSyncExternalStore(subscribe, getColorMode, () => 'default')
}

// The Account page picks a brightness and a point colour; one mode is stored. Only light and dark take another
// point colour than blue.
export function modeFor(brightness: BaseColorMode, accent: string): ColorMode {
  return COLOR_MODES.find((m) => isAccentMode(m) && ACCENT_MODES[m].base === brightness && ACCENT_MODES[m].accent === accent) ?? brightness
}

/** The product icon, drawn again when the mode changes. */
export function useBrandIcon(): string {
  useColorMode()
  return brandIcon()
}
