'use client'

import MediaSlot from './media-slot'

/** 複数画像へ1枚ずつ足す入口。選ぶ元だけを共通欄へ渡す。 */
export default function ImageMultiUpload({ presentation, disabled, busy, onUpload, onPickLibrary }: {
  presentation: 'reference' | 'library'; disabled?: boolean; busy?: boolean
  onUpload: (file: File) => void; onPickLibrary?: () => void
}) {
  return <MediaSlot kind="image" title={presentation === 'reference' ? '参照画像を追加' : '手元の画像を追加'} accept="image/png,image/jpeg,image/webp"
    maxBytes={10 * 1024 * 1024} disabled={disabled} busy={busy}
    libraryLabel="ライブラリから選択する" onMediaPick={onPickLibrary} onFile={onUpload} />
}
