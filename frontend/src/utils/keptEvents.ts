import { replaceEqualDeep } from '@tanstack/react-query'

// A describe answers without events, with why in events_error, when it could not read them. The events held of the same
// object then stay beside that reason: an answer with both is one whose events were read before.

type Fields = Record<string, unknown>

// Nothing held stays when the events are not the caller's to read. The server says so in events_refused; one that does
// not say it (an older one) is read by the words of its reason.
const REFUSED = /forbidden|unauthorized|asked for the client to provide credentials/i

export const EVENTS_READ_BEFORE = 'Could not read the events again; these are the ones read before.'

// The object each list of events was read for, as first seen: a watch frame may put another object's uid over the answer.
const readFor = new WeakMap<unknown[], string>()

const fields = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : undefined)

// An answer without a uid (EndpointSlice, a generic object) says when its object was created.
function objectOf(answer: Fields | undefined): string {
  if (typeof answer?.uid === 'string' && answer.uid) return `uid ${answer.uid}`
  if (typeof answer?.created_at === 'string' && answer.created_at) return `created ${answer.created_at}`
  return ''
}

/** Whether events are those of `object`: the first object they are seen with is the one they are of. */
export function eventsAreOf(events: unknown, object: string | undefined): boolean {
  if (!Array.isArray(events) || !object) return true
  const of = readFor.get(events)
  if (of === undefined) readFor.set(events, object)
  return of === undefined || of === object
}

/** The queries' structuralSharing: TanStack Query's own, over an answer that keeps the events held of its object. */
export function keepEvents(held: unknown, answer: unknown): unknown {
  const before = fields(held)
  const next = fields(answer)
  const object = objectOf(next)
  const keeps = !!next && typeof next.events_error === 'string' && next.events === undefined &&
    !(typeof next.events_refused === 'boolean' ? next.events_refused : REFUSED.test(next.events_error)) &&
    Array.isArray(before?.events) && !!object && object === (readFor.get(before.events) ?? objectOf(before))
  const shared = replaceEqualDeep(held, keeps ? { ...next, events: before!.events } : answer)
  const events = fields(shared)?.events
  if (object) eventsAreOf(events, object)
  return shared
}

/** What the floating chat's layer adds when its events are ones read before. */
export function eventsReadBefore(events: unknown, error: unknown): { events_note?: string } {
  return Array.isArray(events) && error ? { events_note: EVENTS_READ_BEFORE } : {}
}
