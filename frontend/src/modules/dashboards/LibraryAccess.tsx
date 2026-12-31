import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/Badge'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { changesDashboard, managesOn, type EditAccess, type EditFacts, type Grants } from './access'

interface Props {
  me: (Grants & { id?: string }) | undefined
  row: EditFacts & { id: string; name: string; cluster: string; visibility: string; owner_user_id: string }
  busy: boolean
  onSet: (access: EditAccess) => void
}

/**
 * "Others can" of a shared library panel or variable in its list: the choice for its owner and the cluster's
 * administrators, the mark for everyone else. Nothing for a private one, or where the server answers no edit_access.
 */
export default function LibraryAccess({ me, row, busy, onSet }: Props) {
  const { t } = useTranslation()
  if (row.visibility !== 'shared' || !row.edit_access) return <span>-</span>
  if (changesDashboard(me, row, row.cluster) && (row.owner_user_id === me?.id || managesOn(me, row.cluster))) {
    // a choice writes: the arrows move between the two, Enter or a click picks
    return (
      <SegmentedControl
        activation="manual"
        className="w-fit max-w-full shrink-0"
        aria-label={t('dashboards.viewOnly.othersNamed', { name: row.name })}
        value={row.edit_access}
        disabled={busy}
        data-testid="library-access"
        onValueChange={(v) => { if (v !== row.edit_access) onSet(v as EditAccess) }}
        options={[
          { value: 'inherit', label: t('dashboards.viewOnly.edit'), testId: 'library-access-edit' },
          { value: 'owner', label: t('dashboards.viewOnly.mark'), testId: 'library-access-view' },
        ]}
      />
    )
  }
  return row.edit_access === 'owner'
    ? <Badge title={t('dashboards.viewOnly.libraryHint')} data-testid="library-view-only">{t('dashboards.viewOnly.mark')}</Badge>
    : <span>{t('dashboards.viewOnly.edit')}</span>
}
