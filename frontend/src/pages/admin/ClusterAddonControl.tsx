import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Checkbox } from '@/components/ui/Checkbox'
import { ADDONS, addonList, addonsToSend, roleHolds, roleLacksNeeded, unknownAddons, type AddonChange } from '@/utils/clusterAddons'

interface Props {
  clusterId: string
  clusterName: string
  // the grant's stored list, in effect or not
  stored: unknown
  hasGrant: boolean
  namespaces?: string[]
  // the granted role's permissions; undefined while not known
  rolePerms?: string[]
  disabled: boolean
  onChange: (addons: string[], changed: AddonChange) => void
}

// The addons of one grant. A stored one can always be unticked; a new one is not offered without a grant or on a grant
// limited to namespaces. Every other refusal is the server's, shown when it comes.
export default function ClusterAddonControl({ clusterId, clusterName, stored, hasGrant, namespaces, rolePerms, disabled, onChange }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...options })
  const base = useId()
  const limited = !!namespaces?.length
  const unknownIds = unknownAddons(stored)
  const unknown = unknownIds.join(', ')

  return (
    <div className="basis-full flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      {ADDONS.map((addon) => {
        const checked = addonList(stored).includes(addon.id)
        const off = disabled || (!checked && (!hasGrant || limited))
        const note = !checked && !hasGrant
          ? tr('clusterAddon.roleNeeded', 'Give a role first.')
          : limited
            ? checked
              ? tr('clusterAddon.limitedStored', 'No effect while the grant is limited to namespaces.')
              : tr('clusterAddon.limitedNew', 'Not given while the grant is limited to namespaces.')
            : roleLacksNeeded(rolePerms, addon)
              ? tr('clusterAddon.noRead', 'The role cannot read dashboards, so this does nothing.')
              : !roleHolds(rolePerms, addon)
                ? ''
                : checked
                  ? tr('clusterAddon.roleHolds', 'The role already has it. It stays if the role is lowered.')
                  : tr('clusterAddon.roleHoldsUnticked', 'The role already has it. Tick this to keep it when the role is lowered.')
        const noteId = `${base}-${addon.id}`
        return (
          <div key={addon.id} className="flex flex-wrap items-center justify-end gap-x-2">
            {note && <span id={noteId} className="text-xs text-fg-neutral-muted">{note}</span>}
            <Checkbox
              label={addon.name}
              aria-label={`${addon.name}, ${clusterName}`}
              aria-describedby={note ? noteId : undefined}
              data-testid={`cluster-addon-${clusterId}-${addon.id}`}
              checked={checked}
              disabled={off}
              onCheckedChange={(on) => onChange(addonsToSend(stored, addon.id, on), { ids: [addon.id], on })}
            />
          </div>
        )
      })}
      {unknown && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-xs text-fg-neutral-muted break-all">{tr('clusterAddon.unknown', 'Also stored, unknown to this release: {{names}}', { names: unknown })}</span>
          <ActionButton size="xsmall" disabled={disabled} data-testid={`cluster-addon-${clusterId}-unknown`}
            aria-label={`${tr('clusterAddon.removeUnknown', 'Remove {{names}}', { names: unknown })}, ${clusterName}`}
            onClick={() => onChange(addonsToSend(stored, '', false), { ids: unknownIds, on: false })}>
            {tr('clusterAddon.removeUnknown', 'Remove {{names}}', { names: unknown })}
          </ActionButton>
        </div>
      )}
    </div>
  )
}
