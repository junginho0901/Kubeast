import { lazy, Suspense } from 'react'
import { flushSync } from 'react-dom'
import { Trans } from 'react-i18next'
import type { EditorProps, OnChange } from '@monaco-editor/react'
import { baseColorMode, useColorMode } from '@/utils/colorMode'
import { codeEditorTheme } from './highContrastTheme'

export type { EditorProps, Monaco, OnMount, BeforeMount } from '@monaco-editor/react'

const MonacoEditor = lazy(() => import('./MonacoEditor'))

// The library writes `value` over the editor's text whenever the two differ. A `value` rendered after more keys is the
// text before them, so each edit is rendered at once and `value` is the text again before the next key. A flush event is
// the library's own: it sets a read-only editor's new `value` in an effect, where flushSync renders nothing.
const renderedAtOnce = (onChange: OnChange): OnChange => (text, event) => {
  if (event.isFlush) onChange(text, event)
  else flushSync(() => onChange(text, event))
}

// Drop-in for `@monaco-editor/react`'s Editor that loads monaco on first use. In the light colour mode the dark
// theme becomes Monaco's light one, in High contrast the theme of highContrastTheme.ts.
export default function CodeEditor(props: EditorProps) {
  const colorMode = baseColorMode(useColorMode())
  const theme = codeEditorTheme(colorMode, props.theme)
  const { value, onChange } = props
  // A field help, a suggestion list: drawn from the page, not inside the editor's box, so a drawer's scroll area or its
  // top bar does not cut or cover it. A page may still set the option itself.
  const options = { fixedOverflowWidgets: true, ...props.options }
  const fallback = props.loading ?? (
    <div className="p-3 text-xs text-fg-neutral-muted"><Trans i18nKey="common.loadingEditor" defaults="Loading editor..." /></div>
  )
  return (
    <Suspense fallback={fallback}>
      <MonacoEditor {...props} options={options} theme={theme} onChange={value !== undefined && onChange ? renderedAtOnce(onChange) : onChange} />
    </Suspense>
  )
}
