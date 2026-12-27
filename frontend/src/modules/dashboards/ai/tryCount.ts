// How many proposals a question's query has had, counted by the screen: per cluster, store and words. Only a query that
// went into the box counts, and a person editing the box starts every count again. Nothing here asks anything.

import { MAX_QUERY_TRIES } from './assist'

export type Tries = ReadonlyMap<string, number>

export const NO_TRIES: Tries = new Map()

/** The words with the space around and inside them made plain, so the same question has one count. */
export const tryKey = (cluster: string, store: string, words: string): string => JSON.stringify([cluster, store, words.trim().replace(/\s+/g, ' ')])

export const triesOf = (tries: Tries, key: string): number => tries.get(key) ?? 0

/** Whether a press may ask for a query. */
export const mayTry = (tries: Tries, key: string): boolean => triesOf(tries, key) < MAX_QUERY_TRIES

/** A query of the answer went into the box: not for an answer that was refused or held back. */
export const applied = (tries: Tries, key: string): Tries => new Map(tries).set(key, triesOf(tries, key) + 1)
