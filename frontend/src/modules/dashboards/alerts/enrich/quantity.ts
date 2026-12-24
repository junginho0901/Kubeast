// Kubernetes quantities the panel compares: CPU in millicores, memory in bytes. A value it cannot read is null.

const BINARY: Record<string, number> = { Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, Ei: 1024 ** 6 }
const DECIMAL: Record<string, number> = { k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 }

export function cpuMillis(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value * 1000 : null
  if (typeof value !== 'string') return null
  const m = /^(\d+(?:\.\d+)?)(m|n|u)?$/.exec(value.trim())
  if (!m) return null
  const n = Number(m[1])
  if (m[2] === 'm') return n
  if (m[2] === 'n') return n / 1e6
  if (m[2] === 'u') return n / 1e3
  return n * 1000
}

export function memoryBytes(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E|m)?$/.exec(value.trim())
  if (!m) return null
  const n = Number(m[1])
  if (!m[2]) return n
  if (m[2] === 'm') return n / 1000
  return n * (BINARY[m[2]] ?? DECIMAL[m[2]])
}

export function formatCpu(milli: number): string {
  return milli >= 1000 ? `${Math.round(milli / 10) / 100} cores` : `${Math.round(milli)}m`
}

export function formatMemory(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${Math.round((bytes / 1024 ** 3) * 10) / 10}Gi`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)}Mi`
  return `${Math.round(bytes / 1024)}Ki`
}

// part / whole as a whole percent, null when either is unknown or the whole is 0.
export function percentOf(part: number | null, whole: number | null): number | null {
  if (part === null || whole === null || whole <= 0) return null
  return Math.round((part / whole) * 100)
}
