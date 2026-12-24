import { join } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { HC_COLOURS, HC_GROUND, HC_RULES, HC_THEME, codeEditorTheme } from './highContrastTheme'

// The code editors in the High contrast mode (SC 1.4.6): every colour of the theme on its black ground, comments too.

type Colour = { r: number; g: number; b: number; a: number }
const check = createRequire(import.meta.url)(join(process.cwd(), 'scripts', 'token-contrast.mjs')) as {
  tokenColour: (spec: string, vars: Map<string, string>) => Colour
  ratio: (fg: Colour, bg: Colour) => number
}
const at = (fg: string) => check.ratio(check.tokenColour(fg, new Map()), check.tokenColour(HC_GROUND, new Map()))

describe('the High contrast code editor theme', () => {
  it('holds every token colour, comments and strings included, to 7:1 on its ground', () => {
    const below = HC_RULES.filter((r) => at(`#${r.foreground}`) < 7).map((r) => `${r.token || 'text'} ${at(`#${r.foreground}`).toFixed(2)}`)
    expect(HC_RULES.find((r) => r.token === 'comment')).toBeDefined()
    expect(below).toEqual([])
  })

  it('holds the text and the line numbers to 7:1 too', () => {
    for (const key of ['editor.foreground', 'editorLineNumber.foreground', 'editorLineNumber.activeForeground', 'editorCursor.foreground']) {
      expect(at(HC_COLOURS[key]), key).toBeGreaterThanOrEqual(7)
    }
    expect(HC_COLOURS['editor.background']).toBe(HC_GROUND)
  })

  it('is the theme a CodeEditor takes in this mode for the dark one it is given, and only then', () => {
    expect(codeEditorTheme('hc', 'vs-dark')).toBe(HC_THEME)
    expect(codeEditorTheme('light', 'vs-dark')).toBe('vs')
    expect(codeEditorTheme('default', 'vs-dark')).toBe('vs-dark')
    expect(codeEditorTheme('dark', 'vs-dark')).toBe('vs-dark')
    expect(codeEditorTheme('hc', 'vs')).toBe('vs')
    expect(codeEditorTheme('hc', undefined)).toBeUndefined()
  })
})
