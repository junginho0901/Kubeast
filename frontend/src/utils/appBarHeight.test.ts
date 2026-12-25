import { describe, expect, it } from 'vitest'

import { srcSources } from '@/testing/srcFiles'

// Under 1024 px a bar of --app-bar-h (3.5rem, SidebarShell) sits above main, so a screen that sizes its own height to the
// window (a calc over 100vh, 100dvh, 100svh or 100lvh as its height or min-height, or a bare h-screen / h-dvh body) takes
// the bar off as well, or the page scrolls by the bar and a list's footer falls below the first screen. A new such height
// without the variable on its line fails here, whatever length it subtracts, whichever way it is written (a class with a
// prefix such as md: or !, a style object, a template, a constant). It is the calc's own class or property that is read:
// a max height (modals, popovers) and a position (top, translate) are not screen heights, and a comment says nothing.
// Not caught: a height written over several lines, one computed in script (innerHeight - 64) and one set in a style sheet
// by a selector other than the height properties.

const CALC_OVER_WINDOW = /calc\(\s*100[dsl]?vh/g
const BARE_CLASS = /(?:^|[\s"'`:!])h-(?:screen|dvh|svh|lvh)(?![\w-])/
const COMMENT = /^\s*(?:\/\/|\*|\/\*)/

// pages drawn outside the Layout (sign-in, first setup, consent): no bar above them
const OUTSIDE_LAYOUT = ['pages/Login', 'pages/OAuthConsent', 'pages/Setup', 'pages/setup/', 'components/PendingApproval', 'components/login/']

// a window height that is not under main: a modal's own height
const NOT_UNDER_MAIN: Array<{ rel: string; has: string; why: string }> = [
  { rel: 'components/ui/Dialog.tsx', has: '100vh-2rem', why: 'the editor-sized window' },
  { rel: 'modules/dashboards/DashboardViewPage.tsx', has: '100vh-12rem', why: 'the enlarged panel inside ModalFrame' },
  { rel: 'components/FloatingAIChat/ChatPanel.tsx', has: '100dvh-var(--app-dock-h', why: 'the floating chat, drawn over the page and capped above the Dock' },
  { rel: 'ui-components.css', has: 'bottom: min(', why: 'where the notices stand, a position and no height' },
  { rel: 'ui-components.css', has: 'max-height: min(70vh, calc(100dvh - var(--app-dock-h', why: 'a menu sheet, drawn over the page and capped above the Dock' },
]

// whether the calc at `at` is a height or min-height: by the class it sits in (h-[ or min-h-[, with any prefix) or, as a
// value of its own, by the property before it; a value with no property (a constant) counts
function calcIsAHeight(line: string, at: number): boolean {
  const before = line.slice(0, at)
  const token = /[^\s"'`]*$/.exec(before)?.[0] ?? ''
  if (token !== '') return /(?:^|[:!])(?:min-)?h-\[[^\]]*$/.test(token)
  const property = /([A-Za-z][\w-]*)['"]?\s*:\s*['"`]?\s*$/.exec(before)?.[1].toLowerCase()
  return property === undefined || property === 'height' || property === 'min-height' || property === 'minheight'
}

const needsBar = (rel: string, line: string) => {
  if (COMMENT.test(line) || line.includes('--app-bar-h')) return false
  if (NOT_UNDER_MAIN.some((x) => x.rel === rel && line.includes(x.has)) || OUTSIDE_LAYOUT.some((p) => rel.startsWith(p))) return false
  return BARE_CLASS.test(line) || [...line.matchAll(CALC_OVER_WINDOW)].some((m) => calcIsAHeight(line, m.index))
}

describe('a screen sized to the window', () => {
  it('takes the narrow bar off its height wherever the source writes a window height', () => {
    const bad = srcSources().flatMap((f) => f.text.split('\n').map((line, i) => ({ at: `${f.rel}:${i + 1}`, line, rel: f.rel }))
      .filter((l) => needsBar(l.rel, l.line))
      .map((l) => l.at))
    expect(bad).toEqual([])
    // the screens that take it off, so a sweep that reads nothing does not pass for a clean one
    expect(srcSources().filter((f) => f.rel.endsWith('.tsx') && /100[dsl]?vh[^\s"'`]*--app-bar-h/.test(f.text)).length).toBeGreaterThan(5)
  })

  it('knows the lines it is looking for, the ways the height was written before included', () => {
    const hit = (s: string) => needsBar('pages/X.tsx', s)
    expect([
      hit('h-[calc(100vh-4rem)]'),
      hit('min-h-[calc(100vh-4rem)]'),
      hit('<div className="flex flex-col h-[calc(100vh-5rem)] gap-4">'),
      hit('h-[calc(100dvh-4rem)]'),
      hit('h-[calc(100svh-4rem)]'),
      hit('min-h-[calc(100lvh-3rem)]'),
      hit('md:h-[calc(100vh-4rem)]'),
      hit('lg:min-h-[calc(100vh-4rem)]'),
      hit('!h-[calc(100vh-4rem)]'),
      hit('md:h-screen'),
      hit("style={{ height: 'calc(100vh - 64px)' }}"),
      hit("style={{ minHeight: 'calc(100vh - 4rem)' }}"),
      hit('height: `calc(100vh - 4rem)`,'),
      hit("const H = 'calc(100vh - 4rem)'"),
      hit('  min-height: calc(100dvh - 4rem);'),
      hit('flex h-screen min-w-0'),
      hit('<div className="h-dvh">'),
      hit('<div className="h-svh">'),
      // a max height on the same line does not hide a real height
      hit('<div className="h-[calc(100vh-4rem)] max-h-[900px]">'),
      hit('<div data-max-height="x" className="h-[calc(100vh-4rem)]">'),
    ]).toEqual(Array(20).fill(true))
    expect([
      hit('h-[calc(100vh-4rem-var(--app-bar-h,0px))]'),
      hit('min-h-screen bg-bg-layer-basement'),
      hit('md:min-h-screen'),
      hit('max-h-[calc(100vh-2rem)]'),
      hit('md:max-h-[calc(100vh-2rem)]'),
      hit('max-height: calc(100vh - 2rem)'),
      hit("style={{ maxHeight: 'calc(100vh - 2rem)' }}"),
      hit('min-h-[calc(100vh_-_var(--app-bar-h,0px))]'),
      hit('  min-height: 100vh;'),
      hit('max-h-[min(60vh,calc(100vh-1rem))]'),
      // a position is not a height; a comment says nothing
      hit('<div className="top-[calc(100vh-5rem)]">'),
      hit('<div className="translate-y-[calc(100vh)]">'),
      hit("style={{ top: 'calc(100vh - 5rem)' }}"),
      hit('// h-[calc(100vh-4rem)] was the height before'),
      hit(' * the page is calc(100vh - 4rem) high'),
    ]).toEqual(Array(15).fill(false))
    // pages with no bar above them and a modal's own height
    expect(needsBar('pages/Login.tsx', 'min-h-screen h-screen')).toBe(false)
    expect(needsBar('pages/OAuthConsent.tsx', 'h-dvh')).toBe(false)
    expect(needsBar('pages/Setup.tsx', 'min-h-[calc(100vh-80px)]')).toBe(false)
    expect(needsBar('components/ui/Dialog.tsx', 'flex h-[calc(100vh-2rem)] w-full')).toBe(false)
  })
})
