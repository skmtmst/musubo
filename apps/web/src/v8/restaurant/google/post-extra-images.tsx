'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import MediaPickTile, { MediaAddTile } from '@/components/shared/media-pick-tile'
import ReorderHandle, { useReorder } from '@/components/shared/reorder-handle'
import type { CropTarget } from './post-image-crop'
import styles from './google.module.css'

/** 2枚目からの画像（Instagram にだけ出す）。mediaId は切り取った後、originalMediaId は切り取る前の画像。 */
export type PostExtraImage = { mediaId: string; originalMediaId: string | null; filename: string | null; url: string }

/** 画像の並びの1枚。1枚目は Google と Instagram、2枚目からは Instagram にだけ出る。 */
export type PostRowImage = { id: string; url: string; filename: string | null }

/** 1つの投稿に入れられる画像は、合わせて10枚まで（Instagram の決まり）。 */
export const POST_IMAGE_MAX = 10

/**
 * 投稿の画像の並び（横1列）。番号つきの小さい画像を並べ、選んだ1枚に［切り取りを調整］［外す］を出す。
 * Instagram にも投稿するときだけ、＋で足せて、つまみで並べ替えられる。
 * 端末の画像を選ぶ窓は画像の欄が持ち、ここからは開くだけ。
 */
export function PostImageRow({ images, instagram, busy, lockedReason, onAddFile, onMediaPick, onAdjust, onRemove, onReorder }: {
  images: PostRowImage[]
  /** Instagram にも投稿する。オフのときは1枚だけ（足す・並べ替えは出さない）。 */
  instagram: boolean
  busy: boolean
  lockedReason?: string
  onAddFile: () => void
  onMediaPick: () => void
  /** 1枚目は Google と Instagram の切り取りを別々に直せる。2枚目からは target を渡さない。 */
  onAdjust: (index: number, target?: CropTarget) => void
  onRemove: (index: number) => void
  onReorder: (ids: string[]) => void
}) {
  const [picked, setPicked] = useState<string | null>(null)
  const selected = images.find((image) => image.id === picked) ?? images[0]
  const selectedIndex = images.indexOf(selected)
  const canReorder = instagram && images.length > 1
  const reorder = useReorder({ items: images, idOf: (image) => image.id, disabledReason: !canReorder ? '並べ替える画像がありません' : busy ? '処理が終わるまでお待ちください' : lockedReason ?? null, onReorder: ({ ids }) => onReorder(ids) })
  const full = images.length >= POST_IMAGE_MAX
  const label = (index: number) => `${index + 1}枚目`
  const target = (index: number) => index > 0 ? 'Instagram' : instagram ? 'Google・Instagram' : 'Google'
  return <div className={styles.postImageRow} data-post-image-row>
    <ul className={styles.postImageRowList} aria-label="投稿の画像">
      {reorder.shown.map((image) => {
        const index = images.findIndex((item) => item.id === image.id)
        return <li key={image.id} className={styles.postImageRowItem} {...reorder.rowProps(image.id)}>
          <MediaPickTile size="thumb" src={image.url} note={target(index)} badge={index + 1} pressed={image.id === selected.id}
            aria-label={`${label(index)}（${target(index)}）を選ぶ`} title={image.filename ?? undefined}
            onClick={() => setPicked(image.id)} disabled={busy} {...reorder.handleProps(image.id)} />
        </li>
      })}
      {instagram && !full ? <li className={styles.postImageRowItem}>
        <MediaAddTile label="画像を追加する" title={lockedReason} onClick={onAddFile} disabled={busy || Boolean(lockedReason)} />
      </li> : null}
    </ul>
    <div className={styles.postImageRowFoot}>
      <span className={styles.postExtraCount}>{`${images.length} / ${instagram ? POST_IMAGE_MAX : 1}枚`}</span>
      {instagram && !full ? <span className={styles.platformImageLinks}><Button variant="text" lockedReason={lockedReason} onClick={onMediaPick} disabled={busy}>登録メディアから追加する</Button></span> : null}
    </div>
    <div className={styles.postImageRowActions} role="group" aria-label={`${label(selectedIndex)}の操作`}>
      <span className={styles.platformImageLinks}>
        {selectedIndex === 0 && instagram ? <>
          <Button variant="text" lockedReason={lockedReason} onClick={() => onAdjust(0, 'google')} disabled={busy} aria-label="Googleの切り取りを調整">切り取りを調整（Google）</Button>
          <Button variant="text" lockedReason={lockedReason} onClick={() => onAdjust(0, 'instagram')} disabled={busy} aria-label="Instagramの切り取りを調整">切り取りを調整（Instagram）</Button>
        </> : <Button variant="text" lockedReason={lockedReason} onClick={() => onAdjust(selectedIndex, selectedIndex === 0 ? 'google' : undefined)} disabled={busy} aria-label={`${label(selectedIndex)}の切り取りを調整`}>切り取りを調整</Button>}
        <Button variant="text" lockedReason={lockedReason} onClick={() => onRemove(selectedIndex)} disabled={busy} aria-label={`${label(selectedIndex)}を外す`}>外す</Button>
      </span>
      {canReorder ? <span className={styles.postImageRowReorder}><ReorderHandle label={label(selectedIndex)} {...reorder.handleProps(selected.id)} {...reorder.handle(selected.id)} />つまみで並べ替え</span> : null}
    </div>
  </div>
}
