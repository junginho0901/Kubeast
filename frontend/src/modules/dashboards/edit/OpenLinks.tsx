import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { linkOpenness } from '../access'
import { libraryPanelsApi } from '../libraryPanels'
import { libraryVariablesApi } from '../libraryVariables'
import type { Dashboard } from '../model'

const GROUPS = [
  { open: 'own', heading: 'linksOpen', way: 'linksUnlinkOwn' },
  { open: 'other', heading: 'linksOthers', way: 'linksUnlinkOthers' },
  { open: 'unknown', heading: 'linksUnknown', way: '' },
] as const

interface Link {
  // the library item's id, the name it goes by and where the dashboard draws it
  id: string
  name: string
  at: string
}

/**
 * Under "View only" in Settings: the library panels and variables the dashboard draws that "view only" does not hold, and
 * what can be done about each. The owner's own can be set to View only or unlinked; another person's can only be
 * unlinked, as its author may always change it; one the lists do not hold (private to another, or past their limit) is
 * said as not checked.
 */
export default function OpenLinks({ doc, owner }: { doc: Dashboard; owner: string }) {
  const { t } = useTranslation()
  const panels: Link[] = Object.entries(doc.spec.panels ?? {}).flatMap(([key, p]) => (p.libraryPanel
    ? [{ id: p.libraryPanel.id, name: p.libraryPanel.name ?? '', at: p.title || key }] : []))
  const variables: Link[] = (doc.spec.variables ?? []).flatMap((v) => (v.libraryVariable
    ? [{ id: v.libraryVariable.id, name: v.libraryVariable.name ?? '', at: `$${v.name}` }] : []))
  const keptPanels = useQuery({ queryKey: ['dashboards', 'library', 'list', ''], queryFn: ({ signal }) => libraryPanelsApi.list({}, signal), enabled: panels.length > 0, retry: false, staleTime: 15_000 })
  const keptVariables = useQuery({ queryKey: ['dashboards', 'library-variables', 'list', ''], queryFn: ({ signal }) => libraryVariablesApi.list({}, signal), enabled: variables.length > 0, retry: false, staleTime: 15_000 })

  if ((panels.length > 0 && keptPanels.isError) || (variables.length > 0 && keptVariables.isError)) {
    return <p className="text-xs text-fg-warning-contrast" data-testid="settings-open-links-unread">{t('dashboards.viewOnly.linksUnread')}</p>
  }
  const sorted = (links: Link[], kind: 'linkPanel' | 'linkVariable', rows: Array<{ id: string; name: string; visibility: string; owner_user_id: string; edit_access?: 'inherit' | 'owner' }> | undefined) =>
    (rows ? links.flatMap((l) => {
      const row = rows.find((r) => r.id === l.id)
      const open = linkOpenness(row, owner)
      return open ? [{ ...l, kind, open, name: row?.name || l.name }] : []
    }) : [])
  const found = [...sorted(panels, 'linkPanel', keptPanels.data?.items), ...sorted(variables, 'linkVariable', keptVariables.data?.items)]
  if (found.length === 0) return null
  return (
    <div role="status" className="flex flex-col gap-1 text-xs text-fg-warning-contrast" data-testid="settings-open-links">
      {GROUPS.map(({ open, heading, way }) => {
        const links = found.filter((l) => l.open === open)
        if (links.length === 0) return null
        return (
          <div key={open} className="flex flex-col gap-1" data-testid={`settings-open-links-${open}`}>
            <p>{t(`dashboards.viewOnly.${heading}`)}</p>
            <ul className="list-disc pl-4 [overflow-wrap:anywhere]">
              {links.map((l) => (
                <li key={`${l.kind}/${l.at}`} data-testid="settings-open-link">
                  {t(`dashboards.viewOnly.${l.kind}`, { at: l.at, name: l.name || t('dashboards.viewOnly.linkUnknown') })}
                </li>
              ))}
            </ul>
            {way && <p>{t(`dashboards.viewOnly.${way}`)}</p>}
          </div>
        )
      })}
    </div>
  )
}
