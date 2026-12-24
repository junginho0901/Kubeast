import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/Badge'
import { Table, TableBody } from '@/components/ui/Table'
import { isMacPlatform } from '@/hooks/useChatShortcut'
import { Dialog } from '@/components/ui/Dialog'
import { ActionButton } from '@/components/ui/ActionButton'
import { helpRows, type Scope, type Shortcut } from './shortcuts'

// The keys a screen answers to, from the one table (shortcuts.ts), in a window the "?" key or the menu opens.
export default function ShortcutHelp({ scopes, off, onClose }: { scopes: Scope[]; off?: Shortcut[]; onClose: () => void }) {
  const { t } = useTranslation()
  const rows = helpRows(scopes, off)
  const mac = isMacPlatform()
  return (
    <Dialog
      size="sm"
      body="scroll"
      title={t('dashboards.shortcuts.title')}
      onClose={onClose}
      testId="dashboard-shortcuts"
      footer={<ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('dashboards.shortcuts.close')}</ActionButton>}
    >
      <Table>
        <TableBody divided={false}>
          {rows.map((s) => (
            <tr key={s.id} className="border-t border-stroke-neutral-muted first:border-t-0">
              <th scope="row" className="py-2 pr-4 text-left font-normal text-fg-neutral">{t(`dashboards.shortcuts.${s.id}`, { defaultValue: s.id === 'goTo' ? 'Go to (screens, clusters, pods, dashboards)' : s.id })}</th>
              <td className="py-2 text-right"><kbd><Badge className="font-mono">{mac ? s.keys.replace('Ctrl+', '⌘') : s.keys}</Badge></kbd></td>
            </tr>
          ))}
        </TableBody>
      </Table>
    </Dialog>
  )
}
