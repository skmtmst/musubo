export const PHONE_PREVIEW_MIN_SCALE = 0.4
/** 枠と中身を一緒に縮める。幅と見える高さの両方へ収め、拡大しない。 */
export function phonePreviewScale(width: number, height: number, phoneWidth: number, phoneHeight: number): number {
  if (![width, phoneWidth, phoneHeight].every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(height)) return 1
  return Math.max(PHONE_PREVIEW_MIN_SCALE, Math.min(1, width / phoneWidth, height / phoneHeight))
}
