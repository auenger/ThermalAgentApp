export type ExplodeAxis = 'radial' | 'x' | 'y' | 'z'

/** Display-only offset. Never mutate CAD coordinates or thermal configuration. */
export function explodedOffset(bounds: number[], sceneBounds: number[], index: number, count: number, amount: number, axis: ExplodeAxis): [number, number, number] {
  if (count < 2 || amount <= 0) return [0, 0, 0]
  const delta = [0, 1, 2].map(i => (bounds[i] + bounds[i + 3] - sceneBounds[i] - sceneBounds[i + 3]) / 2)
  const diagonal = Math.max(Math.hypot(...[0, 1, 2].map(i => sceneBounds[i + 3] - sceneBounds[i])), 0.1)
  if (axis !== 'radial') {
    const coordinate = { x: 0, y: 1, z: 2 }[axis]
    const result: [number, number, number] = [0, 0, 0]
    result[coordinate] = (Math.abs(delta[coordinate]) > diagonal * 1e-5 ? delta[coordinate] : diagonal * ((index + 0.5) / count - 0.5)) * 1.5 * Math.min(amount, 1)
    return result
  }
  let length = Math.hypot(...delta)
  if (length < diagonal * 1e-5) {
    const angle = index * Math.PI * (3 - Math.sqrt(5))
    delta[0] = Math.cos(angle); delta[1] = Math.sin(angle); delta[2] = ((index + 0.5) / count - 0.5)
    length = Math.hypot(...delta)
  }
  return delta.map(value => value / length * diagonal * 0.55 * Math.min(amount, 1)) as [number, number, number]
}

export function combinedBounds(bounds: number[][]): number[] {
  return [0, 1, 2].map(i => Math.min(...bounds.map(b => b[i]))).concat([3, 4, 5].map(i => Math.max(...bounds.map(b => b[i]))))
}

/** A bounding sphere fits both landscape and narrow panes, whichever FOV is smaller. */
export function fitDistance(bounds: number[], verticalFovDegrees: number, aspect: number): number {
  const radius = Math.max(Math.hypot(...[0, 1, 2].map(i => bounds[i + 3] - bounds[i])) / 2, 0.05)
  const verticalHalfFov = verticalFovDegrees * Math.PI / 360
  const horizontalHalfFov = Math.atan(Math.tan(verticalHalfFov) * Math.max(aspect, 0.01))
  return radius / Math.sin(Math.min(verticalHalfFov, horizontalHalfFov)) * 1.15
}
