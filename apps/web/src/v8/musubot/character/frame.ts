import { bodyPaths, footPath, handPath, limbShape, noriPaths, riceTickPath } from './body-shapes'
import { BODY, LIMBS, type Point } from './design'
import { effectParts } from './effect-frame'
import { faceParts } from './face-frame'
import { shown, type Frame } from './frame-types'
import {
  BODY_TOP,
  clamp,
  cosDeg,
  halfWidthAt,
  leanAt,
  rotatePoint,
  round1,
  round3,
  sinDeg,
  wrapAngle,
} from './geometry'
import { DEFAULT_POSE, type Pose } from './pose'
import { heightAboveFloor } from './rolling'

/** 手足をここまでしまったら描かない。 */
const TUCKED_AWAY = 0.93
const ARM_ROOT_Y = BODY_TOP * 0.4

/** 姿勢から決まる、体の置き方。手足と印が同じ値を使う。 */
interface Stance {
  pose: Pose
  yaw: number
  cosYaw: number
  sinYaw: number
  /** 横を向いた時の体の細さ。 */
  slimness: number
  tuck: number
  lie: number
  centerX: number
  centerY: number
  /** 体の上の点を、画面の位置へ直す。 */
  onBody(x: number, y: number): Point
  headX: number
  headY: number
  bodyTransform: string
}

function standing(pose: Pose): Stance {
  const yaw = wrapAngle(pose.yaw)
  const cosYaw = cosDeg(yaw)
  const sinYaw = sinDeg(yaw)
  const slimness = Math.sqrt(cosYaw * cosYaw + 0.5 * sinYaw * sinYaw)
  const scaleX = pose.scaleX * slimness
  const { scaleY } = pose
  const tuck = clamp(pose.tuck, 0, 1)
  const lie = clamp(pose.lie, 0, 1)
  // 手足で立つ高さと、体が床につく高さを、しまった分だけ混ぜる。
  const grounded = Math.max(tuck, lie)
  const upright = 1 - grounded
  const angle = pose.tilt + pose.roll
  const legHeight = -(LIMBS.legLength - 4) * (1 - pose.crouch) - pose.y
  const standingCenter = rotatePoint(0, BODY.centerY * scaleY, pose.tilt)
  const floorHeight = grounded > 0 ? heightAboveFloor(angle, scaleX, scaleY, cosYaw) : 0
  const centerX = standingCenter[0] * upright
  const centerY = (standingCenter[1] + legHeight) * upright + (-floorHeight - pose.y) * grounded
  const upperHeight = grounded > 0 ? heightAboveFloor(angle + 180, scaleX, scaleY, cosYaw) : 0
  return {
    pose,
    yaw,
    cosYaw,
    sinYaw,
    slimness,
    tuck,
    lie,
    centerX,
    centerY,
    onBody(x, y) {
      const offset = rotatePoint(x * scaleX, (y - BODY.centerY) * scaleY, angle)
      return [offset[0] + centerX, offset[1] + centerY]
    },
    headX: rotatePoint(0, BODY_TOP * scaleY, pose.tilt)[0] * upright,
    headY: (legHeight + BODY_TOP * scaleY) * upright + (centerY - upperHeight) * grounded,
    bodyTransform:
      `translate(${round1(centerX)} ${round1(centerY)}) rotate(${round1(angle)}) ` +
      `scale(${round3(scaleX)} ${round3(scaleY)}) translate(0 ${-BODY.centerY})`,
  }
}

/** しまう時は、体の中心へ引っこめる。 */
function tuckIn({ tuck, centerX, centerY }: Stance, x: number, y: number): Point {
  return [x * (1 - tuck) + centerX * tuck, y * (1 - tuck) + (centerY + 8) * tuck]
}

function legParts(stance: Stance, side: -1 | 1): Frame {
  const { pose, cosYaw, sinYaw, slimness, tuck, lie, onBody } = stance
  const name = side === -1 ? 'legLeft' : 'legRight'
  if (tuck >= TUCKED_AWAY) return { [name]: shown(false) }

  const stepX = side === -1 ? pose.footLeftX : pose.footRightX
  const stepY = side === -1 ? pose.footLeftY : pose.footRightY
  const hip = onBody((side * 34 * cosYaw) / slimness, -4)
  const depth = -side * 9 * sinYaw
  const footOnFloor = tuckIn(
    stance,
    side * 33 * cosYaw + stepX * (Math.abs(cosYaw) < 0.5 ? 1 : 0.35) + pose.tilt * 0.1,
    -stepY - pose.y * 0.94 + depth * 0.5,
  )
  // ひっくり返ると、足は床を離れて体から生えたまま宙に浮く。
  const footInAir = onBody(
    (side * 38 * cosYaw) / slimness + stepX * 0.5,
    LIMBS.legLength - 12 - stepY * 0.7,
  )
  const footX = footOnFloor[0] * (1 - lie) + footInAir[0] * lie
  const footY = footOnFloor[1] * (1 - lie) + footInAir[1] * lie
  const bend = (Math.abs(sinYaw) > 0.4 ? -Math.sign(sinYaw) : side) * 0.9
  const toe = sinYaw * 1.1 + side * 0.72 * cosYaw * (Math.abs(sinYaw) < 0.8 ? 1 : 0)
  const leg = limbShape({
    from: hip,
    to: [footX, footY - 11 * (1 - tuck) * (1 - lie)],
    length: LIMBS.legLength * 0.83 * (1 - tuck * 0.7),
    bend,
    width: LIMBS.legWidth,
    seed: side === -1 ? 1 : 2,
    boil: pose.boil,
  })
  return {
    [name]: shown(true),
    [`${name}Line`]: { d: leg.path },
    [`${name}End`]: { d: footPath(footX, footY, clamp(toe, -1, 1)) },
  }
}

function armParts(stance: Stance, side: -1 | 1): Frame {
  const { pose, yaw, cosYaw, tuck, lie, onBody } = stance
  const isLeft = side === -1
  const angle = isLeft ? pose.armLeft : pose.armRight
  const reach = isLeft ? pose.reachLeft : pose.reachRight
  const elbow = isLeft ? pose.bendLeft : pose.bendRight
  const suffix = isLeft ? 'Left' : 'Right'

  const around = wrapAngle(side * 80 + yaw)
  const outward = sinDeg(around)
  const inFront = cosDeg(around) > -0.05 && tuck < 0.3
  const drawn = tuck < TUCKED_AWAY
  const parts: Frame = {
    [`armFront${suffix}`]: shown(inFront && drawn),
    [`armBack${suffix}`]: shown(!inFront && drawn),
  }
  if (!drawn) return parts

  const shoulder = onBody(
    halfWidthAt(ARM_ROOT_Y) * outward * 0.96 + leanAt(ARM_ROOT_Y, cosYaw),
    ARM_ROOT_Y,
  )
  const stretch = rotatePoint(
    sinDeg(angle) * LIMBS.armLength * reach * outward,
    cosDeg(angle) * LIMBS.armLength * reach,
    pose.roll * lie,
  )
  const hand = tuckIn(stance, shoulder[0] + stretch[0], shoulder[1] + stretch[1])
  const direction = outward >= 0 ? 1 : -1
  const arm = limbShape({
    from: shoulder,
    to: hand,
    length: LIMBS.armLength * (1 - tuck * 0.7),
    bend: -elbow * direction,
    width: LIMBS.armWidth,
    seed: isLeft ? 5 : 6,
    boil: pose.boil,
  })
  const name = inFront ? `armFront${suffix}` : `armBack${suffix}`
  parts[`${name}Line`] = { d: arm.path }
  parts[`${name}End`] = { d: handPath(hand[0], hand[1], arm.angle, -direction) }
  return parts
}

/** 姿勢を渡すと、部品ごとの SVG の属性を返す。 */
export function frame(partialPose: Partial<Pose> = {}): Frame {
  const pose = { ...DEFAULT_POSE, ...partialPose }
  const stance = standing(pose)
  const { yaw, cosYaw } = stance
  const body = bodyPaths(pose.boil, cosYaw)
  const [noriLeft, noriRight] = noriPaths(yaw, pose.boil)
  return {
    body: { transform: stance.bodyTransform },
    bodyOutline: { d: body.outer },
    bodyFill: { d: body.inner },
    bodyClip: { d: body.inner },
    riceTicks: { d: riceTickPath(yaw) },
    noriLeft: { d: noriLeft },
    noriRight: { d: noriRight },
    ...legParts(stance, -1),
    ...legParts(stance, 1),
    ...armParts(stance, -1),
    ...armParts(stance, 1),
    ...faceParts(pose, yaw, cosYaw),
    ...effectParts(pose, stance.headX, stance.headY),
  }
}
