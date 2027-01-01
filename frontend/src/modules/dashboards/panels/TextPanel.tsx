import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'

import { AIMarkdown } from '@/components/AIMarkdown'
import { putValues, wholeValue } from '../variables'
import { tonePieces, type Tone } from '../logview/lineView'
import { codeLanguageOf, optionsOf, type PanelProps } from './common'

const CODE_TONE: Record<Tone, string> = { string: 'text-fg-positive-contrast', number: 'text-fg-warning-contrast', key: 'font-semibold', comment: 'text-fg-neutral-muted' }

function isWebAddress(s: string): boolean {
  try {
    const u = new URL(s)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

// A text panel: its content as Markdown without raw HTML (the HTML mode would run what an imported dashboard holds),
// through the console's Markdown for text it did not write: a link opens in a new tab with
// its host shown, an image is a link, a javascript: address is dropped. The HTML mode is shown as text, the code mode
// as code. The dashboard's variables are written into it, as Grafana does, but as words: the Markdown is read with
// each value held apart and the values go in after (valuesAsWords), so a value from the address or a store makes no
// Markdown, HTML or link of its own.
export default function TextPanel({ panel, writeText }: PanelProps) {
  const { t } = useTranslation()
  const o = optionsOf(panel)
  const mode = typeof o.mode === 'string' ? o.mode : 'markdown'
  const raw = typeof o.content === 'string' ? o.content : ''
  const { text, values } = writeText ? writeText(raw) : { text: raw, values: [] }
  if (mode === 'code') {
    const code = o.code && typeof o.code === 'object' ? (o.code as Record<string, unknown>) : {}
    const body = putValues(text, values)
    // a language Grafana names (json, yaml, sql, ...) colours the strings, numbers, keys and comments of the text; plaintext does not
    const language = codeLanguageOf(o)
    const coloured = language !== 'plaintext'
    const lineOf = (l: string) => (coloured ? tonePieces(l).map((p, k) => (p.tone ? <span key={k} className={CODE_TONE[p.tone]}>{p.text}</span> : p.text)) : l)
    if (code.showLineNumbers === true) {
      return (
        <ol className="h-full list-none overflow-auto font-mono text-xs text-fg-neutral" data-testid="text-panel" data-mode="code" data-language={language} data-line-numbers>
          {body.split('\n').map((l, k) => (
            <li key={k} className="flex gap-2"><span aria-hidden className="w-8 shrink-0 select-none text-right text-fg-neutral-muted">{k + 1}</span><span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{lineOf(l)}</span></li>
          ))}
        </ol>
      )
    }
    return <pre className="h-full overflow-auto whitespace-pre-wrap font-mono text-xs text-fg-neutral" data-testid="text-panel" data-mode="code" data-language={language}>{coloured ? body.split('\n').map((l, k) => <Fragment key={k}>{k > 0 ? '\n' : ''}{lineOf(l)}</Fragment>) : body}</pre>
  }
  return (
    <div className="h-full overflow-auto" data-testid="text-panel" data-mode={mode}>
      {mode === 'html' && <p className="mb-1 text-xs text-fg-neutral-muted">{t('dashboards.panel.htmlAsText')}</p>}
      {mode === 'html'
        ? <pre className="whitespace-pre-wrap font-mono text-xs text-fg-neutral">{putValues(text, values)}</pre>
        : <div className="prose prose-invert prose-sm max-w-none"><AIMarkdown linkAddresses rehypeAfter={[valuesAsWords(values)]}>{text}</AIMarkdown></div>}
    </div>
  )
}

interface DrawnNode {
  type: string
  value?: string
  properties?: Record<string, unknown>
  children?: DrawnNode[]
}

// The held values put back in the drawn Markdown: as words in its text and attributes, and percent-encoded in a link's
// or an image's address, where a value is one part of the address the content wrote.
function valuesAsWords(values: string[]) {
  const words = (s: string) => putValues(s, values)
  const address = (s: string) => {
    // a link address that is one variable and nothing else is that value, as Grafana writes it, when it is a web address
    const whole = wholeValue(s, values)
    return whole !== undefined && isWebAddress(whole) ? whole : putValues(s, values, encodeURIComponent)
  }
  const put = (node: DrawnNode) => {
    if (node.type === 'text' && node.value) node.value = words(node.value)
    const props = node.properties
    if (props) {
      for (const [key, v] of Object.entries(props)) {
        if (typeof v === 'string') props[key] = key === 'href' || key === 'src' ? address(v) : words(v)
        else if (Array.isArray(v)) props[key] = v.map((x) => (typeof x === 'string' ? words(x) : x))
      }
    }
    node.children?.forEach(put)
  }
  return () => (tree: DrawnNode) => put(tree)
}
