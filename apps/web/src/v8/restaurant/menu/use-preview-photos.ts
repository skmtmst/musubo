import { useEffect, useRef, useState } from 'react'
import type { RestaurantCoursePhoto } from '@line-crm/shared'
import { fetchApiBlob } from '@/lib/api'

const EDGE = 900

/** 見本は外と通信できないので、写真を小さくした画像データにして渡す。 */
async function previewData(mediaId: string, accountId: string): Promise<string> {
  // 見本のためだけの読み込みなので、失敗しても本人確認の窓は出さない。
  const blob = await fetchApiBlob(`/api/media/${encodeURIComponent(mediaId)}/content?accountId=${encodeURIComponent(accountId)}`, undefined, { quiet: true })
  const bitmap = await createImageBitmap(blob)
  const scale = Math.min(1, EDGE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('preview_canvas_unavailable')
  // 透明な写真の地が黒くならないように、先に白を敷く。
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', 0.82)
}

/** 選んだ写真を、見本に渡せる形で返す。読めた物から順に増え、読めない写真は数だけ返す。 */
export function usePreviewPhotos(accountId: string | null, photos: readonly RestaurantCoursePhoto[]) {
  const [loaded, setLoaded] = useState<Record<string, string | null>>({})
  const requested = useRef(new Set<string>())
  const key = (mediaId: string) => `${accountId}:${mediaId}`
  const ids = photos.map(photo => photo.mediaId).join('\n')
  useEffect(() => {
    if (!accountId || !ids) return
    for (const mediaId of ids.split('\n')) {
      const id = `${accountId}:${mediaId}`
      if (requested.current.has(id)) continue
      requested.current.add(id)
      void previewData(mediaId, accountId).catch(() => null).then(url => setLoaded(current => ({ ...current, [id]: url })))
    }
  }, [accountId, ids])
  return {
    photos: photos.flatMap(photo => {
      const url = loaded[key(photo.mediaId)]
      return url ? [{ id: photo.mediaId, url, x: photo.x, y: photo.y }] : []
    }),
    failed: photos.filter(photo => loaded[key(photo.mediaId)] === null).length,
  }
}
