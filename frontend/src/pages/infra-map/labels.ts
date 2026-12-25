// Which names are written over the canvas: by priority, none on top of another.
export interface Label {
  key: string
  text: string
  /** the point the label stands over, in canvas pixels */
  x: number
  y: number
  /** smaller is written first */
  priority: number
  tone: 'plain' | 'layer' | 'warn' | 'error'
}

export const MAX_LABELS = 70
const HEIGHT = 20
const width = (text: string) => Math.min(text.length * 7 + 12, 220)

export function placeLabels(labels: Label[], canvas: { width: number; height: number }): Label[] {
  const placed: Array<{ l: number; r: number; t: number; b: number }> = []
  const out: Label[] = []
  for (const label of [...labels].sort((a, b) => a.priority - b.priority)) {
    if (out.length >= MAX_LABELS) break
    const half = width(label.text) / 2
    const box = { l: label.x - half, r: label.x + half, t: label.y - HEIGHT, b: label.y }
    if (box.l < 0 || box.r > canvas.width || box.t < 0 || box.b > canvas.height) continue
    if (placed.some((p) => box.l < p.r && box.r > p.l && box.t < p.b && box.b > p.t)) continue
    placed.push(box)
    out.push(label)
  }
  return out
}
