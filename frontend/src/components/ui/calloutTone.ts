export type CalloutTone = 'neutral' | 'informative' | 'positive' | 'warning' | 'critical' | 'magic'

export const CALLOUT_CLASS: Record<CalloutTone, string> = {
  neutral: '',
  informative: 'callout-info',
  positive: 'callout-positive',
  warning: 'callout-warning',
  critical: 'callout-critical',
  magic: 'callout-magic',
}
