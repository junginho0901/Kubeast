import { useId, useRef, useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { useTranslation } from 'react-i18next'
import { Ellipsis } from '@/components/ui/icons'
import { Menu, MenuItem } from '@/components/ui/Menu'

export interface ViewMenuItem {
  key: string
  label: string
  // a link to another screen, or a press
  to?: string
  onSelect?: () => void
  testId: string
}

// The view's other actions (variables and settings, history, export) behind one button at the head, as Grafana keeps
// them, so the head holds the one action a person comes for (Edit). A closed list stays in the page, hidden.
export default function ViewMenu({ items }: { items: ViewMenuItem[] }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const listId = useId()
  if (items.length === 0) return null
  return (
    <div className="relative">
      <ActionButton
        ref={button}
        size="small"
        aria-label={t('dashboards.view.more')}
        title={t('dashboards.view.more')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        className="h-8! w-8 px-0"
        data-testid="dashboard-more"
      >
        <Ellipsis aria-hidden className="h-4 w-4" />
      </ActionButton>
      <Menu keepMounted open={open} id={listId} aria-label={t('dashboards.view.more')} anchorRef={button} align="end" onClose={(back) => { if (back) button.current?.focus({ preventScroll: true }); setOpen(false) }} className="w-48" testId="dashboard-more-list">
        {items.map((i) => <MenuItem key={i.key} to={i.to} onSelect={i.onSelect} className="min-h-7 py-1" testId={i.testId}>{i.label}</MenuItem>)}
      </Menu>
    </div>
  )
}
