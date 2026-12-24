import { ChevronsUpDown, Container, RotateCw, type LucideIcon } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import type { WorkloadAction } from './workloadActions'

export const WORKLOAD_ACTION_ICONS: Record<WorkloadAction, LucideIcon> = { restart: RotateCw, scale: ChevronsUpDown, image: Container }

/** A button's label, the same in the drawer, the row menu and the window's confirm button. */
export function useWorkloadActionLabel(): (action: WorkloadAction) => string {
  const { t } = useTranslation()
  return (action) => ({
    restart: t('workloadActions.restart.label', { defaultValue: 'Restart' }),
    scale: t('workloadActions.scale.label', { defaultValue: 'Scale' }),
    image: t('workloadActions.image.label', { defaultValue: 'Set image' }),
  })[action]
}
