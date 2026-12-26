import type { RuleForm } from '@/components/alertEngine/model'
import type { RuleSeed } from './ruleDraft'

/** The query with the threshold the panel draws, as the PrometheusRule draft writes it; without one, the query alone. */
export function engineSeedOf(seed: RuleSeed): Partial<RuleForm> {
  return { name: seed.title, expr: seed.threshold ? `(${seed.expr}) ${seed.threshold.op} ${seed.threshold.value}` : seed.expr }
}
