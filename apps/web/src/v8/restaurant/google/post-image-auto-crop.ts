import { FULL_FRAME, frameRect, outputSize } from './post-image-crop-geometry'

function readImage(file: File): Promise<{ image: HTMLImageElement; release: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => resolve({ image, release: () => URL.revokeObjectURL(url) })
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('画像を読み込めませんでした。')) }
    image.src = url
  })
}

/** 画像の幅÷高さ。 */
export async function imageRatioOf(file: File): Promise<number> {
  const { image, release } = await readImage(file)
  try { return image.naturalWidth / image.naturalHeight } finally { release() }
}

/** まとめて足した画像を、窓を開かずに真ん中で切り取る（Instagram 用。形は1枚目と同じ）。 */
export async function autoCropForInstagram(file: File, name: string, ratio: number): Promise<File> {
  const { image, release } = await readImage(file)
  try {
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('画像を読み込めませんでした。')
    const { width, height } = outputSize(ratio, false)
    const rect = frameRect(FULL_FRAME, ratio, image.naturalWidth / image.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('画像を処理できませんでした。')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, rect.left * image.naturalWidth, rect.top * image.naturalHeight, rect.width * image.naturalWidth, rect.height * image.naturalHeight, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
    if (!blob) throw new Error('画像を保存できませんでした。')
    return new File([blob], `${name.replace(/\.[^.]+$/, '')}-instagram.jpg`, { type: 'image/jpeg' })
  } finally {
    release()
  }
}
