import RuleEditor from '@/components/alertEngine/RuleEditor'
import { engineSeedOf } from './engineSeed'
import type { RuleSeed } from './ruleDraft'

// A panel's "make an alert rule" with alerting.mode c: the engine's own rule window, filled from the panel.
export default function EngineRuleDraft({ seed, cluster, onClose }: { seed: RuleSeed; cluster: string; onClose: () => void }) {
  return <RuleEditor cluster={cluster} initial={engineSeedOf(seed)} onClose={onClose} />
}
