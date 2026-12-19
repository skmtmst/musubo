import { croppedFileName, JPEG_QUALITIES, RICH_MENU_MAX_BYTES, SOFT_QUALITY, type CropRect } from './image-crop-model'

/** 画像の読み込み・描き直しの失敗。利用者に見せる日本語の理由だけを持つ。 */
export class ImageCropError extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}

export type CroppedImage = {
  file: File
  /** 1MB 以下にするため画質を下げた（文字がぼやけるかもしれない）。 */
  softened: boolean
}

/** 選んだ範囲の元の画像を読む。読めないときは理由つきで失敗する。 */
export function loadSourceImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new ImageCropError('画像を読み込めませんでした。ファイルが壊れていないか確かめて、もう一度お試しください。'))
    img.src = url
  })
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

/**
 * 選んだ範囲を、リッチメニューの大きさ（2500×1686 など）に描き直して 1MB 以下で保存する。
 * PNG はそのまま収まれば PNG のまま。収まらないときは JPEG にして、収まる画質まで下げる。
 */
export async function renderCroppedImage(
  img: HTMLImageElement,
  rect: CropRect,
  dims: { width: number; height: number },
  source: { name: string; type: string },
): Promise<CroppedImage> {
  const canvas = document.createElement('canvas')
  canvas.width = dims.width
  canvas.height = dims.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new ImageCropError('この端末では画像を作れませんでした。別のブラウザでお試しください。')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  const draw = (background: string | null) => {
    ctx.clearRect(0, 0, dims.width, dims.height)
    if (background) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, dims.width, dims.height)
    }
    ctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, dims.width, dims.height)
  }
  if (source.type === 'image/png') {
    draw(null)
    const png = await canvasBlob(canvas, 'image/png')
    if (png && png.size <= RICH_MENU_MAX_BYTES) {
      return { file: new File([png], croppedFileName(source.name, 'image/png'), { type: 'image/png' }), softened: false }
    }
  }
  // JPEG は透明を持てないので、白の上に描く。
  draw('#ffffff')
  for (const quality of JPEG_QUALITIES) {
    const jpeg = await canvasBlob(canvas, 'image/jpeg', quality)
    if (jpeg && jpeg.size <= RICH_MENU_MAX_BYTES) {
      return { file: new File([jpeg], croppedFileName(source.name, 'image/jpeg'), { type: 'image/jpeg' }), softened: quality < SOFT_QUALITY }
    }
  }
  throw new ImageCropError('細かい模様が多く、リッチメニュー用の画像にできませんでした。色数を減らした画像でお試しください。')
}
