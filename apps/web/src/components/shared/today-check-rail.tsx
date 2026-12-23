'use client'
import { ChevronLeft } from 'lucide-react'
import IconButton from './icon-button'
import styles from './today-check-rail.module.css'

/** 「今日の確認」を畳んだ時の細い帯。開くボタン・確認が要る件数・縦書きの題だけを出し、盤へ幅を渡す。 */
export default function TodayCheckRail({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <section className={styles.rail} aria-label="今日の確認" data-today-rail>
      <IconButton aria-label="今日の確認を開く" aria-expanded={false} onClick={onOpen}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
      {count > 0 ? <span className={styles.count} aria-label={`確認が要るもの ${count}件`}>{count > 99 ? '99+' : count}</span> : null}
      <span className={styles.title} aria-hidden="true">今日の確認</span>
    </section>
  )
}
