import { describe, expect, it } from 'vitest'
import { probe3d } from './probe'

function browser(fast: string | null, any: boolean) {
  return () =>
    ({
      getContext: (_: string, attributes?: WebGLContextAttributes) => {
        const renderer = attributes?.failIfMajorPerformanceCaveat ? fast : any ? 'software' : null
        if (renderer === null) return null
        return { RENDERER: 1, getExtension: () => null, getParameter: () => renderer }
      },
    }) as unknown as HTMLCanvasElement
}

describe('probe3d', () => {
  it('draws at once only with a graphics chip', () => {
    expect(probe3d(browser('ANGLE (Apple, Apple M1 Max)', true))).toBe('ok')
  })

  it('asks first when the browser refuses a fast context but gives a slow one', () => {
    expect(probe3d(browser(null, true))).toBe('slow')
  })

  it('asks first when the context it got is a software renderer', () => {
    expect(probe3d(browser('ANGLE (Google, Vulkan (SwiftShader Device), SwiftShader driver)', true))).toBe('slow')
  })

  it('says none when no context opens', () => {
    expect(probe3d(browser(null, false))).toBe('none')
  })
})
