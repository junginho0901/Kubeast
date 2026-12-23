// What a bar gauge reads of its layout options (Grafana's orientation, namePlacement and legend).

export type NamePlacement = 'left' | 'top' | 'hidden'

/** Vertical bars stand side by side with their names under them; horizontal ones (auto too) are rows. namePlacement top puts the name above its bar, hidden writes none (the hover says it). */
export function barLayout(orientation: unknown, namePlacement: unknown): { vertical: boolean; name: NamePlacement } {
  return { vertical: orientation === 'vertical', name: namePlacement === 'top' ? 'top' : namePlacement === 'hidden' ? 'hidden' : 'left' }
}

/** The legend option: shown only when showLegend is true (Grafana's bar gauge hides it by default), at the bottom unless placement is right. */
export function legendOf(raw: unknown): { show: boolean; placement: 'bottom' | 'right' } {
  const l = raw && typeof raw === 'object' ? (raw as { showLegend?: unknown; placement?: unknown }) : {}
  return { show: l.showLegend === true, placement: l.placement === 'right' ? 'right' : 'bottom' }
}
