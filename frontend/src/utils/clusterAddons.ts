// Permission sets added on top of a person's role on a cluster (auth-service internal/model/addons.go). No API lists
// them: the ids and keys here are the server's, which clusterAddons.test.ts holds equal. The server judges every change;
// what is here is only what a screen says beside it.
import { matchAny } from '@/utils/permissions'
import type { ConfirmFn } from '@/services/confirm'

export const DASHBOARD_WRITE = 'dashboard-write'

export const ADDONS = [{
  id: DASHBOARD_WRITE,
  // a name, the same in every language
  name: 'Dashboard write',
  keys: [
    'resource.dashboard.write',
    'ai.tool.dashboards_assist',
    'ai.tool.dashboards_create',
    'ai.tool.dashboards_patch',
    'ai.tool.dashboards_import_grafana',
    'ai.tool.dashboards_restore',
  ],
  // without it the role opens no dashboard to write
  needs: 'resource.dashboard.read',
}]

export type Addon = (typeof ADDONS)[number]

// what one press changes, for the line said when it is done
export interface AddonChange { ids: string[]; on: boolean }

// "None" comes as null, [] or no field at all (an older server, a review signed off before addons).
export const addonList = (addons: unknown): string[] => (Array.isArray(addons) ? addons.filter((a): a is string => typeof a === 'string') : [])

export const addonName = (id: string) => ADDONS.find((a) => a.id === id)?.name ?? id
export const addonNames = (addons: unknown) => addonList(addons).map(addonName).join(', ')
export const unknownAddons = (addons: unknown) => addonList(addons).filter((id) => !ADDONS.some((a) => a.id === id))

// The list to send with one addon turned on or off. Only known names: the server refuses the others, and leaving them
// out removes them.
export function addonsToSend(stored: unknown, id: string, on: boolean): string[] {
  const has = addonList(stored)
  return ADDONS.map((a) => a.id).filter((a) => (a === id ? on : has.includes(a)))
}

export const roleHolds = (perms: string[] | undefined, addon: Addon) => !!perms && addon.keys.every((k) => matchAny(perms, k))
export const roleLacksNeeded = (perms: string[] | undefined, addon: Addon) => !!perms && !matchAny(perms, addon.needs)

// What a role save did to the addons, from its answer: an older server's answer has no field and says nothing.
export function addonsAfterSave(before: unknown, answered: unknown): { stays: string[] } | { gone: string[] } | null {
  if (!Array.isArray(answered)) return null
  const stays = addonList(answered)
  if (stays.length) return { stays }
  const gone = addonList(before)
  return gone.length ? { gone } : null
}

type Tr = (key: string, fallback: string, options?: Record<string, unknown>) => string

export function addonSaveNote(tr: Tr, before: unknown, answered: unknown): string {
  const after = addonsAfterSave(before, answered)
  if (!after) return ''
  return 'stays' in after
    ? ` ${tr('clusterAddon.stays', '{{addon}} stays on the grant.', { addon: addonNames(after.stays) })}`
    : ` ${tr('clusterAddon.gone', '{{addon}} was removed from the grant.', { addon: addonNames(after.gone) })}`
}

// A role save sends the grant's namespaces again and makes a temporary grant permanent, and either can take the addons
// with it: asked before it is sent. true = send.
export function askBeforeGrantSave(
  confirm: ConfirmFn, tr: Tr, grant: { addons?: string[] | null; expires_at?: string } | undefined, namespaces: string[] | undefined,
): Promise<boolean> {
  const addons = addonList(grant?.addons)
  const limited = !!namespaces?.length
  if (!addons.length || (!limited && !grant?.expires_at)) return Promise.resolve(true)
  const addon = addonNames(addons)
  return confirm({
    title: tr('clusterAddon.confirmTitle', 'Save this grant?'),
    message: limited
      ? tr('clusterAddon.confirmLimit', 'Saving a grant limited to namespaces removes {{addon}}. Lifting the limit later does not bring it back.', { addon }) +
        (grant?.expires_at ? ` ${tr('clusterAddon.confirmPermanent', 'Saving also makes this temporary grant permanent.')}` : '')
      : tr('clusterAddon.confirmTemporary', 'Saving makes this temporary grant permanent. {{addon}} may be removed with it.', { addon }),
    confirmLabel: tr('clusterAddon.confirmSave', 'Save'),
  })
}
