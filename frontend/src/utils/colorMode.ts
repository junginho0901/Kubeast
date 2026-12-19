import { useSyncExternalStore } from 'react'

// The console's colour mode, chosen on the Account page and kept in this browser (DESIGN.md "Colour modes"):
// 'default' the navy of the sign-in page, 'dark' a neutral grey, 'light' an off-white, 'contrast' near-black on
// white at 7:1. It is the
// data-color-mode attribute on <html>; public/color-mode.js sets it from the same key before the first paint
// (the gateway's CSP allows scripts from 'self' only), so a reload does not flash the default colours; should that
// file not have run, the app sets it when it starts (restoreColorMode).

export type ColorMode = 'default' | 'dark' | 'light' | 'contrast'
export const COLOR_MODES: ColorMode[] = ['default', 'dark', 'light', 'contrast']

export const COLOR_MODE_KEY = 'kubeast.colorMode'
const listeners = new Set<() => void>()

export function getColorMode(): ColorMode {
  try {
    const v = localStorage.getItem(COLOR_MODE_KEY)
    if (v === 'dark' || v === 'light' || v === 'contrast') return v
  } catch {
    /* storage blocked: the default */
  }
  return 'default'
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
}

export function setColorMode(mode: ColorMode): void {
  try {
    if (mode === 'default') localStorage.removeItem(COLOR_MODE_KEY)
    else localStorage.setItem(COLOR_MODE_KEY, mode)
  } catch {
    /* storage blocked: this page only */
  }
  applyColorMode(mode)
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // another tab changed it: follow
  const onStorage = (e: StorageEvent) => {
    if (e.key !== COLOR_MODE_KEY) return
    applyColorMode(getColorMode())
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

// Terminals stay dark in every mode; in high contrast xterm moves a glyph colour until it keeps 7:1 on the ground.
export function terminalContrast(mode: ColorMode): number {
  return mode === 'contrast' ? 7 : 1
}

// The editors are called with Monaco's dark theme; light takes its light one and high contrast `hc-light`.
export function editorTheme(mode: ColorMode, theme: string | undefined): string | undefined {
  if (theme !== 'vs-dark') return theme
  if (mode === 'light') return 'vs'
  return mode === 'contrast' ? 'hc-light' : theme
}

export function searchTheme(mode: ColorMode): string {
  if (mode === 'light') return 'kubeast-search-light'
  return mode === 'contrast' ? 'kubeast-search-contrast' : 'kubeast-search'
}

export function useColorMode(): ColorMode {
  return useSyncExternalStore(subscribe, getColorMode, () => 'default')
}
