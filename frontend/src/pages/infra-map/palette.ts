// The map's colours, read from the page's CSS variables so that every colour mode is followed.
export type Rgb = [number, number, number]

export interface MapPalette {
  dark: boolean
  bg: Rgb
  plate: Rgb
  node: Rgb
  line: Rgb
  error: Rgb
  warn: Rgb
  series: Record<number, Rgb>
}

export const PALETTE_VARIABLES = {
  bg: '--color-bg-layer-default',
  plate: '--color-bg-neutral-weak',
  node: '--color-bg-neutral-solid-muted',
  line: '--color-fg-neutral-subtle',
  error: '--color-bg-critical-solid',
  warn: '--color-bg-warning-solid',
} as const

const SERIES = [1, 2, 3, 6, 8, 9, 10]

export function mix(a: Rgb, b: Rgb, share: number): Rgb {
  return [0, 1, 2].map((i) => Math.round(a[i] * (1 - share) + b[i] * share)) as Rgb
}


/** `parse` turns a CSS colour into numbers, or null when it is not one. */
export function readPalette(variable: (name: string) => string, parse: (value: string) => Rgb | null, dark: boolean): MapPalette {
  const read = (name: string): Rgb => {
    const colour = parse(variable(name).trim())
    if (!colour) throw new Error(`Infra Map: no colour in ${name}`)
    return colour
  }
  const named = Object.fromEntries(Object.entries(PALETTE_VARIABLES).map(([key, name]) => [key, read(name)])) as Record<keyof typeof PALETTE_VARIABLES, Rgb>
  return { dark, ...named, series: Object.fromEntries(SERIES.map((n) => [n, read(`--color-series-${n}`)])) }
}

/** A canvas paints any CSS colour the browser knows, oklch() and color-mix() too, and gives its numbers back. */
export function canvasColourParser(): (value: string) => Rgb | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  return (value) => {
    if (!ctx || !value || !CSS.supports('color', value)) return null
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = value
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return [r, g, b]
  }
}

export function pagePalette(dark: boolean): MapPalette {
  const style = getComputedStyle(document.documentElement)
  return readPalette((name) => style.getPropertyValue(name), canvasColourParser(), dark)
}
