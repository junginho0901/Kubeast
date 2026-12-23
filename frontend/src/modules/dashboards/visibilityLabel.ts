import type { TFunction } from 'i18next'

import type { TeamRef, Visibility } from './model'

/**
 * The words for a dashboard's visibility in the list's column and the settings: Private, Shared, or "Team: a, b".
 * DashboardListPage's cell and the view page's badge take it in place of their own two-way choice.
 */
export function visibilityLabel(t: TFunction, visibility: Visibility, teams?: TeamRef[]): string {
  if (visibility === 'team') return t('dashboards.teamSharing.listTeam', { teams: (teams ?? []).map((x) => (x.source === 'oidc' ? t('dashboards.teamSharing.ssoName', { name: x.name }) : x.name)).join(', ') })
  return visibility === 'shared' ? t('dashboards.list.shared') : t('dashboards.list.private')
}
