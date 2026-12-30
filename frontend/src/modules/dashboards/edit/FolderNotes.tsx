import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { dashboardsApi } from '../api'
import { canonicalFolder, foldersApi, foldersKey, givenRows, governingList, grantsApi, onePerPrincipal } from '../folders'
import { asLinks } from '../libraryPanels'
import type { Dashboard, Visibility } from '../model'
import { errorText } from '../variableState'
import { useDebounced } from './useDebounced'

/**
 * Under the folder field of a shared dashboard: what a save would refuse for the folder and what the folder's
 * permission list does, both the service's answer to validate. The folder lists the person is told of are read for a
 * server whose answer says nothing of the list.
 */
export default function FolderNotes({ document, visibility, saved, ownsIt }: {
  document: Dashboard
  visibility: Visibility
  // what is stored: none for a new dashboard
  saved?: { folder: string; visibility: Visibility }
  ownsIt: boolean
}) {
  const { t } = useTranslation()
  const shared = visibility === 'shared'
  const folder = useDebounced(document.metadata.folder ?? '', 500)
  const folders = useQuery({ queryKey: foldersKey, queryFn: ({ signal }) => foldersApi.list(signal), enabled: shared, retry: false, staleTime: 30_000 })
  const moved = !saved || saved.visibility !== 'shared' || canonicalFolder(saved.folder) !== canonicalFolder(folder)
  const check = useQuery({
    queryKey: ['dashboards', 'place-check', document.metadata.id ?? '', document.metadata.scope.cluster, folder],
    queryFn: () => dashboardsApi.validate(asLinks({ ...document, metadata: { ...document.metadata, folder } }), 'shared'),
    enabled: shared,
    retry: false,
  })
  if (!shared) return null
  const place = check.data?.place?.list
  const told = place === undefined && !check.isLoading ? governingList(folders.data ?? [], folder) : undefined
  const decides = place === 'open' || !!told
  const moving = !!saved && canonicalFolder(saved.folder) !== canonicalFolder(folder)
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="folder-notes">
      {moved && check.data?.refusals?.map((r) => <p key={r.code} role="alert" className="text-fg-critical" data-testid="folder-refusal">{r.message}</p>)}
      {moved && check.isError && <p role="alert" className="text-fg-warning-contrast" data-testid="folder-check-failed">{t('dashboards.folders.checkFailed', { reason: errorText(check.error) })}</p>}
      {folders.isError && <p role="alert" className="text-fg-warning-contrast" data-testid="folder-notes-unread">{t('dashboards.folders.unread', { reason: errorText(folders.error) })}</p>}
      {place === 'narrowed' && <p role="status" className="text-fg-neutral-muted" data-testid="folder-has-list">{t('dashboards.folders.onlyList')}</p>}
      {decides && <p role="status" className="text-fg-neutral-muted" data-testid="folder-has-list">{t('dashboards.folders.decides')}</p>}
      {(place === 'narrowed' || !!told) && moving && !ownsIt && <p role="status" className="text-fg-warning-contrast" data-testid="folder-owner-only-out">{t(place ? 'dashboards.folders.ownerOnlyOutNarrowed' : 'dashboards.folders.ownerOnlyOut')}</p>}
    </div>
  )
}

/** Under "Private": who may still open it. given: the dashboard's id, where the person may read who it was given to. */
export function PrivateNotes({ given }: { given?: string }) {
  const { t } = useTranslation()
  const access = useQuery({ queryKey: ['dashboards', 'access', given ?? ''], queryFn: ({ signal }) => grantsApi.access(given!, signal), enabled: !!given, retry: false })
  const count = access.data ? onePerPrincipal(givenRows(access.data.grants, Date.now())).length : 0
  return (
    <div className="flex flex-col gap-1 text-xs text-fg-neutral-muted" data-testid="private-notes">
      <p>{t('dashboards.permissions.adminMayOpen')}</p>
      {count > 0 && <p data-testid="private-still-given">{t('dashboards.permissions.stillGiven', { count })}</p>}
      {!!given && access.isError && <p role="alert" className="text-fg-warning-contrast" data-testid="private-given-unread">{t('dashboards.permissions.unread', { reason: errorText(access.error) })}</p>}
    </div>
  )
}
