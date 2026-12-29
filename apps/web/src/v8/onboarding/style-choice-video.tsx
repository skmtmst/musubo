'use client'

import { useEffect, useRef, useState } from 'react'
import type { AccountStyle } from '@line-crm/shared'
import Button from '@/components/shared/button'
import styles from './style-choice-video.module.css'
import { STYLE_EXPERIENCE_SCRIPT } from './style-experience-player/script'

const files: Record<AccountStyle, string> = {
  restaurant: 'restaurant', salon: 'salon', consult: 'consultation', lesson: 'lesson', hotel: 'hotel', standard: 'standard', ec: 'ec',
}

export default function StyleChoiceVideo({ style, accountName, accountLabel = '登録するアカウント' }: { style: AccountStyle; accountName?: string; accountLabel?: string }) {
  const video = useRef<HTMLVideoElement>(null)
  const [reduced, setReduced] = useState(true)
  const [started, setStarted] = useState(false)
  const [blockedStyle, setBlockedStyle] = useState<AccountStyle | null>(null)
  const [failedStyle, setFailedStyle] = useState<AccountStyle | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const blocked = blockedStyle === style
  const failed = failedStyle === style
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!media) { setReduced(false); return }
    const update = () => setReduced(media.matches)
    update(); media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const current = video.current
    if (!current || failed) return
    if (reduced && !started) current.pause()
    else void current.play().catch(error => { if (error.name !== 'AbortError' && video.current === current) setBlockedStyle(style) })
  }, [failed, reduced, retryCount, started, style])
  const base = `/onboarding/style-demos/${files[style]}`
  const label = STYLE_EXPERIENCE_SCRIPT.styles[style].label
  const accountText = `${accountLabel}：${accountName?.trim() || '店名未取得'}`
  if (failed) {
    return <div className={styles.preview} data-style-video-fallback>
      <p className={styles.account}>{accountText}</p>
      <img className={styles.video} src={`${base}.jpg`} alt={`${label}の見本画像`} />
      <div className={styles.fallbackRow}>
        <p className={styles.fallbackMessage} role="status">動画を読み込めませんでした</p>
        <Button onClick={() => {
          setFailedStyle(null)
          setBlockedStyle(prev => (prev === style ? null : prev))
          setRetryCount(count => count + 1)
        }}>もう一度</Button>
      </div>
    </div>
  }
  return <div className={styles.preview}>
    <p className={styles.account}>{accountText}</p>
    <video
      ref={video}
      key={`${style}:${retryCount}`}
      className={styles.video}
      src={`${base}.mp4`}
      poster={`${base}.jpg`}
      muted
      playsInline
      loop
      autoPlay={!reduced || started}
      controls
      preload="metadata"
      onError={() => setFailedStyle(style)}
      onPlay={() => { setStarted(true); setBlockedStyle(prev => (prev === style ? null : prev)) }}
      aria-label={`${label}のデモ動画`}
    />
    {(reduced && !started || blocked) ? (
      <Button onClick={() => {
        const current = video.current
        setStarted(true)
        setBlockedStyle(prev => (prev === style ? null : prev))
        void current?.play().catch(error => { if (error.name !== 'AbortError' && video.current === current) setBlockedStyle(style) })
      }}>動画を再生</Button>
    ) : null}
  </div>
}
