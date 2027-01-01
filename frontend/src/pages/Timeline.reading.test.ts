import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { client } from '@/services/api/client'
import { TIMELINE_READ_LIMIT_MS, topologyApi } from '@/services/api/topology'
import { retryUnlessTimedOut } from '@/services/queryDefaults'
import Timeline from './Timeline'

// A list the server is still reading is asked for again until it is whole.

// how far the read has come, as the page's state holds it, for the render below
const shown = vi.hoisted(() => ({ reading: null as object | null, set: [] as unknown[] }))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  const useState = (initial: unknown) => {
    const [value, set] = react.useState(initial === null && shown.reading ? shown.reading : initial)
    return initial === null ? [value, (next: unknown) => { shown.set.push(next); set(next) }] : [value, set]
  }
  return { ...react, useState }
})
vi.mock('@/components/ui/LoadingSection', () => ({ LoadingSection: ({ label }: { label?: string }) => label ?? 'Loading…' }))
vi.mock('@/services/api/client', async (original) => ({ ...(await original<object>()), client: { get: vi.fn() } }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
const get = vi.mocked(client.get)
beforeEach(() => {
  vi.useFakeTimers()
  shown.reading = null
  get.mockReset()
})
afterEach(() => { vi.useRealTimers() })

const reading = { data: { reading: { events_read: 500, events_of: 900 } } }
const whole = { data: { events: [], rollout_history: [], summary: { total_events: 900 } } }
const watch = () => ({ signal: new AbortController().signal, onReading: vi.fn() })
const read = (w: ReturnType<typeof watch>) => topologyApi.getClusterTimeline(24, 500, undefined, undefined, true, w)

describe('a timeline still being read', () => {
  it('is asked again, a second apart, until the whole list comes', async () => {
    get.mockResolvedValueOnce(reading).mockResolvedValueOnce(reading).mockResolvedValueOnce(whole)
    const w = watch()
    const result = read(w)
    await vi.advanceTimersByTimeAsync(0)
    expect(get).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(get).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1001)
    expect(await result).toBe(whole.data)
    expect(get).toHaveBeenCalledTimes(3)
    expect(w.onReading.mock.calls).toEqual([[reading.data], [reading.data]])
    expect(get.mock.calls[0]?.[1]).toMatchObject({ params: { late_ok: true, progress_ok: true }, signal: w.signal })
  })

  it('is asked again at once when the server took its time to answer', async () => {
    get.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(reading), 5000))).mockResolvedValueOnce(whole)
    const result = read(watch())
    await vi.advanceTimersByTimeAsync(5001)
    expect(await result).toBe(whole.data)
  })

  it('takes a list from a server that knows no progress_ok as it comes', async () => {
    get.mockResolvedValue(whole)
    const w = watch()
    expect(await read(w)).toBe(whole.data)
    expect(get).toHaveBeenCalledTimes(1)
    expect(w.onReading).not.toHaveBeenCalled()
  })

  it('is one request without progress_ok for a caller that waits for none', async () => {
    get.mockResolvedValue(whole)
    await topologyApi.getNamespaceTimeline('shop')
    expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty('progress_ok')
  })

  it('is no longer asked for once left', async () => {
    get.mockResolvedValue(reading)
    const leave = new AbortController()
    const result = read({ signal: leave.signal, onReading: vi.fn() }).catch((error) => error)
    await vi.advanceTimersByTimeAsync(0)
    leave.abort()
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await result).name).toBe('AbortError')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('is given up after 5 minutes as a read out of time, not tried again', async () => {
    get.mockResolvedValue(reading)
    const result = read(watch()).catch((error) => error)
    await vi.advanceTimersByTimeAsync(TIMELINE_READ_LIMIT_MS)
    const error = await result
    expect(error).toMatchObject({ code: AxiosError.ECONNABORTED, message: 'timeout of 300000ms exceeded' })
    expect(retryUnlessTimedOut(1)(0, error)).toBe(false)
    const asked = get.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(get).toHaveBeenCalledTimes(asked)
  })
})

function open(data?: object, lng = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [])
  if (data) qc.setQueryData(['timeline', '*', 24, 'all'], data)
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n: i18n.cloneInstance({ lng }) }, createElement(QueryClientProvider, { client: qc }, createElement(Timeline))))
  return { qc, html }
}

describe('Change History while the server reads', () => {
  it.each([['en', 'Reading the events: 500 of 900.'], ['ko', '이벤트를 읽는 중입니다. 900개 가운데 500개를 읽었습니다.']])('says how far it is (%s)', (lng, words) => {
    shown.reading = reading.data
    expect(open(undefined, lng).html).toContain(words)
  })

  it('says only that it loads when the server says no numbers', () => {
    shown.reading = { reading: {} }
    const { html } = open()
    expect(html).toContain('Loading…')
    expect(html).not.toContain('Reading the events')
  })

  it('never says fewer are read than before in one read, and counts anew in the next', async () => {
    const answer = (events_read: number) => ({ data: { reading: { events_read, events_of: 900 } } })
    const held = { events: [], rollout_history: [], summary: { total_events: 7, normal_count: 7, warning_count: 0, time_range: { start: '', end: '' } } }
    for (const hours of [24, 1]) {
      const { qc } = open(held)
      const query = qc.getQueryCache().find({ queryKey: ['timeline', '*', 24, 'all'], exact: true })!
      const observer = new QueryObserver(qc, query.options as ConstructorParameters<typeof QueryObserver>[1])
      const stop = observer.subscribe(() => {})
      shown.set.length = 0
      const counts = hours === 24 ? [500, 300, 700] : [100]
      get.mockReset()
      for (const n of counts) get.mockResolvedValueOnce(answer(n))
      get.mockResolvedValueOnce(whole)
      const again = observer.refetch()
      await vi.advanceTimersByTimeAsync(5000)
      await again
      stop()
      const said = shown.set.flatMap((s) => (s as { reading?: { events_read?: number } } | null)?.reading?.events_read ?? [])
      expect(said).toEqual(hours === 24 ? [500, 500, 700] : [100])
    }
  })

  it('keeps the list it had while a newer one is read', async () => {
    const held = { events: [], rollout_history: [], summary: { total_events: 7, normal_count: 7, warning_count: 0, time_range: { start: '', end: '' } } }
    const { qc } = open(held)
    get.mockResolvedValueOnce(reading).mockResolvedValueOnce(whole)
    const query = qc.getQueryCache().find({ queryKey: ['timeline', '*', 24, 'all'], exact: true })!
    const observer = new QueryObserver(qc, query.options as ConstructorParameters<typeof QueryObserver>[1])
    const stop = observer.subscribe(() => {})
    const again = observer.refetch()
    await vi.advanceTimersByTimeAsync(0)
    expect(observer.getCurrentResult()).toMatchObject({ isFetching: true, data: held })
    await vi.advanceTimersByTimeAsync(1000)
    await again
    expect(observer.getCurrentResult().data).toEqual(whole.data)
    stop()
  })
})
