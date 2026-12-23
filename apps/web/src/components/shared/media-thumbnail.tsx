'use client'

import { useEffect, useState } from 'react'
import { FileAudio, FileText, Image as ImageIcon, ImageOff, Play } from 'lucide-react'
import styles from './media-thumbnail.module.css'

/**
 * 登録メディアの縮小表示。画像の失敗と動画・書類の見分けを保つ。
 * 小さい表示で読み込みに失敗した時は、壊れた絵の代わりに「画像が欠けた」印を出し、
 * `failedLabel` を読み上げと吹き出しに使う（画像なしの印とは絵を分ける）。
 */
export default function MediaThumbnail({
  kind, src, alt, size, failedLabel, onLoad, onError, width = 160, height = 120,
}: {
  size?: 'compact'
  kind: 'image' | 'video' | 'audio' | 'file'
  src: string
  alt: string
  failedLabel?: string
  width?: number
  height?: number
  /** 画像の表示に成功したときに呼ぶ。 */
  onLoad?: () => void
  /** 画像の表示に失敗したときに呼ぶ。 */
  onError?: () => void
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  if (size === 'compact' && kind === 'image' && src && failed) {
    const label = failedLabel || alt || '画像を表示できません'
    return <span className={styles.placeholder} data-media-thumbnail="" data-size={size} data-failed="" role="img" aria-label={label} title={label}><ImageOff aria-hidden="true" /></span>
  }
  if (size === 'compact' && kind === 'image' && !src) return <span className={styles.placeholder} data-media-thumbnail="" data-size={size} role="img" aria-label={alt || '画像なし'}><ImageIcon aria-hidden="true" /></span>
  if (kind === 'image') return failed
    ? <span className={styles.failure}>画像を表示できません</span>
    // 静的書き出しでは認証付きURLをそのまま読む。
    // eslint-disable-next-line @next/next/no-img-element
    : <img width={width} height={height} src={src} alt={alt} loading="lazy" decoding="async" onLoad={() => onLoad?.()} onError={() => { setFailed(true); onError?.() }} className={styles.image} />
  const Icon = kind === 'video' ? Play : kind === 'audio' ? FileAudio : FileText
  return <span className={styles.placeholder} data-media-thumbnail="" data-size={size} data-kind={kind} role="img" aria-label={alt}><Icon aria-hidden="true" /></span>
}

/** 選んだリッチメニューの見本。候補の列を潰さない小さな枠に、切らずに収める。 */
export function RichMenuThumbnail({ src, alt }: { src: string; alt: string }) {
  return <span className={styles.richMenu}><MediaThumbnail kind="image" size="compact" src={src} alt={alt} failedLabel="リッチメニューの画像を表示できません" /></span>
}
