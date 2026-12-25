import { BODY, BODY_PROFILE, type Point } from './design'

export const RADIANS = Math.PI / 180
export const BODY_TOP = BODY_PROFILE[0][1]

export const sinDeg = (degrees: number) => Math.sin(degrees * RADIANS)
export const cosDeg = (degrees: number) => Math.cos(degrees * RADIANS)
export const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value))

/** 書き出す数字は小数1桁にそろえる。変わっていない値を書き直さずに済むため。 */
export const round1 = (value: number) => Math.round(value * 10) / 10
export const round3 = (value: number) => Math.round(value * 1000) / 1000

/** -180〜180 の角度にそろえる。 */
export const wrapAngle = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180

export function rotatePoint(x: number, y: number, degrees: number): Point {
  return [x * cosDeg(degrees) - y * sinDeg(degrees), x * sinDeg(degrees) + y * cosDeg(degrees)]
}

/** 手描きのゆらぎ。同じ場所はいつも同じで、boil が変わると少しだけちがう線になる。 */
export function wobble(position: number, seed: number, boil: number) {
  return (
    Math.sin(position * 3 + seed) * 0.5 +
    Math.sin(position * 7 + seed * 2.3 + boil * 1.9) * 0.32 +
    Math.sin(position * 13 + seed * 1.7 + boil * 4.1) * 0.18
  )
}

/** なめらかに閉じた線。点はつなぎ目ではなく、曲がる向きを決めるだけ。 */
export function smoothClosedPath(points: readonly Point[]) {
  const last = points[points.length - 1]
  const first = points[0]
  let path = `M${round1((last[0] + first[0]) / 2)} ${round1((last[1] + first[1]) / 2)}`
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length]
    path += `Q${round1(point[0])} ${round1(point[1])} ${round1((point[0] + next[0]) / 2)} ${round1((point[1] + next[1]) / 2)}`
  })
  return `${path}Z`
}

export function polygonPath(points: readonly Point[]) {
  return `M${points.map(([x, y]) => `${round1(x)} ${round1(y)}`).join('L')}Z`
}

const STEPS_PER_POINT = 5

function catmullRom(a: number, b: number, c: number, d: number, t: number) {
  return (
    0.5 *
    (2 * b +
      (c - a) * t +
      (2 * a - 5 * b + 4 * c - d) * t * t +
      (3 * b - a - 3 * c + d) * t * t * t)
  )
}

function traceOutline(): readonly Point[] {
  const leftHalf = BODY_PROFILE.slice(1, -1)
    .reverse()
    .map(([x, y]): Point => [-x, y])
  const corners = [...BODY_PROFILE, ...leftHalf]
  const cornerAt = (index: number) => corners[(index + corners.length) % corners.length]
  return corners.flatMap((corner, index) =>
    Array.from({ length: STEPS_PER_POINT }, (_, step): Point => {
      const before = cornerAt(index - 1)
      const next = cornerAt(index + 1)
      const after = cornerAt(index + 2)
      const t = step / STEPS_PER_POINT
      return [
        catmullRom(before[0], corner[0], next[0], after[0], t),
        catmullRom(before[1], corner[1], next[1], after[1], t),
      ]
    }),
  )
}

export const OUTLINE = traceOutline()

/** てっぺんのずれ。facing は体の向きの cos で、後ろを向くと左右が入れ替わる。 */
export function leanAt(y: number, facing: number) {
  return BODY.lean * (y / BODY_TOP) ** 1.5 * facing || 0
}

/** その高さでの体の幅の半分。 */
export function halfWidthAt(height: number) {
  const y = clamp(height, BODY_TOP, -18)
  for (let index = 1; index < BODY_PROFILE.length; index++) {
    const lower = BODY_PROFILE[index]
    if (y > lower[1]) continue
    const upper = BODY_PROFILE[index - 1]
    const t = (y - upper[1]) / (lower[1] - upper[1])
    return upper[0] + (lower[0] - upper[0]) * (index === 1 ? Math.sqrt(t) : t)
  }
  return 0
}

/** 体の表面の、その角度・高さの点の横の位置。 */
export function surfaceX(angle: number, y: number, facing: number) {
  return halfWidthAt(y) * sinDeg(clamp(angle, -90, 90)) + leanAt(Math.min(y, 0), facing)
}

/** 顔の部品の横の位置と、正面をどれだけ向いているか（1が真正面、マイナスは裏側）。 */
export function facePoint(angle: number, y: number, yaw: number) {
  const facing = wrapAngle(angle + yaw)
  return {
    x: halfWidthAt(y) * sinDeg(clamp(facing, -90, 90)) + leanAt(y, cosDeg(yaw)),
    depth: cosDeg(facing),
  }
}
