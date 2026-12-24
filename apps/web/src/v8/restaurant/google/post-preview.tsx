'use client'

import { useState } from 'react'
import Button from '@/components/shared/button'
import SegmentedControl from '@/components/shared/segmented'
import type { PostRowImage } from './post-extra-images'
import styles from './google.module.css'

/**
 * 投稿の見え方。Google は横長 4:3、Instagram は決めた形のまま見せる。
 * ここに出る画像は切り取った後の物で、投稿されるものと同じ。
 */
export function PostPreview({ tab, onTab, at, onAt, firstRatio, storeName, summary, caption, button, googleUrl, instagramImages, instagram, editable, busy, lockedReason, onAdjustGoogle, onAdjustInstagram }: {
  /** 見せる投稿先と、Instagram の何枚目か。画像の並びで選んだ1枚に合わせるため、親が持つ。 */
  tab: 'google' | 'instagram'
  onTab: (tab: 'google' | 'instagram') => void
  at: number
  onAt: (index: number) => void
  /** Instagram の1枚目の横÷縦。2枚目からも、この形で出る。 */
  firstRatio: number | null
  storeName: string
  summary: string
  caption: string
  button: string | null
  googleUrl: string | null
  instagramImages: PostRowImage[]
  instagram: boolean
  editable: boolean
  busy: boolean
  lockedReason?: string
  onAdjustGoogle: () => void
  onAdjustInstagram: (index: number) => void
}) {
  /* 前に 4:3 以外で保存した画像。Google の側で切られるので、先に切り取ってもらう。 */
  const [offShape, setOffShape] = useState<string | null>(null)
  const shown = instagram ? tab : 'google'
  const current = instagramImages[Math.min(at, instagramImages.length - 1)]
  return <section className={styles.postPreview} aria-label="投稿の見え方">
    <div className={styles.platformImageHead}><strong>見え方</strong></div>
    {instagram ? <SegmentedControl aria-label="見え方の投稿先" value={tab} onChange={(next) => onTab(next as 'google' | 'instagram')} options={[{ value: 'google', label: 'Google' }, { value: 'instagram', label: 'Instagram' }]} /> : null}
    {shown === 'google' ? <div className={styles.previewCard} data-preview="google">
      <p className={styles.previewShop}>{storeName}</p>
      {googleUrl ? <img className={styles.previewGoogleImage} src={googleUrl} alt="Google に出る画像" onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; setOffShape(naturalHeight && Math.abs(naturalWidth / naturalHeight - 4 / 3) > 0.02 ? googleUrl : null) }} /> : <span className={styles.previewEmpty}>画像なし</span>}
      <p className={styles.previewText}>{summary || '本文がここに出ます'}</p>
      {button ? <span className={styles.previewButton}>{button}</span> : null}
    </div> : <div className={styles.previewCard} data-preview="instagram">
      <p className={styles.previewShop}>{storeName}</p>
      {current ? <img className={styles.previewInstagramImage} style={at > 0 && firstRatio ? { aspectRatio: String(firstRatio), objectFit: 'cover' } : undefined} src={current.url} alt={`Instagram に出る画像（${Math.min(at, instagramImages.length - 1) + 1}枚目）`} /> : <span className={styles.previewEmpty}>画像を1枚入れてください</span>}
      {instagramImages.length > 1 ? <div className={styles.previewDots} role="group" aria-label="Instagram の画像を切り替える">{instagramImages.map((image, index) => <button key={image.id} type="button" aria-label={`${index + 1}枚目を見る`} aria-current={index === at || undefined} onClick={() => onAt(index)} />)}</div> : null}
      <p className={styles.previewText}>{caption || summary || '本文がここに出ます'}</p>
    </div>}
    {shown === 'google' && googleUrl && offShape === googleUrl ? <p className={styles.previewNote}>横長4:3ではない画像です。上下か左右が切れて出るので、先に調整してください。</p> : null}
    {editable && (shown === 'google' ? googleUrl : current) ? <Button lockedReason={lockedReason} disabled={busy} onClick={() => shown === 'google' ? onAdjustGoogle() : onAdjustInstagram(Math.min(at, instagramImages.length - 1))}>{shown === 'google' ? 'Google の画像を調整する' : 'Instagram の画像を調整する'}</Button> : null}
  </section>
}
