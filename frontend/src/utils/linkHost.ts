import { isValidElement, type ReactNode } from 'react'

const where = (url: URL) => `${url.hostname.replace(/\.$/, '')}${url.port ? `:${url.port}` : ''}`

// The words read as this very address: a bare URL or a host with its path, written in ASCII (an address in another
// script is shown as the host it really is) and without a user part (good.example@other.example opens other.example).
function wordsAreAddress(words: string, host: string): boolean {
  const text = words.trim().toLowerCase()
  if (!text.includes(host) || text.includes('@')) return false
  return [text, `http://${text}`].some((candidate) => {
    try {
      const read = new URL(candidate)
      return (read.protocol === 'http:' || read.protocol === 'https:') && where(read) === host
    } catch {
      return false
    }
  })
}

// The host an http or https link opens, to show after its words: a model or an alert's sender writes both the words and
// the address, so the words can name one site and the link open another. Null for a link on the console's own host, a
// relative one, another scheme, and words that already are the address.
export function linkHost(href: string | null | undefined, words: string): string | null {
  const page = globalThis.location
  let at: URL
  try {
    at = new URL(href ?? '', page?.href)
  } catch {
    return null
  }
  if ((at.protocol !== 'http:' && at.protocol !== 'https:') || !at.hostname) return null
  const host = where(at)
  if (page && host === where(new URL(page.href))) return null
  return wordsAreAddress(words, host) ? null : host
}

// The text a link's children show, for comparing with its address.
export function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}
