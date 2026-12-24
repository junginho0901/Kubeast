import type { Tone } from '@/components/ui/badgeTone'

// The label colour a summary card was given, as the tone Stat takes.
export const summaryTone = (cls: string): Tone | undefined => (cls.includes('positive') ? 'positive' : cls.includes('warning') ? 'warning' : cls.includes('critical') || cls.includes('summary-text') ? 'critical' : undefined)
