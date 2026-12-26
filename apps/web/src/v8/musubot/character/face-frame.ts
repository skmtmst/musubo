import {
  EYES,
  EYE_SHUT_BELOW,
  MOUTH,
  TEETH,
  TEETH_SHOW_ABOVE,
  type EyeDesign,
  type Point,
} from './design'
import { clamp, facePoint, polygonPath, round1, round3, wobble } from './geometry'
import { shown, type Frame } from './frame-types'
import type { Pose } from './pose'

const EYE_STEPS = 40

const SPIRAL = (() => {
  let path = 'M0 0'
  for (let step = 1; step <= 26; step++) {
    const angle = (step / 26) * 4.6 * Math.PI
    const radius = 0.5 + (step / 26) * 12
    path += `L${round1(Math.cos(angle) * radius)} ${round1(Math.sin(angle) * radius)}`
  }
  return path
})()

function eyeOutline(eye: EyeDesign, seed: number, boil: number) {
  return Array.from({ length: EYE_STEPS }, (_, step): Point => {
    const angle = (step / EYE_STEPS) * 2 * Math.PI
    const swell = 1 + wobble(angle, seed, boil) * 0.022
    return [Math.cos(angle) * eye.radiusX * swell, Math.sin(angle) * eye.radiusY * swell]
  })
}

/** まぶたの線より下に見えている部分だけを残す。 */
function cutAbove(points: readonly Point[], lidLine: (x: number) => number) {
  const visible: Point[] = []
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length]
    const inside = point[1] >= lidLine(point[0])
    const nextInside = next[1] >= lidLine(next[0])
    if (inside) visible.push(point)
    if (inside === nextInside) return
    const gap = point[1] - lidLine(point[0])
    const nextGap = next[1] - lidLine(next[0])
    const t = gap / (gap - nextGap)
    visible.push([point[0] + (next[0] - point[0]) * t, point[1] + (next[1] - point[1]) * t])
  })
  return visible
}

function pupilPath(x: number, y: number, radius: number) {
  const top = round1(y - radius * 1.1)
  const bottom = round1(y + radius * 1.05)
  const left = round1(x - radius * 1.3)
  const right = round1(x + radius * 1.3)
  const center = round1(x)
  return (
    `M${center} ${top}C${right} ${top} ${right} ${bottom} ${center} ${bottom}` +
    `C${left} ${bottom} ${left} ${top} ${center} ${top}Z`
  )
}

function eyeParts(pose: Pose, yaw: number, index: 0 | 1): Frame {
  const eye = EYES[index]
  const side = index === 0 ? -1 : 1
  const name = index === 0 ? 'eyeLeft' : 'eyeRight'
  const openness = index === 0 ? pose.eyeLeft : pose.eyeRight
  const { radiusX, radiusY } = eye

  const y = eye.y + pose.lookY * 7
  const place = facePoint(eye.angle + pose.lookX * 9, y, yaw)
  const x = place.x + eye.push * Math.max(0, place.depth + 0.3)
  const swell = 1 + pose.wide * 0.2
  const narrowing = clamp(place.depth + 0.66, 0.25, 1)

  const dizzy = pose.dizzy > 0.5
  const happy = !dizzy && pose.happy > 0.5
  const shut = !dizzy && (happy || openness < EYE_SHUT_BELOW)

  const restingLid = eye.lid * (1 - clamp(pose.wide * 3, 0, 1))
  const lid = dizzy ? 0 : clamp(1 - openness * (1 - restingLid), 0, 0.96)
  const lidY = -radiusY + 2 * radiusY * lid
  const lidSlope = side * (3 - pose.brow * 5)
  // 体の外へはみ出した目は、閉じてもふくらみが残らないと、目ごと消えて見える。
  const lidLine = (at: number) => (shut ? -99 : lidY + (lidSlope * at) / radiusX)
  const visible = cutAbove(eyeOutline(eye, (index + 1) * 3 + 2, pose.boil), lidLine)
  const white = visible.length > 3 ? polygonPath(visible) : 'M0 0Z'
  const lidHalf = radiusX * Math.sqrt(Math.max(0, 1 - (lidY / radiusY) ** 2))

  const pupilX = pose.lookX * (radiusX - eye.pupil - 2.4)
  const pupilY = Math.max(pose.lookY * (radiusY - eye.pupil - 3), lidY + eye.pupil + 1.5)
  const pupilRadius = eye.pupil * (pose.wide > 0.5 ? 0.82 : 1)

  const shutHalf = radiusX * 0.6
  const spiralScale = Math.min(radiusX, radiusY) / 14.5
  const happyLine =
    `M${round1(-shutHalf)} ${round1(radiusY * 0.3)}` +
    `Q${round1(-shutHalf * 0.08)} ${round1(-radiusY * 0.95)} ${round1(shutHalf)} ${round1(radiusY * 0.25)}`
  const sleepLine =
    `M${round1(-shutHalf)} ${round1(radiusY * 0.15)}` +
    `Q0 ${round1(radiusY * 0.62)} ${round1(shutHalf)} ${round1(radiusY * 0.1)}`

  return {
    [name]: {
      transform: `translate(${round1(x)} ${round1(y)}) scale(${round3(narrowing * swell)} ${round3(swell)})`,
      ...shown(place.depth > -0.1),
    },
    [`${name}White`]: { d: white },
    [`${name}Clip`]: { d: white },
    [`${name}Lid`]: {
      d:
        `M${round1(-lidHalf - 1)} ${round1(lidLine(-lidHalf))}` +
        `Q0 ${round1(lidY - 3)} ${round1(lidHalf + 1)} ${round1(lidLine(lidHalf))}`,
      ...shown(!shut && lid > 0.16),
    },
    [`${name}Pupil`]: { d: pupilPath(pupilX, pupilY, pupilRadius), ...shown(!shut && !dizzy) },
    [`${name}Closed`]: {
      d: dizzy ? SPIRAL : happy ? happyLine : sleepLine,
      transform: dizzy
        ? `scale(${round3(spiralScale)}) rotate(${round1(pose.time * -420 * side)})`
        : 'rotate(0)',
      'stroke-width': dizzy ? round1(2.7 / spiralScale) : 5,
      ...shown(shut || dizzy),
    },
  }
}

const GRIN_GAPS = 5

function mouthParts(pose: Pose, yaw: number): Frame {
  const y = MOUTH.y + pose.lookY * 7 * 1.15
  const place = facePoint(pose.lookX * 9, y, yaw)
  const half = MOUTH.halfWidth * pose.mouthWidth * (1 + pose.open * 0.35)
  const curve = pose.smile * 8
  const drop = pose.open * 24
  const isOpen = drop > 3

  const leftY = -curve * 0.35 + pose.skew * 3
  const rightY = -curve * 0.45 - pose.skew * 8
  const middleY = curve * (isOpen ? 0.15 : 1)
  const rightX = half * (1 + pose.skew * 0.16)
  const upperLip =
    `M${round1(-half)} ${round1(leftY)}` +
    `Q${round1(half * 0.15)} ${round1(middleY)} ${round1(rightX)} ${round1(rightY)}`
  const inside =
    `${upperLip}C${round1(half * 0.95)} ${round1(drop * 1.15)} ` +
    `${round1(-half * 0.95)} ${round1(drop * 1.2)} ${round1(-half)} ${round1(leftY)}Z`
  const upperLipY = (x: number) => {
    const t = clamp((x + half) / (half + rightX), 0, 1)
    return (1 - t) ** 2 * leftY + 2 * t * (1 - t) * middleY + t * t * rightY
  }

  const grinning = pose.grin > 0.5 && !isOpen
  const grinDepth = 15 + half * 0.12
  const grin =
    `${upperLip}C${round1(rightX * 0.8)} ${round1(rightY + grinDepth * 1.25)} ` +
    `${round1(-half * 0.5)} ${round1(leftY + grinDepth * 1.55)} ${round1(-half)} ${round1(leftY)}Z`
  let grinGaps = ''
  for (let gap = 1; grinning && gap <= GRIN_GAPS; gap++) {
    const t = gap / (GRIN_GAPS + 1)
    const x = -half + (half + rightX) * t
    const height = grinDepth * 3.6 * t * (1 - t) * (1.02 - 0.14 * t)
    grinGaps += `M${round1(x)} ${round1(upperLipY(x))}q1 ${round1(height * 0.5)} 0 ${round1(height * 0.93)}`
  }

  let teeth = ''
  if (!grinning && drop > TEETH_SHOW_ABOVE && half > 9) {
    for (const tooth of TEETH) {
      const x = tooth.x * Math.min(1.25, half / 17)
      const top = upperLipY(x)
      const height = tooth.height * 0.95
      const width = tooth.width / 2
      teeth +=
        `M${round1(x - width)} ${round1(top - 1)}` +
        `C${round1(x - width * 1.25)} ${round1(top + height * 0.7)} ${round1(x - width * 0.6)} ${round1(top + height)} ${round1(x)} ${round1(top + height)}` +
        `C${round1(x + width * 0.7)} ${round1(top + height)} ${round1(x + width * 1.2)} ${round1(top + height * 0.65)} ${round1(x + width)} ${round1(top - 1)}Z`
    }
  }

  return {
    mouth: {
      transform: `translate(${round1(place.x)} ${round1(y)}) scale(${Math.max(0.05, place.depth).toFixed(2)} 1)`,
      ...shown(place.depth > 0.1),
    },
    mouthLine: { d: grinning ? grin : isOpen ? inside : upperLip },
    mouthInside: { d: inside, ...shown(isOpen) },
    mouthClip: { d: inside },
    tongue: {
      cx: 1,
      cy: round1(drop * 0.92),
      rx: round1(half * 0.62),
      ry: round1(drop * 0.34),
      ...shown(isOpen),
    },
    grin: { d: grinning ? grin : 'M0 0', ...shown(grinning) },
    grinGaps: { d: grinGaps || 'M0 0', ...shown(grinning) },
    teeth: { d: teeth || 'M0 0', ...shown(teeth !== '') },
  }
}

export function faceParts(pose: Pose, yaw: number, facing: number): Frame {
  return {
    face: shown(facing > -0.5),
    ...eyeParts(pose, yaw, 0),
    ...eyeParts(pose, yaw, 1),
    ...mouthParts(pose, yaw),
  }
}
