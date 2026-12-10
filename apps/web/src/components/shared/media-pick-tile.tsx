'use client'

import type { ButtonHTMLAttributes, ReactNode } from 'react'
import styles from './media-pick-tile.module.css'

/** 画像を押して選ぶタイル（画像・名前・添え書きの縦並び）。押すとその場で選んだことになる。 */
export default function MediaPickTile({ src, name, note, picking, ...props }: {
  src: string; name: string; note?: string
  /** この画像を読み込んでいる間。ほかのタイルは disabled で薄くし、これだけ濃いまま残す。 */
  picking?: boolean
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'>) {
  return <button {...props} type="button" className={styles.tile} data-media-pick-tile data-picking={picking || undefined}>
    <img src={src} alt="" />
    <strong title={name}>{name}</strong>
    {note ? <small>{note}</small> : null}
  </button>
}

/** タイルを並べる入れ物。PC は決まった幅で折り返し、スマホは2列。 */
export function MediaPickTiles({ label, children }: { label: string; children: ReactNode }) {
  return <ul className={styles.tiles} aria-label={label}>{children}</ul>
}
