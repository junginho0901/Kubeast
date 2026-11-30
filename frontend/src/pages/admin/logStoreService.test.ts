import { describe, expect, it } from 'vitest'

import { logStoreServiceProblem } from './logStoreService'

describe('logStoreServiceProblem', () => {
  it('takes the forms the server takes', () => {
    for (const ok of ['loki/loki:3100', 'loki/https:loki-gateway:443', 'o11y/https:loki-gateway:8443/tenant1', ' loki/loki-read:3100 ', '']) {
      expect(logStoreServiceProblem(ok, '', 'none'), ok).toBeNull()
    }
  })

  it('refuses what the server refuses', () => {
    for (const bad of ['loki:3100', 'loki/loki', 'loki/http:loki:3100', 'loki/HTTPS:loki:443', 'Loki/loki:3100', 'loki/loki:3100/', 'https://loki/loki:3100']) {
      expect(logStoreServiceProblem(bad, '', 'none'), bad).toBe('invalid')
    }
  })

  it('asks for a URL or a Service, and no credentials with a Service', () => {
    expect(logStoreServiceProblem('loki/loki:3100', 'https://loki.example.com', 'none')).toBe('withUrl')
    expect(logStoreServiceProblem('loki/loki:3100', '', 'bearer')).toBe('withAuth')
    expect(logStoreServiceProblem('loki/loki:3100', '', 'basic')).toBe('withAuth')
    // a stored header kept or removed is not sent with the Service
    expect(logStoreServiceProblem('loki/loki:3100', '', 'keep')).toBeNull()
    expect(logStoreServiceProblem('', 'https://loki.example.com', 'bearer')).toBeNull()
  })
})
