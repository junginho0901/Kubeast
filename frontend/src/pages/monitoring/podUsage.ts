// Usage against the limit: yellow from 60%, red from 80% (the node bars' thresholds); no limit, no colour.
export const usageTone = (pct: number | null) => (pct === null ? 'text-fg-neutral' : pct >= 80 ? 'text-fg-critical' : pct >= 60 ? 'text-fg-warning' : 'text-fg-neutral')
