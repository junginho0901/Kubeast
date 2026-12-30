// The map's colours, read from the page's CSS variables so that every colour mode is followed.
export type Rgb = [number, number, number]

export interface MapPalette {
  dark: boolean
  bg: Rgb
  subtle: Rgb
  strong: Rgb
  error: Rgb
  warn: Rgb
}

export const PALETTE_VARIABLES = {
  bg: '--color-bg-layer-default',
  subtle: '--color-fg-neutral-subtle',
  strong: '--color-fg-neutral',
  error: '--color-bg-critical-solid',
  warn: '--color-mark-warning',
} as const

export function mix(a: Rgb, b: Rgb, share: number): Rgb {
  return [0, 1, 2].map((i) => Math.round(a[i] * (1 - share) + b[i] * share)) as Rgb
}

/** How much of the subtle text colour each grey of the map holds over the ground, light and dark. */
export const GREYS = {
  ok: [0.48, 0.42],
  node: [0.78, 0.6],
  plate: [0.12, 0.14],
  unknown: [0.18, 0.18],
} as const

/** The greys of what is not a problem, so that only an error, a warning and the selection stand out. */
export function tones(palette: MapPalette): Record<keyof typeof GREYS, Rgb> {
  const at = palette.dark ? 1 : 0
  return Object.fromEntries(Object.entries(GREYS).map(([name, share]) => [name, mix(palette.bg, palette.subtle, share[at])])) as Record<keyof typeof GREYS, Rgb>
}

/** The same grey as CSS, for the key under the map. */
export const greyCss = (name: keyof typeof GREYS, dark: boolean) =>
  `color-mix(in srgb, var(${PALETTE_VARIABLES.subtle}) ${Math.round(GREYS[name][dark ? 1 : 0] * 100)}%, var(${PALETTE_VARIABLES.bg}))`

/** `parse` turns a CSS colour into numbers, or null when it is not one. */
export function readPalette(variable: (name: string) => string, parse: (value: string) => Rgb | null, dark: boolean): MapPalette {
  const read = (name: string): Rgb => {
    const colour = parse(variable(name).trim())
    if (!colour) throw new Error(`Infra Map: no colour in ${name}`)
    return colour
  }
  const named = Object.fromEntries(Object.entries(PALETTE_VARIABLES).map(([key, name]) => [key, read(name)])) as Record<keyof typeof PALETTE_VARIABLES, Rgb>
  return { dark, ...named }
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
