import { useTranslation } from 'react-i18next'

import type { SavedGroup } from './savedGroups'

// In the footer of Edit cluster, which stays in view while the form scrolls: the server's reason stays until the next Save or Cancel.
export function SaveFailure({ text }: { text: string }) {
  return <span role="alert" data-testid="edit-error" className="text-red-300">{text}</span>
}

// Under the Clusters header: what the last Save wrote, until it is closed or the next Save.
export function SavedNotice({ name, groups, onClose }: { name: string; groups: SavedGroup[]; onClose: () => void }) {
  const { t } = useTranslation()
  const what = groups.map((g) => t(`cluster.admin.savedGroup.${g}`, { defaultValue: g })).join(', ')
  return (
    <div role="status" data-testid="cluster-saved" className="shrink-0 flex items-start gap-3 text-sm text-notice-text-succeeded">
      <p className="min-w-0 break-words">{t('cluster.admin.saved', { defaultValue: 'Saved {{name}}: {{what}}', name, what })}</p>
      <button type="button" className="btn-row shrink-0 hit-area-40" onClick={onClose} data-testid="cluster-saved-close">
        {t('common.close', { defaultValue: 'Close' })}
      </button>
    </div>
  )
}
