import ReactMarkdown, { defaultUrlTransform, type Options } from 'react-markdown'

import { MarkdownLink } from '@/components/FloatingAIChat/MarkdownLink'
import { aiImageSrc, imagesAsLinks, keepLinksInline, REMARK_PLUGINS } from '@/utils/markdown'

// Text a model wrote outside the chat (an investigation report, the optimization answer), as Markdown without raw HTML. A
// link opens in a new tab, so following one does not leave the console, and an image is a link to another host's address.
const COMPONENTS = { a: MarkdownLink }
const REHYPE_PLUGINS = [imagesAsLinks, keepLinksInline]
const urlTransform = (url: string, key: string) => (key === 'src' ? aiImageSrc(url) : defaultUrlTransform(url))
// a kubest:// link as written, for MarkdownLink to check; every other address as above
const objectUrlTransform = (url: string, key: string) => (key === 'href' && url.startsWith('kubest://') ? url : urlTransform(url, key))

// rehypeAfter: plugins of the caller's, run on the drawn text after these (a text panel puts its variables' values back)
// objectLinks: kubest:// links open the object's window. Only where the caller says which cluster the text is about
export function AIMarkdown({ children, rehypeAfter, objectLinks }: { children?: string | null; rehypeAfter?: NonNullable<Options['rehypePlugins']>; objectLinks?: boolean }) {
  const rehypePlugins = rehypeAfter ? [...REHYPE_PLUGINS, ...rehypeAfter] : REHYPE_PLUGINS
  return <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={rehypePlugins} components={COMPONENTS} urlTransform={objectLinks ? objectUrlTransform : urlTransform}>{children}</ReactMarkdown>
}
