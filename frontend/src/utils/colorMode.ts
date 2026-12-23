import { useSyncExternalStore } from 'react'

// The console's colour mode, chosen on the Account page and kept in this browser (DESIGN.md "Colour modes"):
// 'default' the navy of the sign-in page, 'dark' a neutral grey, 'light' an off-white, 'hc' a black with 7:1 text. It is the
// data-color-mode attribute on <html>; public/color-mode.js sets it from the same key before the first paint
// (the gateway's CSP allows scripts from 'self' only), so a reload does not flash the default colours; should that
// file not have run, the app sets it when it starts (restoreColorMode).

export type ColorMode = 'default' | 'dark' | 'light' | 'hc'
export const COLOR_MODES: ColorMode[] = ['default', 'dark', 'light', 'hc']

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
    if (v === 'default' || v === 'dark' || v === 'light' || v === 'hc') return v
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
  if (mode === 'default') delete root.dataset.colorMode
  else root.dataset.colorMode = mode
}

// main.tsx, before the first render: <html> takes the stored mode when public/color-mode.js did not put it there (a
// load that failed or was blocked); when it did, nothing is written.
export function restoreColorMode(): void {
  const mode = getColorMode()
  if ((document.documentElement.dataset.colorMode ?? 'default') !== mode) applyColorMode(mode)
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
