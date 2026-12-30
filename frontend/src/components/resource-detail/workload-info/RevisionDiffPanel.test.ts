import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import RevisionDiffPanel from './RevisionDiffPanel'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { timelineDiff: { enabled: true } } }) }))
vi.mock('@/services/api', () => ({ api: {} }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const key = ['workload-revision-diff', 'deployments', 'app', 'web', 0, 0]
const failed = (status: number, detail?: string) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  const error = Object.assign(new Error(`status ${status}`), { response: { status, data: { detail } } })
  qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: 'error', error, fetchStatus: 'idle', data: undefined, errorUpdateCount: 1, errorUpdatedAt: Date.now() })
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(RevisionDiffPanel, { namespace: 'app', name: 'web', kind: 'deployments' }))))
}

describe('RevisionDiffPanel when the read fails', () => {
  it('says the revision before is not kept on a 404, not that the compare failed', () => {
    const out = failed(404)
    expect(out).toContain('data-testid="revision-diff-none-kept"')
    expect(out).not.toContain('revision-diff-error')
  })
  it('gives the failed-compare alert when the cluster is gone, not that no revision is kept', () => {
    const out = failed(404, 'cluster not found')
    expect(out).toContain('data-testid="revision-diff-error"')
    expect(out).not.toContain('revision-diff-none-kept')
  })
  for (const status of [403, 500]) {
    it(`gives the failed-compare alert on a ${status}`, () => {
      const out = failed(status)
      expect(out).toContain('data-testid="revision-diff-error"')
      expect(out).toContain('role="alert"')
      expect(out).not.toContain('revision-diff-none-kept')
    })
  }
})

describe('RevisionDiffPanel reason of a failed compare', () => {
  it('names what the server answered, so a refusal and an error do not read the same', () => {
    expect(failed(403, 'forbidden: replicasets is refused')).toContain('forbidden: replicasets is refused')
    expect(failed(500, 'the revisions could not be read')).toContain('the revisions could not be read')
  })
})

describe('revisionDiff.masked', () => {
  it('is in both languages and names the command arguments', () => {
    expect(en.revisionDiff.masked).toContain('Command arguments')
    expect(ko.revisionDiff.masked).toContain('명령 인자')
  })
})

describe('a refused read of the network path', () => {
  it('is told apart from a failed one, which is what the page shows as path-refused', () => {
    expect(classifyReadFailure(Object.assign(new Error('x'), { response: { status: 403 } })).refused).toBe(true)
    expect(classifyReadFailure(Object.assign(new Error('x'), { response: { status: 500 } })).refused).toBeUndefined()
  })
})
