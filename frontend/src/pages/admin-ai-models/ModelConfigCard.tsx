import { useTranslation } from 'react-i18next'
import { ModelConfigResponse } from '@/services/api'
import { getProvider, getModelLabel, providerLabel } from '@/constants/modelCatalog'
import { Check, Pencil, Trash2, X, Radio } from '@/components/ui/icons'
import type { UseMutationResult } from '@tanstack/react-query'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { useConfirm } from '@/services/confirm'

interface Props {
  cfg: ModelConfigResponse
  isEditing: boolean
  onEdit: (cfg: ModelConfigResponse) => void
  onCancelEdit: () => void
  onDelete: (id: number) => void
  // this card's delete is on its way: the button waits, so a second confirm cannot send it again
  deleting?: boolean
  activateMutation: UseMutationResult<unknown, unknown, number, unknown>
}

export default function ModelConfigCard({
  cfg,
  isEditing,
  onEdit,
  onCancelEdit,
  onDelete,
  deleting = false,
  activateMutation,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fb: string, o?: Record<string, unknown>) => t(key, { defaultValue: fb, ...o })
  const confirm = useConfirm()
  const provDef = getProvider(cfg.provider)
  // ai-service reads a key through either field (model_config_service._resolve_api_key).
  const keyVariable = cfg.api_key_env || cfg.api_key_secret_key
  const usedFor = cfg.used_for ?? []
  const isActive = usedFor.includes('chat')

  return (
    <Card className="group relative overflow-hidden">
      {isActive && !isEditing && (
        <div className="absolute left-0 top-0 bottom-0 w-1 bg-bg-positive-solid" />
      )}
      {isEditing && (
        <div className="absolute left-0 top-0 bottom-0 w-1 bg-bg-brand-solid-muted" />
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-lg">{provDef?.icon || '⚙️'}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all text-sm font-semibold text-fg-neutral">{cfg.name}</span>

              {isActive && (
                <Badge tone="positive" icon={<Check />}>
                  {tr('admin.aiModels.active', 'Active')}
                </Badge>
              )}

              {cfg.tier === 'economy' && (
                <Badge data-testid="tier-economy">
                  {tr('admin.aiModels.tierEconomy', 'Economy')}
                </Badge>
              )}

              {!cfg.enabled && (
                <Badge>
                  {tr('admin.aiModels.disabled', 'Disabled')}
                </Badge>
              )}
            </div>
            <div className="break-all text-xs text-fg-neutral-subtle mt-0.5">
              {(provDef && providerLabel(provDef, tr)) || cfg.provider} · <code className="text-fg-neutral-muted">{getModelLabel(cfg.provider, cfg.model)}</code>
              {keyVariable
                ? <span className="text-fg-positive ml-1">· 🔑 {tr('admin.aiModels.keyEnv', 'env: {{name}}', { name: keyVariable })}</span>
                : provDef?.needsApiKey === false
                  ? null
                  : <span className="text-fg-critical ml-1">· ⚠ {tr('admin.aiModels.noKeyEnv', 'No key env')}</span>}
              {cfg.base_url && <span className="text-fg-neutral-subtle"> · {cfg.base_url}</span>}
            </div>
            <div className="text-t1 text-fg-neutral-subtle mt-0.5" data-testid="model-used-for">
              {usedFor.length
                ? `${tr('admin.aiModels.usedFor', 'Used for')}: ${usedFor.map((u) => tr(`admin.aiModels.use.${u}`, u)).join(' · ')}`
                : tr('admin.aiModels.usedForNone', 'Not used now')}
            </div>
          </div>
        </div>

        {/* the shared row buttons, at the card's small size (an icon button's border comes out of its padding) */}
        <div className="flex flex-wrap items-center gap-1">
          {cfg.enabled && !isActive && (
            <ActionButton
              size="xsmall"
              onClick={async () => {
                // it changes the model every chat uses: say so before it runs
                const ok = await confirm({
                  title: tr('admin.aiModels.activateTitle', 'Use this model for every chat'),
                  message: tr('admin.aiModels.activateConfirm', 'Make "{{name}}" the model every chat uses? The model in use now stops being the default.', { name: cfg.name }),
                  confirmLabel: tr('admin.aiModels.activate', 'Activate'),
                })
                if (ok) activateMutation.mutate(cfg.id)
              }}
              loading={activateMutation.isPending}
              disabled={activateMutation.isPending}
              title={tr('admin.aiModels.setActive', 'Set as active')}
              prefixIcon={<Radio className="h-3 w-3" />}
            >
              {tr('admin.aiModels.activate', 'Activate')}
            </ActionButton>
          )}
          <ActionButton
            size="xsmall"
            onClick={() => isEditing ? onCancelEdit() : onEdit(cfg)}
            pressed={isEditing}
            title={isEditing ? tr('admin.aiModels.closeEdit', 'Close edit') : tr('admin.aiModels.editTitle', 'Edit')}
            aria-label={isEditing ? tr('admin.aiModels.closeEdit', 'Close edit') : tr('admin.aiModels.editTitle', 'Edit')}
          >
            {isEditing ? <X className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
          </ActionButton>
          <ActionButton
            size="xsmall"
            variant="criticalWeak"
            onClick={async () => {
              const ok = await confirm({
                title: tr('admin.aiModels.deleteTitle', 'Delete model'),
                message: tr('admin.aiModels.deleteConfirm', 'Delete model "{{name}}"?', { name: cfg.name }),
                confirmLabel: tr('common.delete', 'Delete'),
                danger: true,
              })
              if (ok) onDelete(cfg.id)
            }}
            loading={deleting}
            disabled={deleting}
            title={tr('common.delete', 'Delete')}
            aria-label={tr('common.delete', 'Delete')}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </ActionButton>
        </div>
      </div>
    </Card>
  )
}
