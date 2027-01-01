import i18next from 'i18next'
import remarkGfm from 'remark-gfm'
import { defaultUrlTransform, type Options } from 'react-markdown'

interface MarkdownNode {
  type: string
  value?: string
  url?: string
  position?: { end: { offset?: number } }
  children?: MarkdownNode[]
}

// A link somebody wrote as one has `](…)` after its words. A bare address ends where its words end and <address> one
// character later; one GFM found in the text afterwards has no position. The positions alone tell them apart, so this
// holds where the parser read other letters than the file's (chatMarkdown readOpenHtmlAsWords).
function addressesIn(parent: MarkdownNode) {
  if (!parent.children) return
  parent.children = parent.children.flatMap((child) => {
    // taken first: an <address> at the end of a link's words becomes letters with no position
    const words = child.children?.at(-1)
    addressesIn(child)
    if (child.type !== 'link') return [child]
    const end = child.position?.end.offset
    const after = words ? (end ?? NaN) - (words.position?.end.offset ?? NaN) : Infinity
    if (end !== undefined && after > 1) return [child]
    if (after !== 1) return child.children ?? []
    // a console link opens a window here and leaves nowhere
    if (child.url?.startsWith('kubest://')) return [child]
    return [{ type: 'text', value: '<' }, ...(child.children ?? []), { type: 'text', value: '>' }]
  })
}

// An address a model wrote as letters or as <address> stays letters: it may be one it read in the cluster and is warning
// about, and GFM would make it a link to press.
const plainAddresses = () => (tree: MarkdownNode) => addressesIn(tree)

// GFM striking text out only between ~~two tildes~~: answers write ranges as 10~14%, and the default (one tilde) struck
// out everything between two such ranges. Alone it is for text a person wrote or chose to draw (dashboard panels).
export const GFM_PLUGINS = [[remarkGfm, { singleTilde: false }]] satisfies NonNullable<Options['remarkPlugins']>

// For AI answers and reports.
export const REMARK_PLUGINS = [...GFM_PLUGINS, plainAddresses] satisfies NonNullable<Options['remarkPlugins']>

const hostOf = (host: string) => host.replace(/\.$/, '')

// An image on the console's own host would be a request carrying the viewer's session, so only another host's keeps its address.
export function aiImageSrc(url: string): string | null {
  const page = globalThis.location
  try {
    const at = new URL(defaultUrlTransform(url), page?.href)
    return (at.protocol === 'http:' || at.protocol === 'https:') && hostOf(at.hostname) !== hostOf(page?.hostname ?? '') ? url : null
  } catch {
    return null
  }
}

interface AnswerNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: AnswerNode[]
}

// the words of an image with no alt where an address would be another link's text
const imageWord = () => i18next.t('aiChat.answerImage', 'image') || 'image'

function linkImages(parent: AnswerNode, inLinkOrHead: boolean) {
  parent.children = parent.children?.map((child) => {
    if (child.type !== 'element' || child.tagName !== 'img') {
      linkImages(child, inLinkOrHead || child.tagName === 'a' || child.tagName === 'summary')
      return child
    }
    const { src, alt, title } = child.properties ?? {}
    const href = typeof src === 'string' ? aiImageSrc(src) : null
    const words = typeof alt === 'string' && alt ? alt : null
    const properties = typeof title === 'string' ? { title } : {}
    if (inLinkOrHead) return { type: 'text', value: words ?? imageWord() }
    if (href) return { type: 'element', tagName: 'a', properties: { ...properties, href }, children: [{ type: 'text', value: words ?? href }] }
    return { type: 'element', tagName: 'span', properties, children: words ? [{ type: 'text', value: words }] : [] }
  })
}

// Drawing AI-written text fetches no image (another host's is a link, the console's own its text); runs before keepLinksInline.
export const imagesAsLinks = () => (tree: AnswerNode) => linkImages(tree, false)

const BLOCKS = new Set(['blockquote', 'details', 'div', 'dl', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul'])

const holdsBlock = (node: AnswerNode): boolean =>
  node.type === 'element' && (BLOCKS.has(node.tagName ?? '') || (node.children ?? []).some(holdsBlock))

function unwrapLinks(parent: AnswerNode, inSummary: boolean, inLink: boolean) {
  if (!parent.children) return
  parent.children = parent.children.flatMap((child) => {
    const head = inSummary || child.tagName === 'summary'
    const link = child.tagName === 'a'
    unwrapLinks(child, head, inLink || link)
    return link && (head || inLink || child.children?.some(holdsBlock)) ? child.children ?? [] : [child]
  })
}

// An <a> left open takes in every block after it, which would make the rest of the answer and its tool blocks one link. The
// head of a disclosure is a button, whose press would open the link too, and a link inside a link would open in its place.
export const keepLinksInline = () => (tree: AnswerNode) => unwrapLinks(tree, false, false)
