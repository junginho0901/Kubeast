// Where the camera stands to hold the whole map. Angles: azimuth round the vertical, polar from straight above.
import type { Vec3 } from './layout'

export type ViewName = '3d' | 'front' | 'top'

export const VIEWS: Record<ViewName, [azimuth: number, polar: number]> = {
  '3d': [-0.42, 1.13],
  front: [0, 1.44],
  top: [0, 0.12],
}

export const FOV = 20

/** The unit vector from the target towards the camera. */
export function towardCamera(azimuth: number, polar: number): Vec3 {
  return [Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), Math.sin(polar) * Math.cos(azimuth)]
}

/** pixels of the canvas the map keeps clear of */
export interface Margin {
  left: number
  right: number
  top: number
  bottom: number
}

/** The closest place from which every point is inside the margins of the canvas, and the point to look at from there. */
export function fitView(points: Vec3[], azimuth: number, polar: number, width: number, height: number, margin: Margin): { target: Vec3; distance: number } {
  const back = towardCamera(azimuth, polar)
  const right: Vec3 = [Math.cos(azimuth), 0, -Math.sin(azimuth)]
  const up: Vec3 = [
    back[1] * right[2] - back[2] * right[1],
    back[2] * right[0] - back[0] * right[2],
    back[0] * right[1] - back[1] * right[0],
  ]
  const tanV = Math.tan((FOV * Math.PI) / 360)
  const tanH = tanV * (width / height)
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  // the margins as the ends of the view, -1 to 1
  const spanX = [1 - (2 * margin.left) / width, 1 - (2 * margin.right) / width].map((s) => s * tanH)
  const spanY = [1 - (2 * margin.bottom) / height, 1 - (2 * margin.top) / height].map((s) => s * tanV)

  // along one screen axis a point at (a, depth z towards the camera) is inside when
  // t - low (d - z) <= a <= t + high (d - z), t the target's place on the axis
  const axis = (along: Vec3, [low, high]: number[]) => {
    let most = -Infinity
    let least = -Infinity
    for (const p of points) {
      const a = dot(p, along)
      const z = dot(p, back)
      most = Math.max(most, a + high * z)
      least = Math.max(least, low * z - a)
    }
    return { most, least, distance: (most + least) / (low + high), at: (d: number) => (most - high * d - (least - low * d)) / 2 }
  }
  const x = axis(right, spanX)
  const y = axis(up, spanY)
  const distance = Math.max(x.distance, y.distance, 1)
  const [tx, ty] = [x.at(distance), y.at(distance)]
  // the middle height of the points keeps turning about the map
  const depth = points.reduce((s, p) => s + dot(p, back), 0) / (points.length || 1)
  // moving the target along the view moves the camera with it: take that back out of the distance
  return { target: [0, 1, 2].map((k) => right[k] * tx + up[k] * ty + back[k] * depth) as Vec3, distance: distance - depth }
}
