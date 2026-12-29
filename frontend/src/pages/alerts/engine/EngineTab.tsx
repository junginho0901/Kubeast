import { useState } from 'react'

import { useCluster } from '@/contexts/ClusterContext'
import ContactPointsTab from './ContactPointsTab'
import PoliciesTab from './PoliciesTab'
import HistoryTab from './HistoryTab'
import RulesTab from './RulesTab'
import SilencesTab from './SilencesTab'
import type { EngineTabId } from '@/components/alertEngine/tabs'

// One of the engine's tabs on the Alerts screen. Keyed by the cluster: a window or a page number of one cluster is
// gone once another is selected.
export default function EngineTab({ tab, onTab }: { tab: EngineTabId; onTab: (tab: EngineTabId) => void }) {
  const { currentCluster } = useCluster()
  // the rule whose history was asked for, on the cluster it was asked on
  const [asked, setAsked] = useState({ rule: '', cluster: '' })
  const historyOf = asked.cluster === currentCluster ? asked.rule : ''
  return <div key={`${tab}:${currentCluster}`} className="flex min-h-0 flex-1 flex-col gap-3" data-testid={`engine-panel-${tab}`}>
    {tab === 'rules' && <RulesTab cluster={currentCluster} onHistory={(rule) => { setAsked({ rule, cluster: currentCluster }); onTab('history') }} />}
    {tab === 'contacts' && <ContactPointsTab />}
    {tab === 'policy' && <PoliciesTab />}
    {tab === 'silences' && <SilencesTab cluster={currentCluster} />}
    {tab === 'history' && <HistoryTab cluster={currentCluster} ruleId={historyOf} onAllRules={() => setAsked({ rule: '', cluster: '' })} />}
  </div>
}
