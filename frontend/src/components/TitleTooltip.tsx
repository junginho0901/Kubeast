import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { OFF_ATTRIBUTES, pressesHost, tipAfter, titleBack } from '@/utils/tooltipFollow'

// Every `title` on the page, drawn as the console's tooltip (.tooltip) instead of the browser's: on hover and on
// keyboard focus, Escape to dismiss. While it shows, the element's title is emptied so the browser draws none; its
// words stay the element's name or description, once, and the box itself is hidden from a screen reader.

interface Tip {
  text: string
  host: Element
}

const DELAY_MS = 400
const GAP = 6

export default function TitleTooltip() {
  const [tip, setTip] = useState<Tip | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let host: Element | null = null
    let added: 'aria-label' | 'aria-description' | null = null
    let timer = 0
    // focus a script moved (a drawer opening) is not someone asking: only focus reached by a key shows a tooltip
    let byKey = false
    // a row redrawn or a button swapped under the pointer sends no pointerout
    const rewritten = new MutationObserver((records) => {
      if (!host) return
      hold()
      const text = tipAfter(host, records.map((r) => r.attributeName))
      if (text === null) release()
      else setTip((shown) => (shown && shown.text !== text ? { text, host: shown.host } : shown))
    })

    // the title emptied, not removed, so the page removing it is still seen; its words kept for a reader
    function hold() {
      const text = host?.getAttribute('title')
      if (!host || !text) return
      host.setAttribute('data-title', text)
      host.setAttribute('title', '')
      if (added) host.removeAttribute(added)
      added = null
      const named = host.hasAttribute('aria-label') || host.hasAttribute('aria-labelledby') || !!host.textContent?.trim()
      const field = /^(INPUT|SELECT|TEXTAREA)$/.test(host.tagName)
      if (!named && !field) added = 'aria-label'
      else if (text !== host.textContent?.trim() && text !== host.getAttribute('aria-label') && !host.hasAttribute('aria-describedby')) added = 'aria-description'
      if (added) host.setAttribute(added, text)
    }

    function release() {
      window.clearTimeout(timer)
      setTip(null)
      rewritten.disconnect()
      if (!host) return
      const text = titleBack(host)
      if (text !== null) host.setAttribute('title', text)
      host.removeAttribute('data-title')
      if (added) host.removeAttribute(added)
      host = null
      added = null
    }

    function take(el: Element, delay: number) {
      if (el === host) return
      release()
      if (!el.getAttribute('title')?.trim()) return
      host = el
      hold()
      rewritten.observe(el, { attributes: true, attributeFilter: ['title', ...OFF_ATTRIBUTES] })
      rewritten.observe(document.body, { childList: true, subtree: true })
      timer = window.setTimeout(() => {
        const text = el.getAttribute('data-title')
        if (text && el.isConnected) setTip({ text, host: el })
      }, delay)
    }

    const over = (e: Event) => {
      const el = e.target instanceof Element ? e.target.closest('[title], [data-title]') : null
      if (el) take(el, DELAY_MS)
    }
    const out = (e: PointerEvent | FocusEvent) => {
      if (host && !(e.relatedTarget instanceof Node && host.contains(e.relatedTarget))) release()
    }
    const focus = (e: FocusEvent) => {
      if (byKey && e.target instanceof Element && e.target.matches(':focus-visible') && e.target.hasAttribute('title')) take(e.target, 0)
    }
    const key = (e: KeyboardEvent) => {
      byKey = e.key === 'Tab' || e.key.startsWith('Arrow')
      if (e.key === 'Escape' || (pressesHost(e.key) && e.target === host)) release()
    }
    const press = () => {
      byKey = false
      release()
    }

    document.addEventListener('pointerover', over)
    document.addEventListener('pointerout', out)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', out)
    document.addEventListener('pointerdown', press, true)
    document.addEventListener('keydown', key, true)
    document.addEventListener('scroll', release, true)
    return () => {
      release()
      document.removeEventListener('pointerover', over)
      document.removeEventListener('pointerout', out)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', out)
      document.removeEventListener('pointerdown', press, true)
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('scroll', release, true)
    }
  }, [])

  // above the element, below it near the top edge, kept inside the window
  useLayoutEffect(() => {
    const el = box.current
    if (!el || !tip) return
    const at = tip.host.getBoundingClientRect()
    const own = el.getBoundingClientRect()
    const above = at.top - own.height - GAP
    el.style.top = `${above >= 4 ? above : at.bottom + GAP}px`
    el.style.left = `${Math.max(4, Math.min(window.innerWidth - own.width - 4, at.left + (at.width - own.width) / 2))}px`
  }, [tip])

  if (!tip) return null
  return createPortal(
    <div ref={box} aria-hidden="true" className="tooltip pointer-events-none fixed left-0 top-0 z-2000 max-w-xs whitespace-pre-line [overflow-wrap:anywhere]" data-testid="title-tooltip">
      {tip.text}
    </div>,
    document.body,
  )
}
