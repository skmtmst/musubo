import { describe, expect, it } from 'vitest'
import { clampCropRect, cropStageScale, croppedFileName, guidePercents, initialCropRect, moveCropRect, resizeCropRect, sourceImageProblem } from './image-crop-model'

const LARGE = 2500 / 1686

describe('リッチメニュー画像の使う範囲', () => {
  it('最初の枠は真ん中にいちばん大きく、比は形に合わせる', () => {
    const rect = initialCropRect({ w: 3000, h: 2400 }, LARGE)
    expect(rect.w).toBe(3000)
    expect(rect.h).toBeCloseTo(3000 / LARGE)
    expect(rect.x).toBe(0)
    expect(rect.y).toBeCloseTo((2400 - 3000 / LARGE) / 2)
  })

  it('縦長の画像では高さいっぱいの枠にする', () => {
    const rect = initialCropRect({ w: 1000, h: 3000 }, LARGE)
    expect(rect.w).toBe(1000)
    expect(rect.y).toBeGreaterThan(0)
  })

  it('動かしても画像の外へは出ない', () => {
    const source = { w: 3000, h: 2400 }
    const rect = initialCropRect(source, LARGE)
    const moved = moveCropRect(rect, 5000, -5000, source, LARGE)
    expect(moved.x).toBe(0)
    expect(moved.y).toBe(0)
    const back = moveCropRect(rect, 0, 5000, source, LARGE)
    expect(back.y + back.h).toBeCloseTo(2400)
  })

  it('角で大きさを変えると反対の角は動かず、比は保つ', () => {
    const source = { w: 3000, h: 2400 }
    const rect = initialCropRect(source, LARGE)
    const smaller = resizeCropRect(rect, 'se', -1000, 0, source, LARGE)
    expect(smaller.x).toBe(rect.x)
    expect(smaller.y).toBe(rect.y)
    expect(smaller.w).toBe(2000)
    expect(smaller.w / smaller.h).toBeCloseTo(LARGE)
    const nw = resizeCropRect(smaller, 'nw', -200, 0, source, LARGE)
    expect(nw.x + nw.w).toBeCloseTo(smaller.x + smaller.w)
    expect(nw.y + nw.h).toBeCloseTo(smaller.y + smaller.h)
  })

  it('枠は小さくしすぎず、画像より大きくもしない', () => {
    const source = { w: 3000, h: 2400 }
    const rect = initialCropRect(source, LARGE)
    expect(resizeCropRect(rect, 'se', -5000, 0, source, LARGE).w).toBe(200)
    expect(clampCropRect({ x: 0, y: 0, w: 9000, h: 1 }, source, LARGE).w).toBe(3000)
  })

  it('幅 800 未満の画像は理由つきで受け付けない', () => {
    expect(sourceImageProblem({ w: 640, h: 480 })).toContain('小さすぎます（640×480）')
    expect(sourceImageProblem({ w: 800, h: 540 })).toBeNull()
  })

  it('ボタンの区切りを枠の中の割合にする', () => {
    expect(guidePercents([{ x: 1250, y: 843, w: 1250, h: 843 }], { width: 2500, height: 1686 })).toEqual([{ left: 50, top: 50, width: 50, height: 50 }])
  })

  it('保存する名前の拡張子は保存する形式に合わせる', () => {
    expect(croppedFileName('menu.PNG', 'image/jpeg')).toBe('menu.jpeg')
    expect(croppedFileName('menu.v2.png', 'image/png')).toBe('menu.v2.png')
  })
})

describe('入れた画像を見せる大きさ', () => {
  it('説明が横に並ぶ幅では、決まった大きさの中に収める', () => {
    const scale = cropStageScale({ w: 3000, h: 2400 }, 900)
    expect(3000 * scale).toBeCloseTo(420)
    expect(2400 * scale).toBeCloseTo(336)
  })

  it('説明が下へ回る狭い幅では、カードの幅いっぱいに見せてはみ出さない', () => {
    const scale = cropStageScale({ w: 3000, h: 2400 }, 310)
    expect(3000 * scale).toBeCloseTo(310)
    expect(2400 * scale).toBeLessThanOrEqual(310)
  })

  it('縦に長い画像も、狭い幅の高さをこえない', () => {
    const scale = cropStageScale({ w: 1000, h: 3000 }, 310)
    expect(3000 * scale).toBeCloseTo(310)
  })

  it('幅をまだ測れていないときは、横並びの大きさで出す', () => {
    expect(cropStageScale({ w: 3000, h: 2400 }, 0)).toBe(420 / 3000)
  })
})
