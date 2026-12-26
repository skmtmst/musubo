/*
 * 投稿画像の切り取りの計算（Pen google-post-editor-ux/post-editor-ux.pen の①）。
 *
 * 画像は動かさず、全体を見せる。動かすのは切り取りの枠。
 * 枠の位置と大きさは、画像の幅・高さを 1 とした割合で持つ（画面の大きさが変わってもずれない）。
 */

/** 切り取る形。original は画像の形のまま。 */
export type CropShape = 'original' | 'square' | 'landscape' | 'portrait'

export const CROP_SHAPE_LABELS: Record<CropShape, string> = {
  original: '元のまま',
  square: '正方形',
  landscape: '横長 4:3',
  portrait: '縦長 4:5',
}

export const CROP_SHAPES: readonly CropShape[] = ['original', 'square', 'landscape', 'portrait']

/** Instagram に出せる形の範囲（幅÷高さ）。4:5 〜 1.91:1。 */
export const INSTAGRAM_RATIO = { min: 0.8, max: 1.91 }

/** 枠の大きさの下限（その形でいちばん大きい枠に対する割合）。 */
export const CROP_SCALE_MIN = 0.2

/** 枠の中心（画像に対する割合）と、いちばん大きい枠に対する大きさ。 */
export type CropFrame = { cx: number; cy: number; scale: number }

export const FULL_FRAME: CropFrame = { cx: 0.5, cy: 0.5, scale: 1 }

/** 形の幅÷高さ。original は画像そのものの形。 */
export function shapeRatio(shape: CropShape, imageRatio: number): number {
  if (shape === 'square') return 1
  if (shape === 'landscape') return 4 / 3
  if (shape === 'portrait') return 4 / 5
  return imageRatio
}

/** その形を選べるか。Instagram 用は、出せる範囲に入る形だけ。 */
export function shapeAllowed(shape: CropShape, imageRatio: number, instagram: boolean): boolean {
  if (!instagram || shape !== 'original') return true
  return imageRatio >= INSTAGRAM_RATIO.min && imageRatio <= INSTAGRAM_RATIO.max
}

/** 投稿先ごとに選べる形。Google の投稿は横長 4:3 で表示されるので、ほかの形は選ばせない（端が切れて出るため）。 */
export function shapesFor(google: boolean): readonly CropShape[] {
  return google ? ['landscape'] : CROP_SHAPES
}

/** 画像の入れ方。cut＝枠で切り取る、pad＝余白を付けて画像の全体を入れる（ロゴや縦長の写真向け）。 */
export type CropFit = 'cut' | 'pad'

/** 余白を付けて入れるときの、書き出す画像の中での位置。 */
export function padRect(imageRatio: number, output: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const size = containSize(imageRatio, output)
  return { x: (output.width - size.width) / 2, y: (output.height - size.height) / 2, ...size }
}

/** 開いたときの形。元のままが出せないときは、出せる形のうち近いもの。 */
export function defaultShape(imageRatio: number, instagram: boolean): CropShape {
  if (shapeAllowed('original', imageRatio, instagram)) return 'original'
  return imageRatio < INSTAGRAM_RATIO.min ? 'portrait' : 'landscape'
}

/** その形で画像に収まるいちばん大きい枠（画像に対する幅・高さの割合）。 */
export function maxFrameSize(ratio: number, imageRatio: number): { width: number; height: number } {
  return ratio >= imageRatio ? { width: 1, height: imageRatio / ratio } : { width: ratio / imageRatio, height: 1 }
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

/** 枠を画像の内側に収める。大きさは下限〜1。 */
export function clampFrame(frame: CropFrame, ratio: number, imageRatio: number): CropFrame {
  const scale = clamp(Number.isFinite(frame.scale) ? frame.scale : 1, CROP_SCALE_MIN, 1)
  const max = maxFrameSize(ratio, imageRatio)
  const halfWidth = max.width * scale / 2
  const halfHeight = max.height * scale / 2
  return { scale, cx: clamp(frame.cx, halfWidth, 1 - halfWidth), cy: clamp(frame.cy, halfHeight, 1 - halfHeight) }
}

/** 枠の四辺（画像に対する割合）。 */
export function frameRect(frame: CropFrame, ratio: number, imageRatio: number): { left: number; top: number; width: number; height: number } {
  const safe = clampFrame(frame, ratio, imageRatio)
  const max = maxFrameSize(ratio, imageRatio)
  const width = max.width * safe.scale
  const height = max.height * safe.scale
  return { left: safe.cx - width / 2, top: safe.cy - height / 2, width, height }
}

/** 角を引いたときの大きさ。中心は動かさず、指の位置まで枠を広げる・縮める。 */
export function scaleFromCorner(frame: CropFrame, ratio: number, imageRatio: number, pointer: { x: number; y: number }): number {
  const max = maxFrameSize(ratio, imageRatio)
  const byWidth = Math.abs(pointer.x - frame.cx) / (max.width / 2)
  const byHeight = Math.abs(pointer.y - frame.cy) / (max.height / 2)
  return clamp(Math.max(byWidth, byHeight), CROP_SCALE_MIN, 1)
}

/** 画像を枠に入れて全体を見せるときの大きさ（contain）。 */
export function containSize(imageRatio: number, stage: { width: number; height: number }): { width: number; height: number } {
  if (!stage.width || !stage.height || !imageRatio) return { width: 0, height: 0 }
  return stage.width / stage.height > imageRatio
    ? { width: stage.height * imageRatio, height: stage.height }
    : { width: stage.width, height: stage.width / imageRatio }
}

/** 書き出す画像の大きさ。幅は投稿先で決まり、高さは形で決まる。 */
export function outputSize(ratio: number, google: boolean): { width: number; height: number } {
  const width = google ? 1200 : 1080
  return { width, height: Math.round(width / ratio) }
}
