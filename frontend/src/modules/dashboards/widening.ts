// Who a save that the service says widens would show a dashboard to: the sentence its owner is asked.

import type { TFunction } from 'i18next'

import { dashboardsApi } from './api'
import { foldersApi, widenedTo } from './folders'
import { asLinks } from './libraryPanels'
import type { Dashboard } from './model'

/** From the service's answer about the folder (place) where it gives one, else from the folder lists the person is told of. */
export async function wideningMessage(t: TFunction, doc: Dashboard, cluster: string): Promise<string> {
  const say = (key: string, o?: { cluster: string }) => (o ? t(key, o) : t(key))
  const place = await dashboardsApi.validate(asLinks(doc), 'shared').then((a) => a.place, () => undefined)
  if (place?.list === 'narrowed') return t('dashboards.folders.widenToNarrowed')
  if (place) return widenedTo(say, [], '', cluster)
  const lists = await foldersApi.list().catch(() => undefined)
  return widenedTo(say, lists, doc.metadata.folder ?? '', cluster)
}
