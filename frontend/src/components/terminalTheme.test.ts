import { expect, it } from 'vitest'
import { recolourTerminal, terminalTheme } from './terminalTheme'

it('a terminal left open follows High contrast and comes back from it', () => {
  const term = { options: { theme: terminalTheme(false), minimumContrastRatio: 1 } }
  recolourTerminal(term, 'hc')
  expect(term.options.theme.background).toBe('#000000')
  expect(term.options.minimumContrastRatio).toBe(7)
  recolourTerminal(term, 'default')
  expect(term.options.theme.background).toBe(terminalTheme(false).background)
  expect(term.options.minimumContrastRatio).toBe(1)
})

it('no terminal yet: nothing to colour', () => {
  expect(() => recolourTerminal(null, 'hc')).not.toThrow()
})
