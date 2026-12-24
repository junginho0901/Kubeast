import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Dashboard } from '../model'
import { versionDiff } from '../versionDiff'

// Unsaved changes brought back over a version saved since: which version they were made on, and the choice. A save of
// them is refused by the service (the version they name is not the current one), so nothing is overwritten; the line
// under the choice says how the changes can still be carried over from this screen.
export default function StaleDraftNotice({ draft, saved, where, onKeep, onTake }: { draft: Dashboard; saved: Dashboard; where: 'editor' | 'view'; onKeep: () => void; onTake: () => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const diff = open ? versionDiff(draft, saved, 50) : null
  const button = 'btn btn-secondary h-8 px-3 py-0 text-xs'
  return (
    <div role="status" className="flex flex-col gap-2 text-xs text-notice-text-warning" data-testid="draft-stale">
      <div className="flex flex-wrap items-center gap-2">
        <span>{t('dashboards.edit.stale.message', { from: draft.metadata.version ?? 0, to: saved.metadata.version ?? 0 })}</span>
        <button type="button" className={button} onClick={onKeep} data-testid="draft-stale-keep">{t('dashboards.edit.stale.keep')}</button>
        <button type="button" className={button} onClick={onTake} data-testid="draft-stale-take">{t('dashboards.edit.stale.take')}</button>
        <button type="button" className={button} aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="draft-stale-diff">{t('dashboards.edit.stale.diff')}</button>
      </div>
      <p data-testid="draft-stale-carry">{t(where === 'editor' ? 'dashboards.edit.stale.carryEditor' : 'dashboards.edit.stale.carryView')}</p>
      {diff && (
        <ul className="flex max-h-48 flex-col gap-1 overflow-auto text-ink" data-testid="draft-stale-rows">
          {diff.rows.map((r) => (
            <li key={r.path} className="font-mono [overflow-wrap:anywhere]">{t('dashboards.edit.stale.row', { path: r.path, yours: r.version ?? '-', saved: r.current ?? '-' })}</li>
          ))}
          {diff.total > diff.rows.length && <li>{t('dashboards.history.diffMore', { count: diff.total - diff.rows.length })}</li>}
        </ul>
      )}
    </div>
  )
}
