// What the receivers screens say about a server's answer.

import type { TFunction } from 'i18next'

import type { AlertingReceiverRow } from '@/services/api/alerting'
import type { Refused } from '@/utils/alertingAnswer'
import { knownWarning, whyRow } from './receiverForm'

const REFUSED = ['unsupported_fields', 'not_managed', 'gitops_managed', 'write_target', 'secret_not_managed', 'secret_required', 'unknown_strategy', 'conflict', 'exists', 'forbidden']

export function refusedText(t: TFunction, r: Refused): string {
  if (r.kind === 'unknown') return t('alertReceivers.refused.unknown')
  return REFUSED.includes(r.reason) ? t(`alertReceivers.refused.${r.reason}`, { detail: r.detail }) : t('alertReceivers.refused.other', { detail: r.detail })
}

export const warningText = (t: TFunction, code: string): string => (knownWarning(code) ? t(`alertReceivers.warning.${code}`) : code)

export const whyText = (t: TFunction, row: Pick<AlertingReceiverRow, 'source' | 'unsupported'>): string =>
  t(`alertReceivers.why.${whyRow(row)}`, { field: row.unsupported })
