const IMAGE_LIMIT = 5 * 1024 * 1024

/** 公開画像だけを認証なしで読み、通信できない見本へ画像データとして渡す。 */
export async function loadPreviewImage(url: string | null | undefined): Promise<string | null> {
  if (!url || !/^https:\/\//i.test(url)) return null
  try {
    const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) })
    if (!response.ok || Number(response.headers.get('content-length')) > IMAGE_LIMIT) return null
    const image = await response.blob()
    if (image.size > IMAGE_LIMIT || !/^image\/(?:png|jpeg|webp|gif)$/.test(image.type)) return null
    return await new Promise<string | null>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(image)
    })
  } catch {
    return null
  }
}
