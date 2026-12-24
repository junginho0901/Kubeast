// Shaped after SEED help-bubble's tooltip (@seed-design/css 3.7.1, Apache-2.0).
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Info } from '@/components/ui/icons'
import { OFF_ATTRIBUTES, pressesHost, tipAfter, titleBack } from '@/utils/tooltipFollow'
import { lookupFieldDoc } from '@/utils/fieldDocs/lookup'
import type { FieldDoc } from '@/utils/fieldDocs/resolve'

// Every `title` on the page, drawn as the console's tooltip (.tooltip) instead of the browser's: on hover and on
// keyboard focus, Escape to dismiss. While it shows, the element's title is emptied so the browser draws none; its
// words stay the element's name or description, once, and the box itself is hidden from a screen reader.

interface Tip {
  text: string
  host: Element
}

const DELAY_MS = 400
const GAP = 6

export function TitleTooltip() {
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
    // offset sizes: the opening animation scales the box, which a bounding rect would read
    const own = { width: el.offsetWidth, height: el.offsetHeight }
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

/** the tooltip's box where the screen places and shows it itself */
export function TipBox({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={['tooltip', className].filter(Boolean).join(' ')}>{children}</span>
}

// A small mark beside a field's name that shows what Kubernetes says the field is. It is drawn only once the text
// is read, so a field with no description, a kind Kubeast has none for, or descriptions that cannot be fetched have no mark.
// crd: the CustomResourceDefinition's name when the kind is a custom resource (its schema is read as the user).
export function FieldDocHint({ apiVersion, kind, path, crd }: { apiVersion: string; kind: string; path: string; crd?: string }) {
  const { t } = useTranslation()
  const [doc, setDoc] = useState<FieldDoc | null>(null)
  const [open, setOpen] = useState(false)
  const id = useId()
  const box = useRef<HTMLSpanElement>(null)
  // beside the mark; a box that would leave the window moves back inside it, below the mark when that would cover it
  useLayoutEffect(() => {
    const el = box.current
    if (!open || !el) return
    el.style.left = ''
    el.style.top = ''
    const over = el.getBoundingClientRect().left + el.offsetWidth - (window.innerWidth - 8)
    if (over <= 0) return
    el.style.left = `calc(var(--spacing) * 5 - ${over}px)`
    el.style.top = '100%'
  }, [open])
  useEffect(() => {
    let live = true
    setDoc(null)
    void lookupFieldDoc(apiVersion, kind, path.split('.'), crd).then((d) => {
      if (live) setDoc(d)
    })
    return () => { live = false }
  }, [apiVersion, kind, path, crd])
  if (!doc) return null
  return (
    <span className="relative ml-1 -mr-1 inline-flex align-middle" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-fg-neutral-muted hover:text-fg-neutral focus-visible:outline-2 focus-visible:outline-stroke-focus-ring hit-area-40"
        aria-label={t('fieldDocs.about', { defaultValue: 'About {{field}}', field: path.split('.').pop() })}
        aria-describedby={open ? id : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}
        data-testid="field-doc-hint"
      >
        <Info className="h-3 w-3" aria-hidden="true" />
      </button>
      {open && (
        <span ref={box} id={id} role="tooltip" className="absolute left-5 top-0 z-30 w-72 max-w-[70vw] tooltip font-normal whitespace-pre-line" data-testid="field-doc-text">
          {doc.text}
          <span className="mt-1 block text-fg-neutral-muted">
            {doc.crd
              ? t('fieldDocs.crd', { defaultValue: 'From the CRD {{name}}', name: doc.crd })
              : t('fieldDocs.version', { defaultValue: 'Kubernetes v{{version}} documentation', version: doc.version })}
          </span>
        </span>
      )}
    </span>
  )
}
