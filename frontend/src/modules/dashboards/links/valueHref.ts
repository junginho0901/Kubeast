// The address of a value link (chart manual.valueLinks, kind spanToAddress): a span attribute's value, which came from
// outside, put in an address the installer wrote. The value is made fit for an address (encodeURIComponent, so a slash,
// an @, a ? or a # in it is text), and a value that cannot be a plain name or number of one thing gets no link at all.

import type { SpanValueRule } from '@/utils/signalLinks'

export const PLACEHOLDER = '{{value}}'
/** The longest value a link is made of (the pool sends values up to 1 KiB and marks a cut one with an ellipsis). */
export const VALUE_MAX = 512

// C0 and C1 controls, DEL and the line and paragraph separators: a line break or a control character is no part of a name
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

export interface ValueHref {
  href: string
  // where a click sends the value, as the address names it
  host: string
}

/** The address of the template with its host and scheme read as a browser reads them, or null where it is no safe template. */
function frameOf(url: string): URL | null {
  if (!/^https?:\/\//i.test(url) || url.split(PLACEHOLDER).length !== 2) return null
  try {
    const frame = new URL(url.replace(PLACEHOLDER, 'x'))
    if ((frame.protocol !== 'http:' && frame.protocol !== 'https:') || frame.username !== '' || frame.password !== '' || frame.host === '') return null
    // the value goes after the host: a placeholder in the host (or before it) would let the value choose where the link goes
    const afterHost = url.slice(url.indexOf('://') + 3).search(/[/?#]/)
    if (afterHost <= 0 || url.indexOf(PLACEHOLDER) < url.indexOf('://') + 3 + afterHost) return null
    return frame
  } catch {
    return null
  }
}

/**
 * The address one span value makes under a rule, or null where there is to be no link: no value, one past 512
 * characters, one with a control character or a line break, `.` or `..` (which climb a path even when written),
 * one the server cut (it ends with an ellipsis), a template that is no http(s) address with {{value}} once after its
 * host and no user information, or an address that, read again, has another scheme, host or user than the template's.
 */
export function valueHref(rule: Pick<SpanValueRule, 'url'>, value: string | undefined | null): ValueHref | null {
  if (typeof value !== 'string' || value === '' || value.length > VALUE_MAX) return null
  if (CONTROL.test(value) || value === '.' || value === '..' || value.endsWith('…')) return null
  const frame = frameOf(rule.url)
  if (!frame) return null
  try {
    // encodeURIComponent throws for a lone surrogate, which a value from outside can hold: no link, not a broken screen
    const href = rule.url.replace(PLACEHOLDER, encodeURIComponent(value))
    const made = new URL(href)
    if (made.protocol !== frame.protocol || made.host !== frame.host || made.username !== '' || made.password !== '') return null
    return { href, host: frame.host }
  } catch {
    return null
  }
}

/** A value link of a span: its title and address, for each rule whose attribute the span has (and that makes an address). */
export function valueLinksOf(rules: readonly SpanValueRule[] | undefined, attributes: Record<string, string> | undefined): { title: string; href: string; host: string }[] {
  const out: { title: string; href: string; host: string }[] = []
  for (const r of rules ?? []) {
    const v = attributes?.[r.attribute]
    if (v === undefined) continue
    const h = valueHref(r, v)
    if (h) out.push({ title: r.title, href: h.href, host: h.host })
  }
  return out
}
