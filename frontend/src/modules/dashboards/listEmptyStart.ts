import { draftOffered, type DraftOffer } from './ai/draft/draft'

export interface StartLink {
  key: 'templates' | 'ai' | 'import'
  to: string
  state?: { ai: true }
  label: string
}

/**
 * The ways to a first dashboard shown where the list is empty: none unless the person may write, none while the list is
 * narrowed (a search, a tag, a folder, the starred filter, only mine), AI only where the new editor draws its AI box
 * (the same `draftOffered` the editor asks, for a dashboard with no panel).
 */
export function startLinks({ mayWrite, filtered, offer }: { mayWrite: boolean; filtered: boolean; offer: Omit<DraftOffer, 'panels'> }): StartLink[] {
  if (!mayWrite || filtered) return []
  return [
    { key: 'templates', to: '/dashboards?tab=templates', label: 'dashboards.list.startTemplates' },
    ...(draftOffered({ ...offer, panels: 0 }) ? [{ key: 'ai' as const, to: '/dashboards/new', state: { ai: true as const }, label: 'dashboards.list.startAi' }] : []),
    { key: 'import', to: '/dashboards/import', label: 'dashboards.list.startImport' },
  ]
}
