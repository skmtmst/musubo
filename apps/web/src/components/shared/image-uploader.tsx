'use client'

import { useCallback, useRef } from 'react'
import MediaSlot from './media-slot'
import { uploadImageFile } from './media-library-upload'

export type ImageUploaderMode = 'url' | 'line-image'

export type ImageUploaderValue =
  | { mode: 'url'; url: string }
  | { mode: 'line-image'; originalContentUrl: string; previewImageUrl: string }

export interface ImageUploaderProps {
  id?: string
  invalid?: boolean
  'aria-describedby'?: string
  mode: ImageUploaderMode
  value: ImageUploaderValue | null
  onChange: (next: ImageUploaderValue | null) => void
  /** 欄の上の見出し。 */
  label?: string
  /** 枠の真ん中の太字の題（「メイン画像を追加」など）。 */
  title?: string
  /** 渡すと「登録メディアから選ぶ」を出す。 */
  onMediaPick?: () => void
  readOnly?: boolean
  disabled?: boolean
  /** 画像・消去・URL・登録メディアを、隠さず理由付きで拒む。未指定の表示は従来どおり。 */
  lockedReason?: string
  /** 値の変更・取り込みの前後で確かめる、呼ぶ側の有効な権限。 */
  canChangeNow?: () => boolean
  size?: 'regular' | 'compact'
  /** url の形の上限（MB）。既定 10。 */
  maxMB?: number
}

/**
 * 画像を入れる所（共通の MediaSlot・Z7vd2）に、今までの送り先（api.uploads.image）と
 * 形式・大きさの検査をつないだもの。
 *
 * mode='url' は単一 URL を返す (Event / Staff など)。
 * mode='line-image' は {originalContentUrl, previewImageUrl} を返す (Broadcast / Auto-reply / Template / Chats)。
 * 初版は preview = original の同 URL。後段で本格 resize が必要になれば worker 側で対応。
 * 貼り付け（Cmd+V）でも受ける。
 */
export default function ImageUploader({
  id, invalid, 'aria-describedby': describedBy,
  mode,
  value,
  onChange,
  label,
  title = '画像を追加',
  onMediaPick,
  readOnly = false,
  disabled = false,
  lockedReason,
  canChangeNow,
  size = 'regular',
  maxMB = 10,
}: ImageUploaderProps) {
  const permissionRef = useRef({ lockedReason, canChangeNow, readOnly, disabled })
  permissionRef.current = { lockedReason, canChangeNow, readOnly, disabled }
  const canChange = () => {
    const latest = permissionRef.current
    return !lockedReason && canChangeNow?.() !== false && !latest.lockedReason && latest.canChangeNow?.() !== false
      && !readOnly && !disabled && !latest.readOnly && !latest.disabled
  }
  const hasPermissionGate = lockedReason !== undefined || canChangeNow !== undefined
  const lineImage = mode === 'line-image'
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const toValue = useCallback(
    (url: string): ImageUploaderValue =>
      lineImage ? { mode: 'line-image', originalContentUrl: url, previewImageUrl: url } : { mode: 'url', url },
    [lineImage],
  )

  const validate = useCallback(
    (file: File) => {
      if (!file.type.startsWith('image/')) return '画像ファイルのみアップロードできます'
      if (lineImage && !['image/jpeg', 'image/png'].includes(file.type)) return 'LINE 送信用は JPEG または PNG のみ対応'
      if (lineImage && file.size > 1024 * 1024) return 'LINE 送信用は 1MB 以下にしてください（preview サイズ制限）'
      if (file.size > maxMB * 1024 * 1024) return `${maxMB}MB 以下にしてください`
      return ''
    },
    [lineImage, maxMB],
  )


  const previewUrl = value === null ? '' : value.mode === 'url' ? value.url : value.previewImageUrl

  return (
    <div className="space-y-2">
      {label && <div className="text-sm font-medium text-ink-secondary">{label}</div>}
      <MediaSlot
        id={id} invalid={invalid} aria-describedby={describedBy}
        title={title}
        value={previewUrl || null}
        accept={lineImage ? 'image/jpeg,image/png' : 'image/*'}
        maxBytes={(lineImage ? 1 : maxMB) * 1024 * 1024}
        validate={validate}
        upload={uploadImageFile}
        onChange={(next) => onChangeRef.current(next ? toValue(next) : null)}
        onMediaPick={readOnly ? undefined : onMediaPick}
        readOnly={readOnly}
        disabled={disabled}
        lockedReason={lockedReason}
        canChangeNow={hasPermissionGate ? canChange : undefined}
        size={size}
        acceptPaste
      />
    </div>
  )
}
