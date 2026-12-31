// A 202 {"reading": true} is not an answer: the server is still reading the applications, so it is asked again.
export const ASK_AGAIN_MS = 2_000
// the server's read of a table gives up after 3 minutes 30 seconds and says so; a 202 that goes on past that ends here
export const READING_LIMIT_MS = 220_000
export const STILL_READING = 'app_filter_slow'

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const done = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', done)
    resolve()
  }
  const timer = setTimeout(done, ms)
  signal?.addEventListener('abort', done)
})

/** `ask` until it answers or fails; `again` tells a repeat, which never carries refresh=1. */
export async function untilRead<T>(ask: (again: boolean) => Promise<T>, reading: (got: T) => boolean, signal?: AbortSignal): Promise<T> {
  const started = Date.now()
  for (let again = false; ; again = true) {
    const got = await ask(again)
    if (!reading(got)) return got
    if (Date.now() - started >= READING_LIMIT_MS) {
      throw Object.assign(new Error('The applications are still being read.'), { response: { data: { code: STILL_READING } } })
    }
    await pause(ASK_AGAIN_MS, signal)
    if (signal?.aborted) throw new DOMException('left while reading', 'AbortError')
  }
}
