import { afterEach, describe, expect, it, vi } from 'vitest'

import { client } from '@/services/api/client'
import { dashboardsApi } from './api'
import { gnetId, importByNumberBody, runImportByNumber, type ImportFields } from './writes'

// The import by a dashboard's number on grafana.com as the screen runs it: the number as typed, the body that goes out
// (no JSON, the same fields around the number) and what the service's answers become. The service's calls are faked.

const fields: ImportFields = { name: ' by-number ', folder: '', cluster: 'c1', visibility: 'private', message: '' }
const failure = (status: number, detail = 'why', problems?: unknown) => Object.assign(new Error(`status ${status}`), { response: { status, data: { detail, ...(problems ? { problems } : {}) } } })

afterEach(() => vi.restoreAllMocks())

describe('the number a person types', () => {
  it('takes a whole number from 1 to 8 digits and nothing else', () => {
    expect(gnetId('1860')).toBe(1860)
    expect(gnetId(' 12 ')).toBe(12)
    for (const bad of ['', '0', '00', '-1', '1.5', '1e3', '18 60', 'https://grafana.com/grafana/dashboards/1860', 'abc', '123456789', '१२३']) expect(gnetId(bad)).toBeNull()
  })
})

describe('the body of an import by number', () => {
  it('holds the number and the fields set, and no JSON', () => {
    const body = importByNumberBody(1860, fields)
    expect(body).toEqual({ gnet_id: 1860, visibility: 'private', name: 'by-number', cluster: 'c1' })
    expect('grafana' in body).toBe(false)
  })
})

describe('the status of the import by number', () => {
  it('is the host the service reads, or null when the service has the import off (404)', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValueOnce({ data: { host: 'grafana.com', max_bytes: 1048576 } })
    expect(await dashboardsApi.grafanaComStatus()).toEqual({ host: 'grafana.com', max_bytes: 1048576 })
    expect(get).toHaveBeenCalledWith('/dashboards/import/grafana-com')
    get.mockRejectedValueOnce(failure(404))
    expect(await dashboardsApi.grafanaComStatus()).toBeNull()
    get.mockRejectedValueOnce(failure(500))
    await expect(dashboardsApi.grafanaComStatus()).rejects.toBeTruthy()
  })
})

describe('the import by number', () => {
  it('posts once to the route and answers imported', async () => {
    const answer = { dashboard: { metadata: { id: 'd1' } }, report: { panels: 1 } }
    const post = vi.spyOn(client, 'post').mockResolvedValue({ data: answer })
    expect(await runImportByNumber(dashboardsApi, importByNumberBody(1860, fields))).toEqual({ kind: 'imported', answer })
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/dashboards/import/grafana-com', { gnet_id: 1860, visibility: 'private', name: 'by-number', cluster: 'c1' })
  })

  it('words each refusal as the file import does', async () => {
    const post = vi.spyOn(client, 'post')
    const run = () => runImportByNumber(dashboardsApi, importByNumberBody(1, fields))
    post.mockRejectedValueOnce(failure(400, 'bad', [{ path: 'gnet_id', message: 'x' }]))
    expect(await run()).toEqual({ kind: 'invalid', problems: [{ path: 'gnet_id', message: 'x' }] })
    post.mockRejectedValueOnce(failure(403, 'no'))
    expect(await run()).toMatchObject({ kind: 'refused' })
    post.mockRejectedValueOnce(failure(409, 'taken'))
    expect(await run()).toMatchObject({ kind: 'nameTaken' })
    post.mockRejectedValueOnce(failure(413, 'big'))
    expect(await run()).toMatchObject({ kind: 'tooLarge' })
    post.mockRejectedValueOnce(failure(404, 'grafana.com has no dashboard 1'))
    expect(await run()).toMatchObject({ kind: 'failed', reason: expect.stringContaining('no dashboard') })
    post.mockRejectedValueOnce(failure(502, 'could not be reached'))
    expect(await run()).toMatchObject({ kind: 'failed' })
  })
})
