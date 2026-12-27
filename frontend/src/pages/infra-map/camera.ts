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

/** The distance at which a box of these half sizes around the target is inside the view. */
export function fitDistance(half: Vec3, azimuth: number, polar: number, aspect: number): number {
  const back = towardCamera(azimuth, polar)
  const right: Vec3 = [Math.cos(azimuth), 0, -Math.sin(azimuth)]
  const up: Vec3 = [
    back[1] * right[2] - back[2] * right[1],
    back[2] * right[0] - back[0] * right[2],
    back[0] * right[1] - back[1] * right[0],
  ]
  const tanV = Math.tan((FOV * Math.PI) / 360)
  const tanH = tanV * aspect
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  let distance = 1
  for (let corner = 0; corner < 8; corner++) {
    const c: Vec3 = [corner & 1 ? half[0] : -half[0], corner & 2 ? half[1] : -half[1], corner & 4 ? half[2] : -half[2]]
    const near = dot(c, back)
    distance = Math.max(distance, near + Math.abs(dot(c, right)) / tanH, near + Math.abs(dot(c, up)) / tanV)
  }
  return distance
}
