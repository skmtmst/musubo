import { describe, expect, it } from 'vitest'
import {
  CROP_SCALE_MIN, FULL_FRAME, clampFrame, containSize, defaultShape, frameRect, maxFrameSize, outputSize,
  scaleFromCorner, shapeAllowed, shapeRatio,
} from './post-image-crop-geometry'

/* 投稿画像の切り取りの計算。画像の全体を見せ、枠の位置と大きさを画像に対する割合で持つ。 */
describe('切り取りの枠の計算', () => {
  it('「元のまま」は画像いっぱいの枠で始まる（正方形の画像でも上下が切れない）', () => {
    expect(frameRect(FULL_FRAME, shapeRatio('original', 1), 1)).toEqual({ left: 0, top: 0, width: 1, height: 1 })
    const wide = frameRect(FULL_FRAME, shapeRatio('original', 16 / 9), 16 / 9)
    expect(wide.width).toBeCloseTo(1)
    expect(wide.height).toBeCloseTo(1)
  })

  it('形を選ぶと、その形で画像に収まるいちばん大きい枠になる', () => {
    expect(maxFrameSize(4 / 3, 1)).toEqual({ width: 1, height: 0.75 })
    expect(maxFrameSize(4 / 5, 1)).toEqual({ width: 0.8, height: 1 })
    const landscapeInSquare = frameRect(FULL_FRAME, 4 / 3, 1)
    expect(landscapeInSquare).toEqual({ left: 0, top: 0.125, width: 1, height: 0.75 })
  })

  it('枠は画像の外へ出ない。小さくしたぶんだけ動かせる', () => {
    expect(clampFrame({ cx: 0.9, cy: 0.5, scale: 1 }, 1, 1)).toEqual({ cx: 0.5, cy: 0.5, scale: 1 })
    expect(clampFrame({ cx: 0.9, cy: 0.1, scale: 0.5 }, 1, 1)).toEqual({ cx: 0.75, cy: 0.25, scale: 0.5 })
    expect(clampFrame({ cx: 0.5, cy: 0.5, scale: 0 }, 1, 1).scale).toBe(CROP_SCALE_MIN)
    expect(clampFrame({ cx: 0.5, cy: 0.5, scale: 9 }, 1, 1).scale).toBe(1)
  })

  it('角を引くと、中心を保ったまま指の位置まで大きさが変わる', () => {
    expect(scaleFromCorner(FULL_FRAME, 1, 1, { x: 0.75, y: 0.7 })).toBeCloseTo(0.5)
    expect(scaleFromCorner(FULL_FRAME, 1, 1, { x: 2, y: 2 })).toBe(1)
    expect(scaleFromCorner(FULL_FRAME, 1, 1, { x: 0.5, y: 0.5 })).toBe(CROP_SCALE_MIN)
  })

  it('Instagram は出せる形だけ選べる。元のままが出せない画像は近い形から始める', () => {
    expect(shapeAllowed('original', 1, true)).toBe(true)
    expect(shapeAllowed('original', 0.5, true)).toBe(false)
    expect(shapeAllowed('original', 2.4, true)).toBe(false)
    expect(shapeAllowed('original', 0.5, false)).toBe(true)
    expect(shapeAllowed('portrait', 0.5, true)).toBe(true)
    expect(defaultShape(1, true)).toBe('original')
    expect(defaultShape(0.5, true)).toBe('portrait')
    expect(defaultShape(2.4, true)).toBe('landscape')
    expect(defaultShape(0.5, false)).toBe('original')
  })

  it('画面には画像の全体が収まる大きさで出す。書き出す幅は投稿先で決まる', () => {
    expect(containSize(1, { width: 526, height: 366 })).toEqual({ width: 366, height: 366 })
    expect(containSize(2, { width: 400, height: 366 })).toEqual({ width: 400, height: 200 })
    expect(containSize(1, { width: 0, height: 0 })).toEqual({ width: 0, height: 0 })
    expect(outputSize(4 / 3, true)).toEqual({ width: 1200, height: 900 })
    expect(outputSize(4 / 5, false)).toEqual({ width: 1080, height: 1350 })
    expect(outputSize(1, false)).toEqual({ width: 1080, height: 1080 })
  })
})
