// Files in a chat question (chart ai.attachments, on only when /cluster/features names its limits). The server keeps
// none of them: the saved question holds one line per file (MARKER), and this tab keeps the files it sent in its memory
// to send again with the next questions of the conversation (earlier_attachments), until a reload, a sign-out or
// another sign-in (onSessionChange), as maskValues keeps an answer's values.

import { onSessionChange } from './auth'
import type { AttachmentLimits } from './api/types'

export type AttachmentKind = 'image' | 'text'

// A file ready to go with the next question: base64 of the bytes the server gets (an image after it was shrunk).
export interface PendingAttachment {
  id: string
  kind: AttachmentKind
  name: string
  mediaType: string
  data: string
  bytes: number
  lines?: number
}

// A file a question carried, by the sha256 head the server named it with.
export interface KeptAttachment {
  kind: AttachmentKind
  name: string
  mediaType: string
  data: string
  sha12: string
}

export interface WireAttachment {
  kind: AttachmentKind
  name: string
  media_type: string
  data: string
}

// One line of a saved question per file, as ai-service writes it (app/services/ai/attachments.py MARKER).
const MARKER = /^\[(image|file) attached: (.+) · sha256:([0-9a-f]{12})\]$/
const SIZE_OR_LINES = / · ([0-9][0-9.]* (?:B|KB|MB)|[0-9]+ lines)$/

export interface MarkedFile {
  kind: AttachmentKind
  name: string
  // "312 KB" for an image, "4812 lines" for a text file
  detail: string
  sha12: string
}

// A saved question's text and the files its last lines name; text without such lines is the text as it is.
export function splitQuestion(content: string): { text: string; files: MarkedFile[] } {
  if (!content || !content.includes(' attached: ')) return { text: content, files: [] }
  const lines = content.split('\n')
  const files: MarkedFile[] = []
  while (lines.length > 0) {
    const m = MARKER.exec(lines[lines.length - 1])
    if (!m) break
    const rest = m[2]
    const d = SIZE_OR_LINES.exec(rest)
    files.unshift({
      kind: m[1] === 'image' ? 'image' : 'text',
      name: d ? rest.slice(0, d.index) : rest,
      detail: d ? d[1] : '',
      sha12: m[3],
    })
    lines.pop()
  }
  if (files.length === 0) return { text: content, files }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return { text: lines.join('\n'), files }
}

export function toWire(a: { kind: AttachmentKind; name: string; mediaType: string; data: string }): WireAttachment {
  return { kind: a.kind, name: a.name, media_type: a.mediaType, data: a.data }
}

// The bytes a file takes in the request body (base64 and its JSON around it).
export function wireBytes(a: { name: string; data: string }): number {
  return a.data.length + a.name.length + 80
}

// --- this tab's memory --------------------------------------------------------------------------------------------

interface SessionFiles {
  // in the order they were sent, each with the question number it came with (1 = the conversation's first in this tab)
  files: { file: KeptAttachment; turn: number }[]
  turns: number
}

const bySession = new Map<string, SessionFiles>()
const bySha = new Map<string, KeptAttachment>()
// past this many files in all, the oldest are forgotten
const KEPT_FILES = 200

// After the server saved a question with files: each pending file takes the sha256 head of its line, in order.
export function keepSentFiles(sessionId: string, savedQuestion: string, sent: PendingAttachment[]) {
  const { files } = splitQuestion(savedQuestion)
  const entry = bySession.get(sessionId) ?? { files: [], turns: 0 }
  entry.turns += 1
  files.forEach((marked, i) => {
    const p = sent[i]
    if (!p || p.kind !== marked.kind) return
    const kept: KeptAttachment = { kind: p.kind, name: p.name, mediaType: p.mediaType, data: p.data, sha12: marked.sha12 }
    entry.files.push({ file: kept, turn: entry.turns })
    bySha.set(marked.sha12, kept)
  })
  bySession.delete(sessionId)
  bySession.set(sessionId, entry)
  let total = 0
  for (const e of bySession.values()) total += e.files.length
  for (const [id, e] of bySession) {
    if (total <= KEPT_FILES) break
    total -= e.files.length
    for (const f of e.files) bySha.delete(f.file.sha12)
    bySession.delete(id)
  }
}

// The stream's question callback for a question sent with these files (chatStreamManager.startSessionChat).
export function keepFilesOf(sessionId: string, sent: PendingAttachment[]): (savedQuestion: string) => void {
  return (savedQuestion) => keepSentFiles(sessionId, savedQuestion, sent)
}

// A question of this conversation without files still counts as a turn for resendTurns.
export function countQuestion(sessionId: string) {
  const entry = bySession.get(sessionId)
  if (entry) entry.turns += 1
}

// The files to send again with the next question: of the last resendTurns questions (0 = all), newest first, within
// what the request body may still take.
export function earlierFiles(sessionId: string, limits: AttachmentLimits, bodyLeft: number): WireAttachment[] {
  const entry = bySession.get(sessionId)
  if (!entry) return []
  const fromTurn = limits.resendTurns > 0 ? entry.turns - limits.resendTurns + 1 : 1
  const out: WireAttachment[] = []
  let left = bodyLeft
  for (const { file, turn } of [...entry.files].reverse()) {
    if (turn < fromTurn) continue
    const size = wireBytes(file)
    if (size > left) continue
    left -= size
    out.push(toWire(file))
  }
  return out.reverse()
}

const MIB = 1024 * 1024
// what the question's own text and the request's JSON take beside the files
const BODY_MARGIN = 256 * 1024

// The request body's files for a question: this question's, and the conversation's earlier ones this tab holds within
// what the body may still take. Nothing with the switch off (limits null), so the request is the one it was.
export function attachmentBody(
  sessionId: string,
  files: PendingAttachment[],
  limits: AttachmentLimits | null,
): Record<string, unknown> {
  if (!limits) return {}
  const out: Record<string, unknown> = {}
  if (files.length > 0) out.attachments = files.map(toWire)
  const used = files.reduce((n, a) => n + wireBytes(a), 0)
  const earlier = earlierFiles(sessionId, limits, limits.maxRequestMB * MIB - BODY_MARGIN - used)
  if (earlier.length > 0) out.earlier_attachments = earlier
  if (files.length === 0) countQuestion(sessionId)
  return out
}

// Whether this tab still holds the file a saved question names (else it was sent from another tab, or before a reload).
export function keptFile(sha12: string): KeptAttachment | undefined {
  return bySha.get(sha12)
}

export function forgetAttachments() {
  bySession.clear()
  bySha.clear()
}

onSessionChange(forgetAttachments)
