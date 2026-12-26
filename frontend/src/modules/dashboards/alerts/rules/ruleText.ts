// What the rule screens say about a server's answer (ruleWords.tsx draws a check's).

import type { TFunction } from 'i18next'

import type { Refused } from './ruleForm'

const WARNINGS = [
  'no_prometheusrule_crd', 'duplicates_unchecked', 'duplicate_alertname', 'tracked_by_gitops', 'not_managed', 'unsupported_fields', 'object_unchecked',
  'selector_unknown', 'selector_mismatch', 'namespace_not_watched', 'rbac_unknown', 'rbac_denied', 'state_unknown', 'no_metrics_store',
]

export const warningText = (t: TFunction, code: string, detail = ''): string =>
  WARNINGS.includes(code) ? t(`dashboards.rulesEdit.warning.${code}`, { detail }) : `${code}${detail ? `: ${detail}` : ''}`

/** Why a write was refused, in words; the server's own sentence where there are none here. */
export function refusedText(t: TFunction, r: Refused): string {
  const known = ['unsupported_fields', 'not_managed', 'gitops_managed', 'write_target', 'no_prometheusrule_crd', 'conflict', 'exists', 'duplicate_alertname']
  if (r.kind === 'unknown') return t('dashboards.rulesEdit.refused.unknown')
  if (r.reason === 'conflict') return t('dashboards.rulesEdit.refused.conflict')
  if (known.includes(r.reason)) return t(`dashboards.rulesEdit.refused.${r.reason}`, { detail: r.detail })
  return t('dashboards.rulesEdit.refused.other', { detail: r.detail })
}

export function downloadYaml(name: string, yaml: string): void {
  const url = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${name}.yaml`
  a.click()
  URL.revokeObjectURL(url)
}
