import { clamp, round1 } from './geometry'
import { shown, type Frame } from './frame-types'
import type { Pose } from './pose'

const fade = (amount: number) => clamp(amount, 0, 1).toFixed(2)

const effect = (amount: number) => ({ ...shown(amount > 0.05), opacity: fade(amount * 1.4) })

/** はみ出した目に重ならない場所。[横, 頭のてっぺんからの縦, 大きさ]。 */
const STARS = [
  [-122, 2, 0.8],
  [84, -6, 1.15],
  [128, 84, 0.65],
] as const

function dustPath(time: number, direction: number, strength: number) {
  const phase = (time * 3.1) % 1
  const line = (x: number, y: number, curve: string) => `M${round1(direction * x)} ${y}q${curve}`
  const bend = (cx: number, cy: number, x: number, y: number) =>
    `${round1(direction * cx)} ${cy} ${round1(direction * x)} ${y}`
  return (
    line(112 + phase * 10, -14, bend(16, -4, 18 + strength * 20, 0)) +
    line(120 + phase * 16, -40, bend(12, -3, 12 + strength * 14, 0)) +
    line(104 + phase * 26, -4, bend(7, -11, 15, -1))
  )
}

/** 汗・星・音符などの印。headX, headY は頭のてっぺんの位置。 */
export function effectParts(pose: Pose, headX: number, headY: number): Frame {
  const { time } = pose
  const parts: Frame = {
    zzz: effect(pose.zzz),
    think: effect(pose.think),
    sparkle: effect(pose.spark),
    note: effect(pose.note),
    bang: effect(pose.bang),
    sweat: {
      ...effect(pose.sweat),
      transform: `translate(${round1(headX + 52)} ${round1(headY + 16 - (1 - clamp(pose.sweat, 0, 1)) * 10)})`,
    },
    bangLines: { transform: `translate(${round1(headX)} ${round1(headY - 6)})` },
  }

  for (let index = 0; index < 3; index++) {
    const rise = (time * 0.4 + index / 3) % 1
    parts[`zzz${index + 1}`] = {
      transform:
        `translate(${round1(headX + 42 + rise * 36 + Math.sin(rise * 7) * 5)} ${round1(headY + 18 - rise * 62)}) ` +
        `scale(${(0.55 + rise * 0.9).toFixed(2)})`,
      opacity: fade(Math.sin(rise * Math.PI) * 1.6),
    }
    const bounce = Math.max(0, Math.sin(time * 5 - index * 0.9))
    parts[`thinkDot${index + 1}`] = {
      transform: `translate(${round1(headX - 21 + index * 21)} ${round1(headY - 26 - bounce * 9)})`,
    }
    const [starX, starY, starSize] = STARS[index]
    const twinkle = starSize * (0.8 + 0.25 * Math.sin(time * 7 + index * 2.1))
    parts[`star${index + 1}`] = {
      transform:
        `translate(${starX} ${round1(headY + starY)}) scale(${twinkle.toFixed(2)}) ` +
        `rotate(${round1(Math.sin(time * 4 + index) * 14)})`,
    }
  }

  const noteRise = (time * 0.6) % 1
  parts.noteMark = {
    transform:
      `translate(${round1(66 + noteRise * 16)} ${round1(headY + 24 - noteRise * 38)}) ` +
      `rotate(${round1(Math.sin(noteRise * 9) * 14)})`,
    opacity: fade(Math.sin(noteRise * Math.PI) * 1.6),
  }

  const dust = Math.abs(pose.dust)
  parts.dust = { ...shown(dust > 0.08), opacity: fade(dust * 1.5) }
  // 砂ぼこりは、進む向きの後ろ側に出す。
  if (dust > 0.08) parts.dustLines = { d: dustPath(time, pose.dust < 0 ? 1 : -1, dust) }
  return parts
}
