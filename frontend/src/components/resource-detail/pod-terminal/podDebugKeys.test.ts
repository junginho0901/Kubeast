import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The Debug button asks for the key the server asks for: a key the screen wanted and the server did not hides a button
// the server would have answered, and the other way round shows one it refuses.
const SRC = join(process.cwd(), 'src')
const goFile = join(process.cwd(), '..', 'services/k8s-service-go/internal/handler/pod_debug.go')

describe('the Debug button and the server ask one key', () => {
  it('both are resource.pod.debug, the button for the right to patch and to attach alike', () => {
    const server = readFileSync(goFile, 'utf8')
    const serverKey = /requirePermissionForCluster\(r, "([\w.]+)"\)/.exec(server)?.[1]
    expect(serverKey).toBe('resource.pod.debug')
    const screen = readFileSync(join(SRC, 'components/resource-detail/pod-terminal/PodDebugSection.tsx'), 'utf8')
    const asked = [...screen.matchAll(/useCanI\('([\w.]+)'/g)].map((m) => m[1])
    expect(asked.length).toBe(2)
    expect(new Set(asked)).toEqual(new Set([serverKey]))
  })
})
