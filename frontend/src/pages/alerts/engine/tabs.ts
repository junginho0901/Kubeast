// The engine's tabs on the Alerts screen (alerting.mode c). Screen names stay English in every language.

export type EngineTabId = 'rules' | 'contacts' | 'policy' | 'silences' | 'history'

export interface EngineTabDef {
  id: EngineTabId
  label: string
}

// reads: the selected cluster as a whole; manages: admin.alerting.manage, whose two settings are the whole install's.
export function engineTabs({ reads, manages }: { reads: boolean; manages: boolean }): EngineTabDef[] {
  return [
    ...(reads ? [{ id: 'rules' as const, label: 'alertEngine.tab.rules' }] : []),
    ...(manages ? [{ id: 'contacts' as const, label: 'alertEngine.tab.contacts' }, { id: 'policy' as const, label: 'alertEngine.tab.policy' }] : []),
    ...(reads ? [{ id: 'silences' as const, label: 'alertEngine.tab.silences' }, { id: 'history' as const, label: 'alertEngine.tab.history' }] : []),
  ]
}
