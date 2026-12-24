import { useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { useResourceDetail } from '@/components/ResourceDetailContext'
import { ValueMenu, type Anchor } from './ValueMenu'
import { followRowLink } from './oneClick'
import { soleItem, type ValueItems } from './valueItems'

/** A stat tile that has something to list is one button over the whole tile: with one item it goes there at once, with more it opens the menu. */
export default function StatTileMenu({ name, value, items, style }: { name: string; value: string; items: ValueItems; style?: CSSProperties }) {
  const { t } = useTranslation()
  const { open } = useResourceDetail()
  const navigate = useNavigate()
  const button = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const sole = soleItem(items)
  const go = () => {
    if (!sole) {
      if (anchor) {
        setAnchor(null)
        return
      }
      const r = button.current?.getBoundingClientRect()
      if (r) setAnchor({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
      return
    }
    if ('chip' in sole) {
      open({ kind: sole.chip.kind, name: sole.chip.name, namespace: sole.chip.namespace })
      return
    }
    followRowLink(sole.link, navigate)
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="absolute inset-0 z-10 rounded-lg hover:bg-bg-neutral-weak/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ui-focus)"
        aria-label={t('dashboards.links.statTile', { name, value })}
        title={`${name} ${value}`}
        {...(sole ? {} : { 'aria-haspopup': 'menu' as const, 'aria-expanded': !!anchor })}
        style={style}
        onClick={go}
        data-testid="stat-tile-menu"
      />
      {anchor && <ValueMenu items={items} anchor={anchor} onClose={(restore) => { setAnchor(null); if (restore) button.current?.focus() }} listTestId="stat-tile-menu-list" trigger={button} />}
    </>
  )
}
