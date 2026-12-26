import { describe, expect, it } from 'vitest'
import { FACE_POSES } from './face-poses'
import { frame } from './frame'
import { staticFaceMarkup } from './markup'
import type { Pose } from './pose'

const between = (low: number, high: number, count: number) =>
  Array.from({ length: count }, (_, index) => low + ((high - low) * index) / (count - 1))

const poses: [string, Partial<Pose>][] = [
  ...Object.entries(FACE_POSES),
  ...between(-180, 540, 25).map((yaw): [string, Partial<Pose>] => [`向き ${yaw}`, { yaw }]),
  ...between(-720, 720, 33).map((roll): [string, Partial<Pose>] => [
    `転がり ${roll}`,
    { roll, tuck: 1, dust: roll / 720, happy: 1 },
  ]),
  ...between(0, 1, 11).map((amount): [string, Partial<Pose>] => [
    `しまう途中 ${amount}`,
    { tuck: amount, lie: 1 - amount, roll: 180 * amount },
  ]),
  ['目を閉じる', { eyeLeft: 0, eyeRight: 0 }],
  ['見開く', { wide: 1.2, eyeLeft: 1.1, lookX: 1.2, lookY: -1.1 }],
  ['目が回る', { dizzy: 1, time: 100 }],
  ['手足を伸ばしきる', { reachLeft: 1, reachRight: 1, armLeft: 196, y: 200, crouch: -0.1 }],
  ['口を大きく開ける', { open: 1.2, mouthWidth: 1.4, skew: 1 }],
  ['歯を見せる', { grin: 1, smile: 1 }],
]

describe('むすぼんの形', () => {
  it.each(poses)('%s で、描けない値を出さない', (_, pose) => {
    for (const attributes of Object.values(frame(pose))) {
      for (const value of Object.values(attributes)) {
        expect(String(value)).not.toMatch(/NaN|Infinity|undefined/)
      }
    }
  })

  it('後ろを向いている間は顔を描かない', () => {
    expect(frame({ yaw: 180 }).face.display).toBe('none')
    expect(frame({ yaw: 0 }).face.display).toBe('inline')
  })

  it('小さな顔は、渡した名前だけを切り抜きの id に使う', () => {
    const ids = [...staticFaceMarkup('mark').matchAll(/ id="([^"]+)"/g)].map((match) => match[1])
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => id.startsWith('mark-'))).toBe(true)
  })
})
