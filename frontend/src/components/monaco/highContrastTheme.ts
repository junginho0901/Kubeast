// The code editors in the High contrast colour mode (DESIGN.md "High contrast"): Monaco's own vs-dark has a #1e1e1e
// ground and a comment colour of 4.2:1, so the mode takes the black ground of hc-black and sets every text colour to
// 7:1 or more on it (SC 1.4.6, comments included; highContrastTheme.test.ts holds them to it).

export const HC_THEME = 'kubeast-hc'
export const HC_GROUND = '#000000'

export const HC_RULES = [
  { token: '', foreground: 'ffffff' },
  { token: 'comment', foreground: '9ee6a5' },
  { token: 'string', foreground: 'ffc799' },
  { token: 'string.key.json', foreground: '8fd0ff' },
  { token: 'string.value.json', foreground: 'ffc799' },
  { token: 'keyword', foreground: '8fd0ff' },
  { token: 'number', foreground: 'ffe08a' },
  { token: 'type', foreground: '7ef0e6' },
  { token: 'regexp', foreground: 'ffa8a8' },
  { token: 'delimiter', foreground: 'ffffff' },
  { token: 'tag', foreground: '8fd0ff' },
  { token: 'attribute.name', foreground: '7ef0e6' },
  { token: 'attribute.value', foreground: 'ffc799' },
]

export const HC_COLOURS: Record<string, string> = {
  'editor.background': HC_GROUND,
  'editor.foreground': '#ffffff',
  'editorLineNumber.foreground': '#d6d6d6',
  'editorLineNumber.activeForeground': '#ffffff',
  'editorCursor.foreground': '#ffffff',
  'editor.selectionBackground': '#264f78',
  'editor.selectionForeground': '#ffffff',
  // hc-black draws focus and the active line of its lists in orange: they take the console's blue
  focusBorder: '#8fd0ff',
  contrastActiveBorder: '#8fd0ff',
  'editor.lineHighlightBorder': '#8fd0ff',
  'editorHoverWidget.highlightForeground': '#8fd0ff',
}

/** The theme a CodeEditor draws with: the dark one it is given becomes Monaco's light one in light and this file's in High contrast. */
export function codeEditorTheme(mode: string, theme: string | undefined): string | undefined {
  if (theme !== 'vs-dark') return theme
  if (mode === 'light') return 'vs'
  return mode === 'hc' ? HC_THEME : theme
}

export const HC_THEME_DATA = { base: 'hc-black', inherit: true, rules: HC_RULES, colors: HC_COLOURS } as const
