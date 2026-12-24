import { hashKey, QueryCache, QueryClient, type Query, type QueryKey } from '@tanstack/react-query'

import { isForbiddenError } from '@/services/api'
import { mutationDefaults, queryDefaults } from '@/services/queryDefaults'

// A read refused (403) after an answer was held takes that answer down, in the one place every read goes through: the
// query goes to the state of a first read that was refused (status error, no data, never answered), which each screen
// already tells (its notice, its cards, what the floating chat is told). The answer cannot come back through a later
// failure (a 502 after the 403), a placeholder of the same read, or a frame of its watch (setQueryData with an updater
// of an unread list writes nothing). A list read in pages is refused as a whole: the rows of its other pages go too
// (the pages keepSameRead named), so the placeholder of the page read again and the cache of the page the screen moves
// to hold none of them: the rows of a read that was refused are not on screen at any moment, a re-read included.
//
// What the cache does not hold goes by `dropsHeldOnRefusal`: the panels keep their last answer outside it.
// A read whose query says `meta: { keepsOnRefusal: true }` (the sign-in probe, /auth/me) keeps what it holds: a 403 of
// the front door is no word about the person's access. The meta is set for the key by the app's client
// (`appQueryClient`), not by each observer, so every observer of the key gets the same rule.

/** The `meta` a query carries to keep its answer when it is refused. */
export const KEEPS_ON_REFUSAL = { keepsOnRefusal: true } as const

const keepsOnRefusal = (query: Pick<Query<unknown, unknown>, 'meta'>): boolean => query.meta?.keepsOnRefusal === true

/**
 * What a reader that holds its own last answer (outside the query cache) keeps when its latest read failed with
 * `error`: nothing for a refusal, what it held for any other failure.
 */
export function dropsHeldOnRefusal<T>(error: unknown, held: T | null): T | null {
  return isForbiddenError(error) ? null : held
}

// The pages keepSameRead named: query hash -> the read it is a page of.
const readOfQuery = new Map<string, string>()
const MOST_READS = 2000

/** keepSameRead says which read a key is a page of (`read`: the key without its page parts). */
export function noteRead(key: QueryKey, read: string): void {
  const hash = hashKey(key)
  if (readOfQuery.get(hash) === read) return
  if (readOfQuery.size >= MOST_READS) readOfQuery.delete(readOfQuery.keys().next().value as string)
  readOfQuery.set(hash, read)
}

/** The QueryCache's onError: a refusal of a query that holds data takes the data down, and its other pages with it. */
export function takeDownRefused(error: unknown, query: Pick<Query<unknown, unknown>, 'state' | 'setState' | 'queryHash' | 'meta'>, cache?: QueryCache): void {
  if (!isForbiddenError(error) || keepsOnRefusal(query)) return
  const read = readOfQuery.get(query.queryHash)
  if (read !== undefined && cache) {
    for (const other of cache.findAll()) {
      if (other.queryHash !== query.queryHash && other.state.data !== undefined && readOfQuery.get(other.queryHash) === read) {
        // the other page stands as the read that was refused (an error with no answer), not as a success with nothing
        // to show, which a screen of that page would draw as "none"
        other.setState({ data: undefined, dataUpdatedAt: 0, status: 'error', error: error as Error, errorUpdatedAt: query.state.errorUpdatedAt })
      }
    }
  }
  if (query.state.data === undefined) return
  query.setState({ data: undefined, dataUpdatedAt: 0 })
}

/** The app's query cache. */
export const refusedDownCache = (): QueryCache => {
  const cache: QueryCache = new QueryCache({ onError: (error, query) => takeDownRefused(error, query, cache) })
  return cache
}

/** The app's query client (main.tsx), as the tests of the rules above build it. */
export function appQueryClient(): QueryClient {
  const client = new QueryClient({
    queryCache: refusedDownCache(),
    defaultOptions: { queries: queryDefaults, mutations: mutationDefaults },
  })
  client.setQueryDefaults(['me'], { meta: KEEPS_ON_REFUSAL })
  return client
}
