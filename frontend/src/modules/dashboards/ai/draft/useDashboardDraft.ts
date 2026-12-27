import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { api } from '@/services/api'
import { aiApi } from '@/services/api/ai'
import { getCurrentClusterID } from '@/services/clusterRef'
import type { ChatStreamState } from '@/services/chatStreamManager'
import { dashboardDraftStreamManager as manager } from '@/services/dashboardDraftStreamManager'
import { stripToolDetails } from '@/services/chatTextUtils'
import type { TurnUsage } from '@/utils/turnUsage'
import { planOf, type DashboardPlan } from '@/components/dashboardPlan'
import { fillLinkedVariables } from '../../libraryVariables'
import { draftEnvelope } from '../../preview'
import type { Dashboard, DashboardEnvelope } from '../../model'
import { DRAFT_TOOL, MAX_BASE_CHARS, SESSION_GONE, hasPanels, pickCard, refusalKey, stepOf, type DraftCall } from './draft'

// The new-dashboard screen's AI draft, one press = one turn of the dashboard-draft route. The card the turn leaves waits
// for an approval nobody gives here: "put into the editor" rejects it (the document was read when the card came, since a
// card of ten minutes keeps only a masked copy after that) and hands the document to the editor, whose Save is the
// approval. This hook never calls the approval route.

export interface DraftCard {
  id: string
  envelope: DashboardEnvelope
  // the plan of the call that made the card, so the table stays that of the document the card hands over
  plan: DashboardPlan | null
  // the card's document as it was written: what a further change is asked of
  raw: Dashboard
  // the editor's document when the chain of changes was begun, and the document that chain began with (none: a new draft)
  since?: Dashboard
  origin?: Dashboard
  // what the drafts before this one of the chain already dropped of the values the AI was given only hidden
  gone?: Gone[]
}

// one panel or variable that lost such a value: `of` says which (absent where the plan gave names only)
type Gone = { of?: string; name: string }

export type DraftPhase = 'idle' | 'running' | 'done' | 'failed'

export function useDashboardDraft() {
  const { t } = useTranslation()
  const [stream, setStream] = useState<ChatStreamState>(manager.getState())
  const [started, setStarted] = useState(false)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [card, setCard] = useState<DraftCard | null>(null)
  const [usage, setUsage] = useState<TurnUsage | null>(null)
  const [refused, setRefused] = useState('')
  const [refusedDetail, setRefusedDetail] = useState('')
  // the card of the turn before, kept while a new turn runs: it stays the draft unless the turn makes a new card
  const [held, setHeld] = useState<DraftCard | null>(null)
  const heldRef = useRef<DraftCard | null>(null)
  const rejected = useRef(new Set<string>())
  const session = useRef<string | null>(null)
  // the words of the last press, for the one that asks them again when the turn left no draft
  const asked = useRef('')
  const read = useRef(new Set<string>())
  const using = useRef(false)
  const [readFailed, setReadFailed] = useState(false)
  const [rereads, setRereads] = useState(0)
  const [tooBig, setTooBig] = useState(false)
  // what the card of the turn that runs keeps of the press
  const turn = useRef<Pick<DraftCard, 'since' | 'origin' | 'gone'>>({})

  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    const off = manager.subscribe(setStream)
    return () => {
      gone.current = true
      off()
      void manager.stop()
    }
  }, [])

  const toolCalls = (stream.toolCalls ?? []) as DraftCall[]
  const waiting = started ? pickCard(toolCalls) : null
  const waitingId = waiting?.id ?? null
  const reject = useCallback(async (id: string, reason = t('dashboards.ai.draft.rejectReason')) => {
    if (rejected.current.has(id)) return
    rejected.current.add(id)
    try {
      await aiApi.rejectToolCall(id, reason)
    } catch {
      // a card that already ended (409) or a refusal that did not reach the server leaves nothing waiting to approve here
    }
  }, [t])
  // the read below must not start again when these change
  const rejectNow = useRef(reject)
  rejectNow.current = reject
  const replacedWords = useRef('')
  replacedWords.current = t('dashboards.ai.draft.replacedReason')
  const waitingNow = useRef(waiting)
  waitingNow.current = waiting

  // the document of a waiting card is read as soon as the card comes
  useEffect(() => {
    if (!waitingId || read.current.has(waitingId)) return
    read.current.add(waitingId)
    setReadFailed(false)
    void aiApi.getToolApproval(waitingId).then(async (approval) => {
      // the card's linked variables hold no definition: read as the person, so the preview asks what they read
      const made = draftEnvelope(approval)
      const envelope = made && { ...made, dashboard: await fillLinkedVariables(made.dashboard) }
      const now = waitingNow.current
      if (now?.id !== waitingId) {
        // the turn moved on while it was read: the card would wait for an approval in AI Chat that nobody here will give
        if (heldRef.current?.id !== waitingId) void rejectNow.current(waitingId, replacedWords.current)
        return
      }
      if (envelope) setCard({ id: waitingId, envelope, plan: now.call.plan ? planOf(now.call.plan) : null, raw: approval.args.dashboard as Dashboard, ...turn.current })
    }).catch(() => {
      read.current.delete(waitingId)
      setReadFailed(true)
    })
  }, [waitingId, rereads])

  /** One more read of the waiting card after a failed one; nothing asks again by itself. */
  const reread = useCallback(() => setRereads((n) => n + 1), [])

  const finished = started && stream.status === 'completed'
  useEffect(() => {
    if (!finished || !stream.sessionId) return
    let live = true
    void api.getSession(stream.sessionId).then((detail) => {
      const last = [...(detail.messages ?? [])].reverse().find((m) => m.role === 'assistant')
      if (live) setUsage((last?.usage as TurnUsage | undefined) ?? null)
    }).catch(() => undefined)
    return () => { live = false }
  }, [finished, stream.sessionId])

  const fresh = waiting && card?.id === waitingId ? card : null
  const freshId = fresh?.id ?? null
  // a new card replaces the one of the turn before, which would otherwise wait ten minutes for an approval in AI Chat
  useEffect(() => {
    const old = heldRef.current
    if (!freshId || !old || old.id === freshId) return
    heldRef.current = null
    setHeld(null)
    void reject(old.id, t('dashboards.ai.draft.replacedReason'))
  }, [freshId, reject, t])

  // `editor` is the editor's document as it stands at the press; with panels it is what the words change
  const start = useCallback(async (text: string, editor?: Dashboard) => {
    const message = text.trim()
    if (!message) return
    // the card stays (and stays waiting) until the turn makes a new one; a second press before that keeps the first one's
    const prev = fresh ?? heldRef.current
    // the card not handed over yet is what the words change, else the editor's panels; a card that came and was not read is
    // left to the server, which holds it
    const unread = waiting !== null && fresh === null
    const origin = prev ? (prev.origin ?? prev.raw) : hasPanels(editor) ? editor : undefined
    const full = unread ? undefined : prev ? prev.raw : origin
    // an imported dashboard's source is not what the words change: it stays in the editor and is not sent
    const { source: _source, ...document } = full ?? ({} as Partial<Dashboard>)
    setTooBig(false)
    if (full && JSON.stringify(document).length > MAX_BASE_CHARS) {
      setTooBig(true)
      return
    }
    const base = full ? { document: document as Dashboard, from: prev ? 'card' : 'editor' } : undefined
    turn.current = { since: prev ? prev.since : editor, origin, gone: prev ? goneOf(prev) : undefined }
    asked.current = message
    // a card that came before the effect replaced the held one leaves the held one behind
    const left = heldRef.current
    if (left && prev && left.id !== prev.id) void reject(left.id, t('dashboards.ai.draft.replacedReason'))
    heldRef.current = prev
    setHeld(prev)
    setRefused('')
    setRefusedDetail('')
    setUsage(null)
    setCard(null)
    setReadFailed(false)
    read.current.clear()
    setStarted(true)
    try {
      let id = session.current
      if (!id) {
        const askedOf = getCurrentClusterID()
        id = (await api.createSession(t('dashboards.ai.draft.sessionTitle'))).id
        // The screen went or another cluster was selected meanwhile: the request was for the one before, and nobody
        // would see the card it left waiting. The conversation made for it holds nothing.
        if (gone.current || getCurrentClusterID() !== askedOf) {
          void api.deleteSession(id).catch(() => undefined)
          return
        }
        session.current = id
        setSessionId(id)
      }
      const answer = base ? await manager.startSessionChat(id, message, { base }) : await manager.startSessionChat(id, message)
      if (answer === 'refused') {
        const state = manager.getState()
        const status = typeof state.errorArgs?.status === 'number' ? state.errorArgs.status : undefined
        const detail = typeof state.errorArgs?.detail === 'string' ? state.errorArgs.detail : (state.error ?? '')
        // a server from before `base` refuses the field: the words are not sent again without the document they are about
        const key = base && status === 422 && !detail.includes('base.document') ? 'dashboards.ai.draft.refused.oldServer' : refusalKey(status, detail)
        setRefused(key ? t(key) : (state.error ?? ''))
        setRefusedDetail(key ? (state.error ?? '') : '')
        if (key === SESSION_GONE) {
          // the conversation is gone: the next press starts a new one
          session.current = null
          setSessionId(null)
        }
      }
    } catch (err) {
      setRefused(err instanceof Error ? err.message : String(err))
    }
  }, [t, fresh, waiting, reject])

  const stop = useCallback(() => { void manager.stop() }, [])

  const clear = useCallback(() => {
    manager.reset()
    read.current.clear()
    heldRef.current = null
    setHeld(null)
    setStarted(false)
    setCard(null)
    setUsage(null)
    setRefused('')
    setRefusedDetail('')
    setTooBig(false)
  }, [])

  const running = started && stream.isStreaming
  // the draft on screen: the turn's new card, else the card of the turn before
  const shown = fresh ?? held

  /** Rejects the card and hands its document over; the editor's Save is the approval. `may` asks first: a no leaves the card. */
  const use = useCallback(async (onUse: (envelope: DashboardEnvelope, approvalId: string, card: DraftCard) => void, may?: (card: DraftCard) => Promise<boolean>) => {
    if (!shown || running || using.current) return
    using.current = true
    const taken = shown
    try {
      if (may && !(await may(taken))) return
      await reject(taken.id)
      onUse(taken.envelope, taken.id, taken)
      clear()
    } finally {
      using.current = false
    }
  }, [shown, running, reject, clear])

  const discard = useCallback(async () => {
    if (shown) await reject(shown.id)
    clear()
    // the next request starts a session with no rejection in its history
    session.current = null
    setSessionId(null)
  }, [shown, reject, clear])

  const failed = started && (refused !== '' || stream.status === 'error')
  const phase: DraftPhase = !started ? 'idle' : running ? 'running' : failed ? 'failed' : finished ? 'done' : 'idle'
  const calls = toolCalls.filter((c) => c.function)
  // the table shows the plan of the card the document comes from; the last create call's only while no card waits
  const turnPlan = waiting?.call.plan ? planOf(waiting.call.plan) : lastPlan(toolCalls)
  // a kept card (the turn made none) shows its own plan, so the table is the document Put into the editor hands over
  const kept = fresh === null && held !== null
  const plan = kept ? (held.plan ?? turnPlan) : turnPlan
  return {
    phase,
    step: stepOf(calls),
    count: calls.length,
    queued: stream.queued,
    say: finished ? stripToolDetails(stream.content ?? '').trim() : '',
    plan,
    turnPlan,
    kept,
    hiddenGone: shown ? goneOf(shown).map((e) => e.name) : [],
    // the places the turn's last create call was refused for: a value the AI was given only hidden would have left
    hiddenRefused: finished ? refusedPlaces(toolCalls) : [],
    card: shown,
    // a card has come and its document is not read yet
    waiting: waiting !== null && fresh === null,
    request: asked.current,
    cardReadFailed: waiting !== null && readFailed && fresh === null,
    reread,
    // the document is too long to be sent for a change
    tooBig,
    usage,
    error: failed ? (refused || stream.error || t('dashboards.ai.draft.failedUnknown')) : '',
    errorDetail: failed ? refusedDetail : '',
    sessionId,
    start,
    stop,
    use,
    discard,
  }
}

// an entry a panel: two panels of one title are two, and one that both cards name is not counted twice
const goneOf = (card: DraftCard): Gone[] => {
  const out = [...(card.gone ?? [])]
  const left = [...out]
  for (const next of card.plan?.hidden_had ?? (card.plan?.hidden_gone ?? []).map((name): Gone => ({ name }))) {
    const at = left.findIndex((e) => (e.of && next.of ? e.of === next.of : e.name === next.name))
    if (at < 0) out.push(next)
    else left.splice(at, 1)
  }
  return out
}

function refusedPlaces(calls: DraftCall[]): string[] {
  const last = [...calls].reverse().find((c) => c.function === DRAFT_TOOL)
  try {
    const answer = JSON.parse(String(last?.result ?? '')) as { error?: unknown; problems?: { path?: unknown }[] }
    return answer.error === 'hidden_value' ? (answer.problems ?? []).map((p) => String(p.path ?? '')).filter(Boolean) : []
  } catch {
    return []
  }
}

/** The plan of the last create call that has one: the card's, or the check's when it kept the dashboard from a card. */
function lastPlan(calls: DraftCall[]): DashboardPlan | null {
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i].function === DRAFT_TOOL && calls[i].plan) return planOf(calls[i].plan)
  }
  return null
}
