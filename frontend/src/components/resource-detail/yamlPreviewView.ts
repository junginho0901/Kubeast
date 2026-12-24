import type { YamlPreviewAnswer } from '@/services/api/types'
import { classifyReadFailure, failureFieldsOf, type ReadFailure } from '@/utils/aiContext/readFailure'

// What the Preview changes window says, from what the read came to. The window and the floating chat read this one place,
// so both say the same of it: reading, refused, failed (with the reason), nothing to change, or the lines.
export type PreviewRead = { state: 'reading' } | { state: 'done'; answer: YamlPreviewAnswer } | { state: 'failed'; failure: ReadFailure }

export type PreviewView =
  | { kind: 'reading' }
  | { kind: 'failed'; reason: string; refused: boolean }
  | { kind: 'none'; masked: string[] }
  | { kind: 'toolarge'; from: number; to: number; masked: string[] }
  | { kind: 'diff'; diff: string; masked: string[] }

export const failedRead = (err: unknown): PreviewRead => ({ state: 'failed', failure: classifyReadFailure(err) })

export function previewView(read: PreviewRead): PreviewView {
  if (read.state === 'reading') return { kind: 'reading' }
  if (read.state === 'failed') return { kind: 'failed', reason: read.failure.reason, refused: read.failure.refused === true }
  const { answer } = read
  const masked = answer.changed_masked ?? []
  if (answer.too_large) return { kind: 'toolarge', from: answer.changed_from ?? 0, to: answer.changed_to ?? 0, masked }
  // The server leaves `unchanged` out where a masked diff cannot tell: then only an empty diff with no value written is none.
  const none = answer.unchanged === true || (answer.unchanged === undefined && !answer.diff.trim() && masked.length === 0)
  return none ? { kind: 'none', masked } : { kind: 'diff', diff: answer.diff, masked }
}

const DIFF_IN_CHAT = 4096

/**
 * The window as the floating chat gets it. A Secret's diff is not put in (its masked lines are keys only, but the layer
 * of a Secret carries no lines at all): the names of what the text writes or clears stand in.
 */
export function previewLayer(args: { kind: string; namespace: string | null; name: string; read: PreviewRead }): Record<string, unknown> {
  const { kind, namespace, name, read } = args
  const base = { kind, namespace, name }
  if (read.state === 'reading') return { ...base, reading: true }
  if (read.state === 'failed') {
    // A Secret's refusal can repeat the values an admission webhook refused: the layer holds the kind of failure, not its words.
    if (kind === 'Secret') return { ...base, ...failureFieldsOf('', read.failure.refused ? { refused: true, reason: 'refused' } : { status: read.failure.status, reason: 'the cluster refused the preview' }) }
    return { ...base, ...failureFieldsOf('', read.failure) }
  }
  const { answer } = read
  const view = previewView(read)
  if (view.kind === 'toolarge') return { ...base, too_large: true, changed_from_lines: view.from, changed_to_lines: view.to, changed_masked: answer.changed_masked }
  if (view.kind === 'none') return { ...base, changes: 'none', changed_masked: answer.changed_masked }
  if (kind === 'Secret') return { ...base, lines_added: answer.lines_added, lines_removed: answer.lines_removed, changed_masked: answer.changed_masked, kept_masked: answer.kept_masked }
  return {
    ...base,
    lines_added: answer.lines_added,
    lines_removed: answer.lines_removed,
    diff: answer.diff.slice(0, DIFF_IN_CHAT),
    diff_cut: answer.diff.length > DIFF_IN_CHAT ? true : undefined,
    changed_masked: answer.changed_masked,
  }
}
