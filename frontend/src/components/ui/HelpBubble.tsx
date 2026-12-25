// Shaped after SEED help-bubble (@seed-design/css 3.7.1, Apache-2.0).
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Info, X } from '@/components/ui/icons'
import { menuHost, useMenuLayer } from '@/hooks/menuLayer'
import { useAnchored } from './anchored'
import { EXIT_MS, usePresence } from './usePresence'

interface HelpBubbleProps {
  // the trigger's name
  'aria-label': string
  title: ReactNode
  description?: ReactNode
  // what the trigger shows instead of the (i) mark
  trigger?: ReactNode
  testId?: string
}

/** A mark that is pressed to read what something means: title, description, close, an arrow to the mark. */
export default function HelpBubble({ 'aria-label': label, title, description, trigger, testId }: HelpBubbleProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  const layer = useMenuLayer()
  const { present, closing } = usePresence(open, EXIT_MS.bubble)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className="inline-flex shrink-0 items-center justify-center rounded-full text-fg-neutral-muted hover:text-fg-neutral focus-visible:outline-2 focus-visible:outline-stroke-focus-ring hit-area-40"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o) }}
        data-testid={testId}
      >
        {trigger ?? <Info className="h-4 w-4" aria-hidden="true" />}
      </button>
      {present && (
        <Bubble
          id={id}
          anchorRef={button}
          layer={layer}
          closing={closing}
          onClose={close}
          title={title}
          description={description}
          closeLabel={t('common.close', { defaultValue: 'Close' })}
        />
      )}
    </>
  )
}

function Bubble({ id, anchorRef, layer, closing, onClose, title, description, closeLabel }: {
  id: string
  anchorRef: React.RefObject<HTMLButtonElement | null>
  layer: number
  closing: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  closeLabel: string
}) {
  const { ref, style, side } = useAnchored({ anchorRef, align: 'center', prefer: 'top', gap: 12, onClose, open: !closing })

  useEffect(() => {
    if (closing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      onClose()
      anchorRef.current?.focus()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [closing, onClose, anchorRef])

  // the arrow points at the middle of the mark, wherever the box was shifted to
  const mark = anchorRef.current?.getBoundingClientRect()
  const arrow = mark && typeof style.left === 'number' ? mark.left + mark.width / 2 - style.left : undefined

  const layered = (
    <div
      ref={ref}
      id={id}
      role="status"
      data-side={side}
      data-closing={closing ? '' : undefined}
      inert={closing || undefined}
      className="help-bubble"
      style={{ zIndex: layer, ...style, maxHeight: undefined }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="min-w-0">
        <p className="font-bold">{title}</p>
        {description && <p className="mt-0.5 whitespace-pre-line">{description}</p>}
      </div>
      <button type="button" aria-label={closeLabel} className="help-bubble-close hit-area-40" onClick={() => { onClose(); anchorRef.current?.focus() }}>
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <span aria-hidden="true" className="help-bubble-arrow" style={{ left: arrow }} />
    </div>
  )
  // a render to text has no page to portal into
  return typeof document === 'undefined' ? layered : createPortal(layered, menuHost(anchorRef.current))
}
