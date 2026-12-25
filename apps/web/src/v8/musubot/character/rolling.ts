import { BODY, EYES } from './design'
import { OUTLINE, RADIANS, cosDeg, halfWidthAt, leanAt, sinDeg } from './geometry'

/** 体をその角度に傾けた時の、中心から床までの高さ。はみ出した目も床に当たる。 */
export function heightAboveFloor(angle: number, scaleX: number, scaleY: number, facing: number) {
  const sin = sinDeg(angle)
  const cos = cosDeg(angle)
  let lowest = 0
  for (const [x, y] of OUTLINE) {
    lowest = Math.max(
      lowest,
      (x + leanAt(y, facing)) * scaleX * sin + (y - BODY.centerY) * scaleY * cos,
    )
  }
  lowest += BODY.outline * 0.9
  for (const eye of EYES) {
    const x = halfWidthAt(eye.y) * sinDeg(eye.angle) * facing + leanAt(eye.y, facing) + eye.push
    const bottom =
      x * scaleX * sin +
      (eye.y - BODY.centerY) * scaleY * cos +
      eye.radiusX * Math.min(scaleX, scaleY) +
      2.3
    lowest = Math.max(lowest, bottom)
  }
  return lowest
}

export interface RollTable {
  /** その角度での中心の高さ。 */
  heightAt(angle: number): number
  /** その角度まで転がると進む距離。足元がすべって見えないようにそろえる。 */
  distanceAt(angle: number): number
  /** 面で止まる3つの角度。 */
  restAngles: readonly number[]
  maxHeight: number
  roundDistance: number
}

const DEGREES = 360
const wrapDegrees = (angle: number) => ((angle % DEGREES) + DEGREES) % DEGREES

/** ならした高さで大まかな谷を選び、元の高さで谷の底まで下りる。輪郭の細かな凹凸で止まらないため。 */
function findRestAngle(heights: number[], smoothed: number[], from: number, to: number) {
  let best = from
  for (let angle = from; angle <= to; angle++) {
    if (smoothed[angle] < smoothed[best]) best = angle
  }
  for (let round = 0; round < 12; round++) {
    for (const step of [-1, 1]) {
      if (heights[best + step] < heights[best]) best += step
    }
  }
  return best
}

function buildRollTable(): RollTable {
  const heights = Array.from({ length: DEGREES }, (_, angle) => heightAboveFloor(angle, 1, 1, 1))
  const distances = [0]
  for (let angle = 0; angle < DEGREES; angle++) {
    distances.push(
      distances[angle] + ((heights[angle] + heights[(angle + 1) % DEGREES]) / 2) * RADIANS,
    )
  }
  const smoothed = heights.map((_, angle) => {
    let sum = 0
    for (let offset = -9; offset <= 9; offset++)
      sum += heights[(angle + offset + DEGREES) % DEGREES]
    return sum / 19
  })
  const roundDistance = distances[DEGREES]
  return {
    heightAt(angle) {
      const wrapped = wrapDegrees(angle)
      const index = Math.floor(wrapped)
      const t = wrapped - index
      return heights[index] * (1 - t) + heights[(index + 1) % DEGREES] * t
    },
    distanceAt(angle) {
      const wrapped = wrapDegrees(angle)
      const index = Math.floor(wrapped)
      const t = wrapped - index
      const rounds = Math.floor(angle / DEGREES) * roundDistance
      return rounds + distances[index] * (1 - t) + distances[index + 1] * t
    },
    restAngles: [
      0,
      findRestAngle(heights, smoothed, 90, 165),
      findRestAngle(heights, smoothed, 195, 285),
    ],
    maxHeight: Math.max(...heights),
    roundDistance,
  }
}

let cachedTable: RollTable | null = null

/** 360度ぶんの計算は重いので、最初に転がる時に1度だけ行う。 */
export function rollTable() {
  cachedTable ??= buildRollTable()
  return cachedTable
}
