import { useTranslation } from 'react-i18next'

import { isMacPlatform } from '@/hooks/useChatShortcut'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { helpRows, type Scope, type Shortcut } from './shortcuts'

// The keys a screen answers to, from the one table (shortcuts.ts), in a window the "?" key or the menu opens.
export default function ShortcutHelp({ scopes, off, onClose }: { scopes: Scope[]; off?: Shortcut[]; onClose: () => void }) {
  const { t } = useTranslation()
  const rows = helpRows(scopes, off)
  const mac = isMacPlatform()
  return (
    <ModalFrame
      size="sm"
      title={t('dashboards.shortcuts.title')}
      onClose={onClose}
      testId="dashboard-shortcuts"
      footer={<button type="button" className={modalButton.cancel} onClick={onClose}>{t('dashboards.shortcuts.close')}</button>}
    >
      <table className="w-full text-sm">
        <tbody>
          {rows.map((s) => (
            <tr key={s.id} className="border-t border-hairline first:border-t-0">
              <th scope="row" className="py-2 pr-4 text-left font-normal text-ink">{t(`dashboards.shortcuts.${s.id}`, { defaultValue: s.id === 'goTo' ? 'Go to (screens, clusters, pods, dashboards)' : s.id })}</th>
              <td className="py-2 text-right"><kbd className="rounded-sm border border-control bg-slate-700 px-1.5 py-0.5 font-mono text-xs text-ink">{mac ? s.keys.replace('Ctrl+', '⌘') : s.keys}</kbd></td>
            </tr>
          ))}
        </tbody>
      </table>
    </ModalFrame>
  )
}
