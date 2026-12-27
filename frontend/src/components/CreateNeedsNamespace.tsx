import { useTranslation } from 'react-i18next'
import { useCreateRefusedEverywhere, type AccessTarget } from '@/hooks/useCanCreate'

// In the create button's place across all namespaces, when the cluster says no there: why, and what to do.
export function CreateNeedsNamespace({ permission, ...target }: { permission: string } & AccessTarget) {
  const { t } = useTranslation()
  if (!useCreateRefusedEverywhere(permission, target)) return null
  return (
    <span className="text-xs text-fg-neutral-muted" data-testid="create-needs-namespace">
      {t('common.createNeedsNamespace', { defaultValue: 'You may not create this in every namespace. Choose one Namespace to see whether you may create there.' })}
    </span>
  )
}
