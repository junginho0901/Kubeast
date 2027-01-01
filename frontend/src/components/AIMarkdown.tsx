import ReactMarkdown, { defaultUrlTransform, type Options } from 'react-markdown'

import { MarkdownLink } from '@/components/FloatingAIChat/MarkdownLink'
import { aiImageSrc, GFM_PLUGINS, imagesAsLinks, keepLinksInline, REMARK_PLUGINS } from '@/utils/markdown'

// Text a model wrote outside the chat (an investigation report, the optimization answer), as Markdown without raw HTML. A
// link opens in a new tab, so following one does not leave the console, an address written as letters is not one, and an
// image is a link to another host's address.
const COMPONENTS = { a: MarkdownLink }
const REHYPE_PLUGINS = [imagesAsLinks, keepLinksInline]
const urlTransform = (url: string, key: string) => (key === 'src' ? aiImageSrc(url) : defaultUrlTransform(url))
// a kubest:// link as written, for MarkdownLink to check; every other address as above
const objectUrlTransform = (url: string, key: string) => (key === 'href' && url.startsWith('kubest://') ? url : urlTransform(url, key))

// rehypeAfter: plugins of the caller's, run on the drawn text after these (a text panel puts its variables' values back)
// objectLinks: kubest:// links open the object's window. Only where the caller says which cluster the text is about
// linkAddresses: for text no model wrote, where an address written as letters is a link as in any GFM
export function AIMarkdown({ children, rehypeAfter, objectLinks, linkAddresses }: { children?: string | null; rehypeAfter?: NonNullable<Options['rehypePlugins']>; objectLinks?: boolean; linkAddresses?: boolean }) {
  const rehypePlugins = rehypeAfter ? [...REHYPE_PLUGINS, ...rehypeAfter] : REHYPE_PLUGINS
  return <ReactMarkdown remarkPlugins={linkAddresses ? GFM_PLUGINS : REMARK_PLUGINS} rehypePlugins={rehypePlugins} components={COMPONENTS} urlTransform={objectLinks ? objectUrlTransform : urlTransform}>{children}</ReactMarkdown>
}
