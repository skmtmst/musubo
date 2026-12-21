'use client'

import { RESTAURANT_COURSE_PHOTO_LIMIT, type MediaItem } from '@line-crm/shared'
import MediaPickerDialog from '@/components/shared/media-picker-dialog'
import { api } from '@/lib/api'

/** 足した写真の検査の結果。使えないときは理由を返す。 */
export async function coursePhotoScanReason(mediaId: string, accountId: string): Promise<string | null> {
  try {
    const response = await api.fileScan.forMedia(mediaId, accountId)
    const status = response.success ? response.data.scan?.status : undefined
    if (status === 'rejected' || status === 'quarantined') return '検査を通らなかった写真は使えません。別の写真を選んでください。'
    if (status === 'pending') return '写真を検査しています。確認が終わってから、もう一度この窓を開いて選んでください。'
    if (!response.success) return '検査状況を確認できませんでした。少し待ってから、もう一度この窓を開いて選んでください。'
    return null
  } catch {
    return '検査状況を確認できませんでした。少し待ってから、もう一度この窓を開いて選んでください。'
  }
}

/** コースの写真を選ぶ窓。登録メディアを選ぶ共通の窓を、5枚までまとめて選ぶ形で使う。 */
export default function CoursePhotoPicker({ accountId, existing, onClose, onAdd }: {
  accountId: string
  existing: readonly string[]
  onClose: () => void
  onAdd: (ids: string[]) => void
}) {
  const available = Math.max(0, RESTAURANT_COURSE_PHOTO_LIMIT - existing.length)
  return <MediaPickerDialog open accountId={accountId} kind="image" accountOnly title="コースの写真を選ぶ" onClose={onClose}
    multiple={{
      max: available,
      limit: RESTAURANT_COURSE_PHOTO_LIMIT,
      existing,
      checkAdded: (item: MediaItem) => coursePhotoScanReason(item.id, accountId),
      onConfirm: (items) => onAdd(items.slice(0, available).map((item) => item.id)),
    }} />
}
