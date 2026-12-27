// The one-button AI helps over a small note (S2 2-4 2-7 2-11, S4 4-10, S5 5-8, S8 8-5 8-9, S9 9-5 9-6 9-13 9-25, S10 10-1): a
// button the person presses sends one request with the note the screen worked out by code (names, counts, numbers, a log
// line already on the screen) and gets a piece of text back. It takes no action and changes no draft; nothing is asked on
// its own. The request is the same `/ai/screen-assist` the editor's help uses, with a task of its own.

import type { AssistAnswer, NoteTask } from './assist'
import { shownZone } from '../zoneTime'
import { factsOf } from './facts'
import { postAssist } from './postAssist'
import { estimateInputTokens } from './tokens'

export const NOTE_MAX_JSON = 5_500
// a text of one note field, cut so one long log line or query cannot take the whole note
export const NOTE_TEXT_CHARS = 1_200

export type Note = Record<string, unknown>

/** A text kept to what a note may hold of one field. */
export const noteText = (s: string, max = NOTE_TEXT_CHARS): string => (s.length > max ? s.slice(0, max) : s)

// the note's size the server takes (screen_assist.MAX_NOTE_JSON, 6 KiB of json.dumps); NOTE_MAX_JSON leaves room for the two counts' difference
export const SERVER_NOTE_MAX = 6 * 1024
// a text is not cut below this
const TEXT_FLOOR = 200

/**
 * The note cut until its JSON fits `max`: the arrays from the end of the longest first, then, when none is left, the longest
 * text by a third each time; each cut leaves `<key>_cut: true`, so the model is told what it was not given.
 */
export function fitNote(note: Note, max: number = NOTE_MAX_JSON): Note {
  const out: Note = { ...note }
  const lists = () => Object.entries(out).filter((e): e is [string, unknown[]] => Array.isArray(e[1]) && e[1].length > 0)
  const texts = () => Object.entries(out).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length > TEXT_FLOOR)
  while (JSON.stringify(out).length > max) {
    const longest = lists().reduce<[string, unknown[]] | null>((a, b) => (!a || b[1].length > a[1].length ? b : a), null)
    if (longest) {
      out[longest[0]] = longest[1].slice(0, -1)
      out[`${longest[0]}_cut`] = true
      continue
    }
    const text = texts().reduce<[string, string] | null>((a, b) => (!a || b[1].length > a[1].length ? b : a), null)
    if (!text) break
    out[text[0]] = text[1].slice(0, Math.max(TEXT_FLOOR, Math.floor((text[1].length * 2) / 3)))
    out[`${text[0]}_cut`] = true
  }
  return out
}

export interface NoteRequestInput {
  task: NoteTask
  note: Note
  dashboardId: string
  lang: string
  time?: { from: string; to: string }
  // the zone the screen draws times in; the browser's own without it
  timeZone?: string
  // the panel's kind, title, unit and queries, for the tasks that are about a panel
  panel?: { kind: string; title: string; unit: string; queries: { refId: string; store?: string; expr?: string }[] }
}

/** The one request of a press, on the cluster the screen works on: the answer as the server gives it (a text in `say`, never an action). */
export async function postNote(body: ReturnType<typeof noteBody>, cluster: string): Promise<AssistAnswer> {
  return postAssist(body, { cluster })
}

export interface NoteOutcome {
  text: string
  // the text ended at the model's length limit
  cut?: true
  // what went wrong, as a code the button words: the model's answer was no JSON object, the screen refused the text (`reason` says why), or the request failed
  failure?: { code: 'unreadable' | 'invalid' | 'too_large' | 'failed'; reason?: string }
  model?: string
  usage?: AssistAnswer['usage']
  estimate: number | null
}

const detailOf = (err: unknown): string => {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail ? detail : e?.message || 'failed'
}

/**
 * One press of an AI button: null while an earlier press of the same button is still waiting (`lock`, one request at a time),
 * else the one request and what came of it. `validate` reads the model's text before the screen shows it: a reason refuses it.
 */
export async function pressNote(lock: { current: boolean }, i: { input: NoteRequestInput; cluster: string; validate?: (text: string) => string | null }): Promise<NoteOutcome | null> {
  if (lock.current) return null
  lock.current = true
  try {
    const body = noteBody(i.input)
    const estimate = estimateInputTokens(body)
    if (JSON.stringify(body.note).length > SERVER_NOTE_MAX) return { text: '', failure: { code: 'too_large' }, estimate }
    const data = await postNote(body, i.cluster)
    const cut = (data as { cut?: boolean }).cut === true
    if (data.invalid || (!data.say && !cut)) return { text: '', failure: { code: 'unreadable' }, model: data.model, usage: data.usage, estimate }
    const refused = i.validate?.(data.say) ?? null
    if (refused) return { text: '', failure: { code: 'invalid', reason: refused }, model: data.model, usage: data.usage, estimate }
    return { text: data.say, ...(cut ? { cut } : {}), model: data.model, usage: data.usage, estimate }
  } catch (err) {
    return { text: '', failure: { code: 'failed', reason: detailOf(err) }, estimate: null }
  } finally {
    lock.current = false
  }
}

/** The request body of one press: the task, the note and, when asked about a panel, its names and queries; never a value a store holds. */
export function noteBody(i: NoteRequestInput) {
  return {
    task: i.task,
    note: fitNote(i.note),
    actions: [] as string[],
    text: '',
    dashboard_id: i.dashboardId,
    lang: i.lang,
    facts: factsOf({ timeZone: i.timeZone ?? shownZone() }),
    ...(i.time ? { time: i.time } : {}),
    ...(i.panel ? {
      panel: {
        kind: i.panel.kind, title: i.panel.title.slice(0, 200), unit: i.panel.unit,
        queries: i.panel.queries.slice(0, 12).map((q) => ({ ref_id: q.refId, store: q.store || 'prometheus', expr: (q.expr ?? '').slice(0, 4000), hidden: false })),
      },
    } : {}),
  }
}
