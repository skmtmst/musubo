import { BODY, LIMBS, RICE_TICKS, type Point } from './design'
import {
  OUTLINE,
  RADIANS,
  cosDeg,
  leanAt,
  rotatePoint,
  round1,
  sinDeg,
  smoothClosedPath,
  surfaceX,
  wobble,
  wrapAngle,
} from './geometry'

/** 体の外側（黒）と内側（白）の線。2つの差が、太さのゆらぐ輪郭線に見える。 */
export function bodyPaths(boil: number, facing: number) {
  const count = OUTLINE.length
  const inner: Point[] = []
  const outer: Point[] = []
  OUTLINE.forEach((point, index) => {
    const before = OUTLINE[(index - 1 + count) % count]
    const after = OUTLINE[(index + 1) % count]
    const tangentX = after[0] - before[0]
    const tangentY = after[1] - before[1]
    const length = Math.hypot(tangentX, tangentY) || 1
    const normalX = tangentY / length
    const normalY = -tangentX / length
    const turn = (index / count) * 2 * Math.PI
    const shift = wobble(turn, BODY.wobbleSeed, boil) * 1.7
    const x = point[0] + normalX * shift + leanAt(point[1], facing)
    const y = point[1] + normalY * shift
    const thickness =
      BODY.outline * (1 + 0.34 * Math.sin(turn * 2 + 1.1) + 0.2 * wobble(turn * 2, 9, boil))
    inner.push([x, y])
    outer.push([x + normalX * thickness, y + normalY * thickness])
  })
  return { outer: smoothClosedPath(outer), inner: smoothClosedPath(inner) }
}

const NORI_ARCH = { halfWidth: 25, top: -53, innerHalfWidth: 10, innerTop: -30, bottom: 14 }
const ARCH_STEPS = 12

/** のりの「m」の片方の山。[横の角度, 高さ] の並び。 */
function noriArch(center: number): readonly Point[] {
  const { halfWidth, top, innerHalfWidth, innerTop, bottom } = NORI_ARCH
  const curve = (radius: number, peak: number, rise: number, direction: 1 | -1) =>
    Array.from({ length: ARCH_STEPS + 1 }, (_, step): Point => {
      const progress = step / ARCH_STEPS
      const angle = Math.PI * (direction === 1 ? progress : 1 - progress)
      return [center + radius * Math.cos(angle), peak + rise - rise * Math.sin(angle)]
    })
  return [
    [center - halfWidth, bottom + 10],
    [center - halfWidth, bottom],
    ...curve(halfWidth, top, 36, -1),
    [center + halfWidth, bottom],
    [center + halfWidth, bottom + 10],
    [center + innerHalfWidth, bottom + 10],
    [center + innerHalfWidth, bottom],
    ...curve(innerHalfWidth, innerTop, 17, 1),
    [center - innerHalfWidth, bottom],
    [center - innerHalfWidth, bottom + 10],
  ]
}

const NORI_ARCHES = [noriArch(-18.5), noriArch(18.5)]

/** 体の表面に貼った形。横を向くと、体に沿ってまわり込む。 */
function wrappedPath(points: readonly Point[], yaw: number, seed: number, boil: number) {
  const middle = points.reduce((sum, point) => sum + point[0], 0) / points.length
  const center = wrapAngle(middle + yaw)
  const facing = cosDeg(yaw)
  return smoothClosedPath(
    points.map(([angle, y], index): Point => {
      const shift = wobble((index / points.length) * 6.28, seed, boil) * 1.1
      return [surfaceX(angle - middle + center, y, facing) + shift, y + shift * 0.8]
    }),
  )
}

export const noriPaths = (yaw: number, boil: number) =>
  NORI_ARCHES.map((arch, index) => wrappedPath(arch, yaw, index + 1, boil))

/** 米つぶ：ペンでちょんと描いた線。体の裏へ回ったものは描かない。 */
export function riceTickPath(yaw: number) {
  let path = ''
  for (const [angle, y, slant] of RICE_TICKS) {
    const facing = wrapAngle(angle + yaw)
    if (Math.abs(facing) > 74) continue
    const x = surfaceX(facing, y, 1)
    const width = cosDeg(slant) * 5.5 * Math.max(0.35, cosDeg(facing))
    const height = sinDeg(slant) * 5.5
    path +=
      `M${round1(x - width)} ${round1(y - height)}` +
      `q${round1(width + height * 0.3)} ${round1(height - width * 0.3)} ${round1(width * 2)} ${round1(height * 2)}`
  }
  return path || 'M0 0'
}

export interface LimbInput {
  from: Point
  to: Point
  length: number
  /** 曲がる向きと強さ。 */
  bend: number
  /** 太さ [付け根, 先]。 */
  width: Point
  seed: number
  boil: number
}

const LIMB_STEPS = 9

/** 先が細くなる腕・足。angle は先の向きで、手の向きに使う。 */
export function limbShape({ from, to, length, bend, width, seed, boil }: LimbInput) {
  const [fromX, fromY] = from
  const [toX, toY] = to
  const dx = toX - fromX
  const dy = toY - fromY
  const distance = Math.max(1, Math.hypot(dx, dy))
  const slack = Math.sqrt(Math.max(0, length * length - Math.min(distance, length) ** 2)) / 2
  const elbowX = (fromX + toX) / 2 - (dy / distance) * slack * bend * 2
  const elbowY = (fromY + toY) / 2 + (dx / distance) * slack * bend * 2
  const leftSide: Point[] = []
  const rightSide: Point[] = []
  for (let step = 0; step <= LIMB_STEPS; step++) {
    const t = step / LIMB_STEPS
    const x = (1 - t) ** 2 * fromX + 2 * t * (1 - t) * elbowX + t * t * toX
    const y = (1 - t) ** 2 * fromY + 2 * t * (1 - t) * elbowY + t * t * toY
    const tangentX = (1 - t) * (elbowX - fromX) + t * (toX - elbowX)
    const tangentY = (1 - t) * (elbowY - fromY) + t * (toY - elbowY)
    const tangentLength = Math.hypot(tangentX, tangentY) || 1
    const radius = (width[0] + (width[1] - width[0]) * t) / 2 + wobble(t * 5, seed, boil) * 0.7
    const offsetX = (tangentY / tangentLength) * radius
    const offsetY = (tangentX / tangentLength) * radius
    leftSide.push([x - offsetX, y + offsetY])
    rightSide.push([x + offsetX, y - offsetY])
  }
  const rootLength = Math.hypot(elbowX - fromX, elbowY - fromY) || 1
  const rootX = (elbowX - fromX) / rootLength
  const rootY = (elbowY - fromY) / rootLength
  const rootRadius = width[0] / 2
  const rootCap: Point[] = [
    [
      fromX + rootY * rootRadius * 0.8 - rootX * rootRadius * 0.7,
      fromY - rootX * rootRadius * 0.8 - rootY * rootRadius * 0.7,
    ],
    [fromX - rootX * rootRadius * 1.15, fromY - rootY * rootRadius * 1.15],
    [
      fromX - rootY * rootRadius * 0.8 - rootX * rootRadius * 0.7,
      fromY + rootX * rootRadius * 0.8 - rootY * rootRadius * 0.7,
    ],
  ]
  return {
    path: smoothClosedPath([...rootCap, ...leftSide, ...rightSide.reverse()]),
    angle: Math.atan2(toY - elbowY, toX - elbowX) / RADIANS,
  }
}

export function handPath(x: number, y: number, angle: number, side: number) {
  const at = (along: number, across: number) => {
    const offset = rotatePoint(along, across * side, angle)
    return `${round1(x + offset[0])} ${round1(y + offset[1])}`
  }
  const half = LIMBS.armWidth[1] / 2
  return (
    `M${at(-6, -half - 0.5)}C${at(2, -half - 2)} ${at(12, -half - 2)} ${at(13, 0)}` +
    `C${at(12, half + 2)} ${at(2, half + 2)} ${at(-6, half + 0.5)}Z`
  )
}

/** 薄い靴のような足先。direction はつま先の向き（-1〜1）で、0に近いほど正面を向いて短く見える。 */
export function footPath(x: number, y: number, direction: number) {
  const half = LIMBS.legWidth[1] / 2
  const side = direction < 0 ? -1 : 1
  const toe = LIMBS.footLength * (0.55 + 0.75 * Math.abs(direction))
  const at = (along: number, down: number) => `${round1(x + along * side)} ${round1(y + down)}`
  return (
    `M${at(-half, -14)}C${at(-half - 3, -8)} ${at(-half - 5, -1)} ${at(-half - 2, 0)}` +
    `C${at(4, 1.5)} ${at(toe * 0.7, 1.5)} ${at(toe, 0)}` +
    `C${at(toe + 5, -2)} ${at(toe + 1, -9)} ${at(toe * 0.62, -10)}` +
    `C${at(half + 3, -11)} ${at(half + 1, -12)} ${at(half, -14)}Z`
  )
}
