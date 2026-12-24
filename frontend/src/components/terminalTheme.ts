import { terminalContrast, type ColorMode } from '@/utils/colorMode'

// The terminals' colours: SEED's dark palette (@seed-design/css 3.7.1), dark in every mode. xterm takes literal
// colours, not CSS variables. High contrast keeps a black ground; minimumContrastRatio does the rest there.
export function terminalTheme(highContrast = false) {
  return {
    background: highContrast ? '#000000' : '#16171b',
    foreground: '#e9eaec',
    cursor: '#f3f4f5',
    cursorAccent: '#16171b',
    selectionBackground: '#4a4f59',
    black: '#2b2e35',
    red: '#ff6e60',
    green: '#22b27f',
    yellow: '#ca901c',
    blue: '#41a2f9',
    magenta: '#a78df0',
    cyan: '#83bcf9',
    white: '#dcdee3',
    brightBlack: '#868b94',
    brightRed: '#ffa299',
    brightGreen: '#35ce9a',
    brightYellow: '#dab156',
    brightBlue: '#83bcf9',
    brightMagenta: '#beadf2',
    brightCyan: '#b8d9fc',
    brightWhite: '#ffffff',
  }
}

/** A terminal left open takes the colours of the mode chosen since: xterm reads its theme again only when it is given a new one. */
export function recolourTerminal(term: { options: { theme?: object; minimumContrastRatio?: number } } | null, mode: ColorMode): void {
  if (!term) return
  term.options.minimumContrastRatio = terminalContrast(mode)
  term.options.theme = terminalTheme(mode === 'hc')
}
