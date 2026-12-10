'use client'

import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Plus } from 'lucide-react'
import styles from './media-pick-tile.module.css'

/** 画像を押して選ぶタイル（画像・名前・添え書きの縦並び）。押すとその場で選んだことになる。 */
export default function MediaPickTile({ src, name, note, picking, badge, pressed, size, ...props }: {
  src: string; name?: string; note?: string
  /** この画像を読み込んでいる間。ほかのタイルは disabled で薄くし、これだけ濃いまま残す。 */
  picking?: boolean
  /** 画像の左上に重ねる印（何枚目か、など）。 */
  badge?: ReactNode
  /** いくつかの中から1つを選んでおく並びで、いま選んでいるもの。渡すと選んだ枠を出す。 */
  pressed?: boolean
  /** 'thumb' は並びに置く小さいタイル。渡さなければ選ぶ窓の大きさ。 */
  size?: 'thumb'
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'>) {
  return <button {...props} type="button" className={styles.tile} data-media-pick-tile data-size={size} data-picking={picking || undefined} data-selected={pressed || undefined} aria-current={pressed ? 'true' : undefined}>
    <span className={styles.image}>
      {/* 並べ替えで掴むのはタイル。画像だけが動かないようにする。 */}
      <img src={src} alt="" draggable={false} />
      {badge !== undefined ? <span className={styles.badge} aria-hidden="true">{badge}</span> : null}
    </span>
    {name ? <strong title={name}>{name}</strong> : null}
    {note ? <small>{note}</small> : null}
  </button>
}

/** 並びの最後に置く「足す」タイル（点線の枠に＋）。 */
export function MediaAddTile({ label, ...props }: { label: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'aria-label'>) {
  return <button {...props} type="button" className={styles.add} aria-label={label} data-media-add-tile><Plus size={20} aria-hidden="true" /></button>
}

/** タイルを並べる入れ物。PC は決まった幅で折り返し、スマホは2列。 */
export function MediaPickTiles({ label, children }: { label: string; children: ReactNode }) {
  return <ul className={styles.tiles} aria-label={label}>{children}</ul>
}
