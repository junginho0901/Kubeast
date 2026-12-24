import type { PanelShown } from '../panelState'

// the preview states the panel editor's AI help treats as a broken query: the AI is told the server's reason and a fix starts by itself
const BROKEN_PREVIEW = ['failed', 'refused', 'limited', 'too_heavy', 'refresh_failed', 'no_data']

export const isBrokenPreview = (told: Pick<PanelShown, 'state'> | null): boolean => told !== null && BROKEN_PREVIEW.includes(told.state)

// what the AI is told about a broken preview: the server's reason, else the state; nothing for an empty answer (it has its own flag)
export const brokenPreviewError = (told: Pick<PanelShown, 'state' | 'reason'> | null): string =>
  told && told.state !== 'no_data' && isBrokenPreview(told) ? told.reason ?? told.state : ''
