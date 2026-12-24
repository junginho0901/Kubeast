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

const itemClass = 'block w-full min-h-7 rounded-md px-2 py-1 text-left text-xs text-ink hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400'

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
        className="flex h-8 w-8 items-center justify-center rounded-lg border border-control bg-slate-800 text-ink hover:bg-slate-700 aria-expanded:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
        data-testid="dashboard-more"
      >
        <Ellipsis aria-hidden className="h-4 w-4" />
      </button>
      <div id={listId} hidden={!open} className="absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-control bg-slate-800 p-1 shadow-xl" data-testid="dashboard-more-list">
        {items.map((i) => i.to
          ? <Link key={i.key} to={i.to} className={itemClass} onClick={() => setOpen(false)} data-testid={i.testId}>{i.label}</Link>
          : <button key={i.key} type="button" className={itemClass} onClick={() => { setOpen(false); i.onSelect?.() }} data-testid={i.testId}>{i.label}</button>)}
      </div>
    </div>
  )
}
