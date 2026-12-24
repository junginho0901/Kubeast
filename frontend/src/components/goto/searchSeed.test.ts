import { describe, expect, it } from 'vitest'
import { searchSeed } from './searchSeed'

describe('the address Advanced Search starts from', () => {
  it('reads q, types and namespace', () => {
    expect(searchSeed('?q=metadata.name%3D%3D1&types=pods,deployments&namespace=kube-system')).toEqual({ q: 'metadata.name==1', types: ['pods', 'deployments'], namespace: 'kube-system' })
  })
  it('leaves the types alone when the address names none, and drops what is no resource type', () => {
    expect(searchSeed('?q=x')).toEqual({ q: 'x' })
    expect(searchSeed('?types=bindings,Pods;rm,<x>')).toBeNull()
    expect(searchSeed('')).toBeNull()
  })
  it('refuses a namespace that is no name', () => {
    expect(searchSeed('?namespace=A b')).toBeNull()
  })
})
