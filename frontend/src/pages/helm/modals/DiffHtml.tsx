import { memo } from 'react'
import ReactMarkdown from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize'

// What diff2html writes for the views DiffView asks for, and nothing else: the release's file names and lines are written
// by whoever writes the release, and diff2html's escaping is then not the only thing between them and the page.
const DIFF_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  tagNames: ['br', 'del', 'div', 'ins', 'path', 'span', 'svg', 'table', 'tbody', 'td', 'tr'],
  attributes: {
    '*': [['className', /^d2h-/]],
    path: ['d'],
    svg: ['ariaHidden', 'height', 'viewBox', 'width'],
  },
  // label: the file's Viewed box, which only diff2html's own script shows
  strip: ['label', 'script', 'style'],
}

// The root react-markdown made of no text becomes the diff's HTML, for rehype-raw to read.
function diffRoot(html: string) {
  return () => ({ type: 'root', children: [{ type: 'raw', value: html }] })
}

// diff2html's HTML drawn as the elements read from it, kept to DIFF_SCHEMA by the parser and allow list a chat answer
// goes through (components/chatMarkdown), instead of set as a box's HTML. Read again only when the HTML changes.
export default memo(function DiffHtml({ html }: { html: string }) {
  return <ReactMarkdown rehypePlugins={[[diffRoot, html], rehypeRaw, [rehypeSanitize, DIFF_SCHEMA]]}>{''}</ReactMarkdown>
})
