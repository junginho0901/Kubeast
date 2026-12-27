import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import i18n from '@/i18n'
import { failureText } from '@/utils/failureText'
import { handleUnauthorized } from '../auth'
import { client } from './client'

vi.mock('../auth', () => ({ CSRF_HEADER: {}, handleUnauthorized: vi.fn() }))

// A cluster that refuses the credentials Kubeast holds for it is a 502 with a code, not the person's sign-out; the
// console says it in the person's language. Only the server's 401 ends the sign-in.
const answered = async (status: number, data: unknown): Promise<unknown> => {
  client.defaults.adapter = (config: InternalAxiosRequestConfig) =>
    Promise.reject(new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, null, { status, statusText: '', data, headers: {}, config }))
  return client.get('/cluster/overview').then(() => { throw new Error('answered') }, (error: unknown) => error)
}

const refused = () => ({ detail: 'as the server says it', code: 'cluster_credentials_refused', cluster: 'east' })

describe('a cluster that refuses its credentials', () => {
  beforeEach(() => { vi.mocked(handleUnauthorized).mockClear() })

  it.each([
    ['en', "Cluster east refused Kubeast's credentials. An administrator has to replace its kubeconfig or token (Admin → Clusters). You can select another cluster."],
    ['ko', 'east 클러스터가 Kubeast의 자격 증명을 거절했습니다. 관리자가 Admin → Clusters에서 kubeconfig나 토큰을 바꿔야 합니다. 다른 클러스터는 고를 수 있습니다.'],
  ])('is said in %s and signs nobody out', async (language, words) => {
    await i18n.changeLanguage(language)
    const error = await answered(502, refused())
    expect(failureText(error)).toBe(words)
    expect(handleUnauthorized).not.toHaveBeenCalled()
  })

  it("leaves the console's own 401 ending the sign-in", async () => {
    await answered(401, { detail: 'Invalid token' })
    expect(handleUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('leaves other failures with the server\'s words', async () => {
    expect(failureText(await answered(502, { detail: 'metrics store error' }))).toBe('metrics store error')
  })
})
