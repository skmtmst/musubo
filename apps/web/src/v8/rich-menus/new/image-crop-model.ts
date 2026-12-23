/*
 * リッチメニューの画像を「どの大きさでも入れて、使う範囲を選ぶ」ための計算。
 * 範囲は元の画像のピクセルで持ち、縦横の比はリッチメニューの形（大・小）に固定する。
 */

/** 入れられる元の画像の重さの上限。入れた後でリッチメニュー用（1MB 以下）にする。 */
export const CROP_SOURCE_MAX_BYTES = 20 * 1024 * 1024
/** LINE に送れるリッチメニュー画像の重さの上限。 */
export const RICH_MENU_MAX_BYTES = 1024 * 1024
/** 元の画像の幅がこれより小さいと、メニューがぼやけるので受け付けない。 */
export const CROP_SOURCE_MIN_WIDTH = 800
/**
 * 枠の最小の幅（元の画像のピクセル）。元の画像の幅の決まりと同じで、これより狭い範囲は
 * リッチメニューの幅（2500）へ 3 倍をこえて引き伸ばすことになり、ぼやける。
 */
const CROP_MIN_WIDTH = CROP_SOURCE_MIN_WIDTH

export type CropRect = { x: number; y: number; w: number; h: number }
export type CropCorner = 'nw' | 'ne' | 'sw' | 'se'
export type CropSize = { w: number; h: number }

/** 最初の枠：真ん中に、いちばん大きく置く。 */
export function initialCropRect(source: CropSize, ratio: number): CropRect {
  const w = Math.min(source.w, source.h * ratio)
  const h = w / ratio
  return { x: (source.w - w) / 2, y: (source.h - h) / 2, w, h }
}

/** 枠を画像の中に収める。比は保ったまま、はみ出した分だけ戻す。 */
export function clampCropRect(rect: CropRect, source: CropSize, ratio: number): CropRect {
  const maxW = Math.min(source.w, source.h * ratio)
  const w = Math.min(Math.max(rect.w, Math.min(CROP_MIN_WIDTH, maxW)), maxW)
  const h = w / ratio
  const x = Math.min(Math.max(rect.x, 0), source.w - w)
  const y = Math.min(Math.max(rect.y, 0), source.h - h)
  return { x, y, w, h }
}

/** 枠を動かす（元の画像のピクセルで dx・dy）。 */
export function moveCropRect(rect: CropRect, dx: number, dy: number, source: CropSize, ratio: number): CropRect {
  return clampCropRect({ ...rect, x: rect.x + dx, y: rect.y + dy }, source, ratio)
}

/** 角をつかんで大きさを変える。反対の角は動かさず、比は保つ。 */
export function resizeCropRect(rect: CropRect, corner: CropCorner, dx: number, dy: number, source: CropSize, ratio: number): CropRect {
  const east = corner === 'ne' || corner === 'se'
  const south = corner === 'sw' || corner === 'se'
  const anchorX = east ? rect.x : rect.x + rect.w
  const anchorY = south ? rect.y : rect.y + rect.h
  const fromX = rect.w + (east ? dx : -dx)
  const fromY = (rect.h + (south ? dy : -dy)) * ratio
  const wanted = Math.abs(fromX - rect.w) >= Math.abs(fromY - rect.w) ? fromX : fromY
  const roomW = east ? source.w - anchorX : anchorX
  const roomH = south ? source.h - anchorY : anchorY
  const maxW = Math.min(roomW, roomH * ratio)
  const w = Math.min(Math.max(wanted, Math.min(CROP_MIN_WIDTH, maxW)), maxW)
  const h = w / ratio
  return { x: east ? anchorX : anchorX - w, y: south ? anchorY : anchorY - h, w, h }
}

/** 入れた画像を受け付けられないときの理由。受け付けられるときは null。 */
export function sourceImageProblem(size: CropSize): string | null {
  if (size.w < CROP_SOURCE_MIN_WIDTH) {
    return `この画像は小さすぎます（${size.w}×${size.h}）。リッチメニューの画像は幅 ${CROP_SOURCE_MIN_WIDTH} 以上が必要です。幅 2500 で作るときれいに出ます。`
  }
  return null
}

/**
 * 選んだ範囲を使えないときの理由。範囲の幅が元の画像の幅の決まりより狭いと、引き伸ばしすぎて
 * ぼやけるので使わない。使えるときは null。
 */
export function cropStretchProblem(rect: CropRect, dims: { width: number; height: number }): string | null {
  if (Math.round(rect.w) >= Math.min(CROP_SOURCE_MIN_WIDTH, dims.width)) return null
  const scale = Math.floor((dims.width / rect.w) * 10) / 10
  return `使える範囲が ${Math.round(rect.w)}×${Math.round(rect.h)} しかなく、${dims.width}×${dims.height} に約${scale}倍で引き伸ばすことになるため、ぼやけます。横幅 ${CROP_SOURCE_MIN_WIDTH} 以上の範囲がとれる画像を選んでください。`
}

/** ボタンの区切り（元のメニュー画像のピクセル）を、枠の中の割合（%）にする。 */
export function guidePercents(areas: { x: number; y: number; w: number; h: number }[], dims: { width: number; height: number }) {
  return areas.map((area) => ({
    left: (area.x / dims.width) * 100,
    top: (area.y / dims.height) * 100,
    width: (area.w / dims.width) * 100,
    height: (area.h / dims.height) * 100,
  }))
}

/** 保存する画像の名前。元の名前の拡張子だけを、保存する形式に合わせる。 */
export function croppedFileName(sourceName: string, type: 'image/png' | 'image/jpeg'): string {
  const base = sourceName.replace(/\.[^./\\]+$/, '') || 'rich-menu'
  return `${base}.${type === 'image/png' ? 'png' : 'jpeg'}`
}

/** JPEG の画質を下げていく順。最初に LINE の重さの上限へ収まった画質を使う。 */
export const JPEG_QUALITIES = [0.92, 0.86, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4] as const
/** これより下の画質になったら「文字がぼやけるかもしれません」と知らせる。 */
export const SOFT_QUALITY = 0.72

/** 画像を見せる場所の大きさ。横に説明が並ぶ（PC）ときの上限。 */
export const CROP_STAGE_MAX = { w: 420, h: 336 }
/** 横に説明を並べるのに要る幅（画像の上限＋間＋説明の最小幅）。これより狭いと説明は下へ回る。 */
export const CROP_SIDE_BY_SIDE_MIN = CROP_STAGE_MAX.w + 20 + 240

/**
 * 入れた画像を何倍で見せるか。横に説明が並ぶときは上限の中に収め、
 * 説明が下へ回る狭い幅では、カードの幅いっぱいに見せる（はみ出さない）。
 */
export function cropStageScale(source: CropSize, rowWidth: number): number {
  const sideBySide = !(rowWidth > 0) || rowWidth >= CROP_SIDE_BY_SIDE_MIN
  const maxW = sideBySide ? CROP_STAGE_MAX.w : rowWidth
  const maxH = sideBySide ? CROP_STAGE_MAX.h : rowWidth
  return Math.min(maxW / source.w, maxH / source.h)
}
