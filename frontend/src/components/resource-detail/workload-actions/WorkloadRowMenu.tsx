import { useRef, useState } from 'react'
import { MoreHorizontal } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { WORKLOAD_ACTION_ICONS, useWorkloadActionLabel } from './workloadActionLabels'
import { rowMenuKey, workloadActionsOf, type WorkloadAction } from './workloadActions'

/** The menu's items, in the order the drawer shows them: the kind's, or those the holder may do (`actions`). */
export function WorkloadMenuItems({ kind, actions, onPick }: { kind: string; actions?: readonly WorkloadAction[]; onPick: (action: WorkloadAction) => void }) {
  const label = useWorkloadActionLabel()
  return (
    <>
      {(actions ?? workloadActionsOf(kind)).map((action) => {
        const Icon = WORKLOAD_ACTION_ICONS[action]
        return (
          <MenuItem key={action} closeOnSelect={false} onSelect={() => onPick(action)} icon={<Icon className="w-4 h-4" />} testId={`workload-row-action-${action}`}>
            {label(action)}
          </MenuItem>
        )
      })}
    </>
  )
}

/** The header cell of the lists' row menu column, its words for a screen reader only. The hidden label is a box of its own
 * (`sr-only` is absolutely positioned), placed against its nearest positioned ancestor: the cell is that ancestor, so the
 * label stays in the table's scroll box. Without it the label was placed against the page, and a table wider than its box
 * (DaemonSets at 1 070 px) made the page scroll sideways. */
export function WorkloadRowMenuHead() {
  const { t } = useTranslation()
  return <th className="relative py-3 px-4 w-[64px]"><span className="sr-only">{t('workloadActions.column', { defaultValue: 'Actions' })}</span></th>
}

// A list row's menu of a Deployment, StatefulSet or DaemonSet. The list decides whether a row has it (the app
// permission and the namespaces the server refuses writes in, which ask nothing per row); the window it opens reads the
// workload and says what the cluster and Argo CD's guard answer. Clicks and keys inside stay out of the row, which opens
// the drawer.
export function WorkloadRowMenu({ kind, name, actions, onPick }: { kind: string; name: string; actions?: readonly WorkloadAction[]; onPick: (action: WorkloadAction) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  if ((actions ?? workloadActionsOf(kind)).length === 0) return null

  const label = t('workloadActions.menu', { name, defaultValue: 'Actions for {{name}}' })
  return (
    <span
      className="inline-flex"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => rowMenuKey(e, open, () => setOpen(false), () => buttonRef.current?.focus())}
    >
      <ActionButton
        ref={buttonRef}
        size="xsmall"
        className="px-1.5"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(!open)}
        data-testid="workload-row-menu"
      >
        <MoreHorizontal className="w-4 h-4" aria-hidden />
      </ActionButton>
      {open && (
        <Menu aria-label={label} anchorRef={buttonRef} align="end" className="min-w-[160px]" onClose={() => setOpen(false)}>
          {/* the window opens from the row's button, so its close gives the focus back there */}
          <WorkloadMenuItems kind={kind} actions={actions} onPick={(action) => { buttonRef.current?.focus(); setOpen(false); onPick(action) }} />
        </Menu>
      )}
    </span>
  )
}
