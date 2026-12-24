// What a showing tooltip does when the page changes under it (components/TitleTooltip.tsx).

export const OFF_ATTRIBUTES = ['disabled', 'aria-disabled']

type Host = Pick<Element, 'isConnected' | 'hasAttribute' | 'getAttribute'>

/** The words to show now, or null to close: the element left the page, lost its title or was just turned off.
    `changed` = the attributes that changed; a tooltip on an element that was already disabled stays, it says why. */
export function tipAfter(host: Host, changed: readonly (string | null)[]): string | null {
  if (!host.isConnected) return null
  const turnedOff = changed.some((a) => a !== null && OFF_ATTRIBUTES.includes(a))
  if (turnedOff && (host.hasAttribute('disabled') || host.getAttribute('aria-disabled') === 'true')) return null
  const title = host.getAttribute('title')
  return title === '' ? host.getAttribute('data-title') : title
}

/** The title to put back when the tooltip closes: only onto one still emptied, never one the page removed or rewrote. */
export const titleBack = (host: Host): string | null => (host.getAttribute('title') === '' ? host.getAttribute('data-title') : null)

/** Keys that press the element: its tooltip goes, as it does on a pointer press. */
export const pressesHost = (key: string): boolean => key === 'Enter' || key === ' '
