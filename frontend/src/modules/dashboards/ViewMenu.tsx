import { useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Ellipsis } from 'lucide-react'

import { useDismiss } from '@/hooks/useDismiss'

export interface ViewMenuItem {
  key: string
  label: string
  // a link to another screen, or a press
  to?: string
  onSelect?: () => void
  testId: string
}

const itemClass = 'menu-item min-h-7 py-1'

// The view's other actions (variables and settings, history, export) behind one button at the head, as Grafana keeps
// them, so the head holds the one action a person comes for (Edit). A closed list stays in the page, hidden.
export default function ViewMenu({ items }: { items: ViewMenuItem[] }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const listId = useId()
  useDismiss(open, box, setOpen)
  if (items.length === 0) return null
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={t('dashboards.view.more')}
        title={t('dashboards.view.more')}
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        className="btn btn-secondary flex h-8 w-8 items-center justify-center p-0"
        data-testid="dashboard-more"
      >
        <Ellipsis aria-hidden className="h-4 w-4" />
      </button>
      <div id={listId} hidden={!open} className="menu absolute right-0 top-full z-30 mt-1 w-48" data-testid="dashboard-more-list">
        {items.map((i) => i.to
          ? <Link key={i.key} to={i.to} className={itemClass} onClick={() => setOpen(false)} data-testid={i.testId}>{i.label}</Link>
          : <button key={i.key} type="button" className={itemClass} onClick={() => { setOpen(false); i.onSelect?.() }} data-testid={i.testId}>{i.label}</button>)}
      </div>
    </div>
  )
}
