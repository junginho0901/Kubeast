// Whether this browser draws 3D with a graphics chip. No three: it runs before the map's code is needed.
export type Probe = 'ok' | 'slow' | 'none'

// Some browsers give a software renderer even when asked to fail on a major performance caveat.
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i

type Gl = WebGL2RenderingContext | null

function release(gl: WebGL2RenderingContext) {
  gl.getExtension('WEBGL_lose_context')?.loseContext()
}

export function probe3d(newCanvas: () => HTMLCanvasElement = () => document.createElement('canvas')): Probe {
  const open = (attributes?: WebGLContextAttributes) => newCanvas().getContext('webgl2', attributes) as Gl
  const fast = open({ failIfMajorPerformanceCaveat: true })
  if (fast) {
    const info = fast.getExtension('WEBGL_debug_renderer_info')
    const renderer = String(fast.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : fast.RENDERER))
    release(fast)
    return SOFTWARE.test(renderer) ? 'slow' : 'ok'
  }
  const any = open()
  if (!any) return 'none'
  release(any)
  return 'slow'
}
