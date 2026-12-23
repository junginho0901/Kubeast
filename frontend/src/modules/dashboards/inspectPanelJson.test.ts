import { describe, expect, it } from 'vitest'

import { INSPECT_TABS, panelJsonOf } from './inspect'
import type { Panel } from './model'

// The inspector shows the panel's data and queries only: the panel as the dashboard keeps it, never an answer another
// reader's read gave and never a secret that a link or an option holds.

const panel: Panel = {
  title: 'Requests',
  kind: 'timeseries',
  queries: [{ refId: 'A', kind: 'prometheus', expr: 'sum(rate(http_requests_total[5m]))' }] as unknown as Panel['queries'],
  fieldDefaults: { links: [{ title: 'Runbook', url: 'https://wiki.example.com/run?token=abc123SECRET&team=sre' }] } as Panel['fieldDefaults'],
  options: { apiKey: 'sk-live-123', headers: { Authorization: 'Bearer eyJhbGciOi.payload.sig', 'X-Plain': 'ok' }, legend: { showLegend: true } },
  ext: { password: 'hunter2', note: 'Bearer abcdef0123456789', topSeries: 5 },
  libraryPanel: { id: 'lib-1', name: 'Shared', version: 3, uses: 2 },
}

describe('the inspector Panel JSON', () => {
  it('lists the panel and its queries', () => {
    const json = panelJsonOf(panel)
    expect(json).toContain('sum(rate(http_requests_total[5m]))')
    expect(json).toContain('"title": "Requests"')
    expect(json).toContain('team=sre')
  })

  it('never holds a secret of a key, an address or a header value', () => {
    const json = panelJsonOf(panel)
    for (const secret of ['abc123SECRET', 'sk-live-123', 'eyJhbGciOi', 'hunter2', 'abcdef0123456789']) expect(json).not.toContain(secret)
    expect(json).toContain('token=***')
    expect(json).toContain('"X-Plain": "ok"')
  })

  it('holds no answer: a panel that carries rows or frames gives none of them', () => {
    const withAnswer = { ...panel, frames: [{ name: 'other-person-series', values: [1, 2, 3] }], rows: [{ pod: 'other-pod' }] } as unknown as Panel
    const json = panelJsonOf(withAnswer)
    expect(INSPECT_TABS).toContain('panel')
    expect(json).not.toContain('other-person-series')
    expect(json).not.toContain('other-pod')
  })

  it('hides what is under a secret key whatever its shape, and header pairs of a secret header', () => {
    const json = panelJsonOf({
      kind: 'text',
      options: {
        password: { value: 'S-obj' },
        apiKey: ['S-arr'],
        headers: [{ name: 'X-Api-Key', value: 'S-pair' }, { key: 'authorization', value: 'S-key' }, { name: 'Accept', value: 'json-ok' }],
        extra: [['Authorization', 'S-tuple'], ['Accept', 'text-ok']],
        auth: 'S-auth', privateKey: 'S-pk', accessKeyId: 'S-akid', API_TOKEN: 'S-upper', 'client-secret': 'S-hyphen', 'Access Key': 'S-space',
      },
    } as unknown as Panel)
    for (const secret of ['S-obj', 'S-arr', 'S-pair', 'S-key', 'S-tuple', 'S-auth', 'S-pk', 'S-akid', 'S-upper', 'S-hyphen', 'S-space']) expect(json).not.toContain(secret)
    expect(json).toContain('json-ok')
    expect(json).toContain('text-ok')
  })

  it('hides a password, a fragment token, a percent-encoded name and a Bearer in any case in a text', () => {
    const json = panelJsonOf({
      kind: 'text',
      options: {
        a: 'https://admin:S-userinfo@host.example/path',
        b: 'https://x.example/cb#access_token=S-fragment&state=keep-me',
        c: 'https://x.example/?tok%65n=S-encoded&TOKEN=S-upper&page=2',
        d: 'authorization: bearer S-lower',
        e: 'sent as BEARER S-upper-scheme and Basic S-basic',
        f: 'Authorization: Token S-token-scheme',
      },
    } as unknown as Panel)
    for (const secret of ['S-userinfo', 'S-fragment', 'S-encoded', 'S-upper', 'S-lower', 'S-upper-scheme', 'S-basic', 'S-token-scheme']) expect(json).not.toContain(secret)
    for (const kept of ['keep-me', 'page=2', 'host.example/path']) expect(json).toContain(kept)
  })

  it('hides the value after a secret name in a text, as name: value, name=value and "name": "value"', () => {
    const json = panelJsonOf({
      kind: 'text',
      options: {
        a: 'password: S-colon',
        b: 'password=S-equals user=u-keep',
        c: 'AWS_SECRET_ACCESS_KEY=S-aws',
        d: 'curl -H "X-Api-Key: S-curl" https://x.example/',
        e: 'he said {"passphrase": "S-phrase"} twice',
        f: 'pwd=S-pwd jwt: S-jwt',
      },
    } as unknown as Panel)
    for (const secret of ['S-colon', 'S-equals', 'S-aws', 'S-curl', 'S-phrase', 'S-pwd', 'S-jwt']) expect(json).not.toContain(secret)
    expect(json).toContain('u-keep')
  })

  it('reads a text that is JSON as JSON and masks it by the same rules', () => {
    const json = panelJsonOf({
      kind: 'text',
      options: {
        a: '{"password":"S-json-a","name":"keep-a"}',
        b: '{"token": "S-json-b"}',
        c: '[{"name":"Authorization","value":"S-json-c"},{"name":"Accept","value":"keep-c"}]',
        d: '{"nested":{"apiKey":["S-json-d"]}}',
      },
    } as unknown as Panel)
    for (const secret of ['S-json-a', 'S-json-b', 'S-json-c', 'S-json-d']) expect(json).not.toContain(secret)
    for (const kept of ['keep-a', 'keep-c']) expect(json).toContain(kept)
  })

  it('hides the value of a secret header whatever case its field names are written in', () => {
    const json = panelJsonOf({
      kind: 'text',
      options: { headers: [{ Name: 'X-Api-Key', Value: 'S-upper-a' }, { header: 'Cookie', VALUE: 'S-upper-b' }, { Key: 'Accept', Value: 'keep-accept' }] },
    } as unknown as Panel)
    expect(json).not.toContain('S-upper-a')
    expect(json).not.toContain('S-upper-b')
    expect(json).toContain('keep-accept')
  })

  it('keeps this console\'s own colour tokens, and hides a token anywhere else', () => {
    const json = panelJsonOf({
      kind: 'timeseries',
      fieldDefaults: { color: { mode: 'fixed', token: 'state-warn' }, thresholds: { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 90 }] } },
      overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { color: { mode: 'fixed', token: 'series-3' } } }],
      options: { token: 'S-plain', other: { token: 'S-other' }, color: { token: { nested: 'S-nested' } } },
    } as unknown as Panel)
    for (const kept of ['state-warn', 'state-ok', 'state-crit', 'series-3']) expect(json).toContain(kept)
    for (const secret of ['S-plain', 'S-other', 'S-nested']) expect(json).not.toContain(secret)
  })

  it('leaves a name that only starts like auth and a plain key alone', () => {
    const json = panelJsonOf({ kind: 'text', options: { author: 'Ada', key: 'pod', filters: [{ key: 'namespace', value: 'prod' }] } } as unknown as Panel)
    expect(json).toContain('Ada')
    expect(json).toContain('"key": "pod"')
    expect(json).toContain('prod')
  })

  it('keeps a library panel to its id and name', () => {
    const json = panelJsonOf(panel)
    expect(json).toContain('lib-1')
    expect(json).not.toContain('"uses"')
  })
})
